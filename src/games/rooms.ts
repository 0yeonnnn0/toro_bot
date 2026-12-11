// 게임 방 관리 (메모리). 방·자리·마감 타이머·접속을 관리하고 상태가 바뀔 때마다 이벤트를 낸다.
// 봇이 다시 뜨면 방은 모두 사라진다 (설계상 저장하지 않는다).
import { randomInt } from "crypto";
import { EventEmitter } from "events";
import { LIMIT_CONFIG, type LimitConfig } from "./limit/config";
import {
  applyAction,
  createGame,
  defaultContext,
  type Action,
  type EngineContext,
  type GameState,
  type RankEntry,
} from "./limit/engine";
import type { MemberProfile } from "./membership";

/** 방 코드에 쓰는 글자: 헷갈리는 0·O·1·I·L을 뺀 대문자와 숫자 */
const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** 방 코드 길이 */
const ROOM_CODE_LENGTH = 6;

export type RoomStatus = "lobby" | "playing" | "finished" | "aborted" | "closed";

/** 자리 하나: 참가자 프로필 + 대기실 준비 여부. 방장은 준비하지 않으므로 방장 자리의 ready는 늘 false다 */
export interface Seat extends MemberProfile {
  ready: boolean;
}

export type RoomOutcome =
  | { kind: "finished"; ranking: RankEntry[] }
  /** host: 방장이 끝냄 · abandoned: 아무도 접속해 있지 않음 · error: 엔진 오류로 더 진행할 수 없음 */
  | { kind: "aborted"; reason: "host" | "abandoned" | "error" }
  | { kind: "closed"; reason: "abandoned" | "host_left" };

export interface Room {
  code: string;
  kind: "limit";
  guildId: string;
  channelId: string;
  hostId: string;
  status: RoomStatus;
  /** 자리 순서 = 게임 자리 순서 */
  seats: Seat[];
  game: GameState | null;
  /** 현재 차례·단계의 마감 시각(ms) */
  deadline: number | null;
  createdAt: number;
  outcome: RoomOutcome | null;
  announcementMessageId: string | null;
}

export type PlayerAction =
  | { type: "reveal"; cardIndex: number }
  | { type: "call" }
  | { type: "raise"; total: number }
  | { type: "fold" }
  | { type: "hit" }
  | { type: "stay" };

export type RoomErrorCode =
  | "not_found"
  | "not_host"
  | "room_full"
  | "already_seated"
  | "not_seated"
  | "bad_player_count"
  | "not_all_ready"
  | "host_cannot_ready"
  | "not_in_lobby"
  | "not_playing";

export class RoomError extends Error {
  readonly code: RoomErrorCode;

  constructor(code: RoomErrorCode) {
    super(code);
    this.name = "RoomError";
    this.code = code;
  }
}

/** 방 하나의 내부 상태. Room 자체는 밖으로 나가므로 타이머·접속 정보는 여기에 따로 둔다. */
interface RoomEntry {
  room: Room;
  /** 현재 마감 타이머 (방마다 하나) */
  timer: NodeJS.Timeout | null;
  /** 현재 마감이 걸린 "라운드:단계:차례". 같은 차례 안의 변화(남의 공개·기권)는 마감을 늘리지 않는다 */
  deadlineKey: string | null;
  /** 끝난 방을 메모리에서 지우는 타이머 */
  deleteTimer: NodeJS.Timeout | null;
  /** 사용자별 열린 연결 수 (탭 여러 개) */
  connections: Map<string, number>;
  /** 사용자별 마지막 연결이 끊긴 시각 */
  lastLeftAt: Map<string, number>;
  /** 사용자별 마지막 상태 조회(touch) 시각. SSE 없이 조회만 하는 사람도 접속 중으로 치려고 쓴다 */
  lastTouchedAt: Map<string, number>;
  /** 게임을 시작한 시각. 게임 중 빈 방 판정은 이보다 앞서 재지 않는다 */
  startedAt: number | null;
  /** 대기실에서 스스로 자리를 비운 사람. 화면을 다시 열어도 자동 참가하지 않는다 ([참가하기]를 누르면 지운다) */
  optedOut: Set<string>;
}

type TerminalStatus = Extract<RoomStatus, "finished" | "aborted" | "closed">;

function isLive(status: RoomStatus): boolean {
  return status === "lobby" || status === "playing";
}

function channelKey(guildId: string, channelId: string): string {
  return `${guildId}:${channelId}`;
}

function deadlineKeyOf(game: GameState): string {
  return `${game.round}:${game.phase}:${game.turn ?? "-"}`;
}

function toEngineAction(action: PlayerAction, playerId: string): Action {
  switch (action.type) {
    case "reveal":
      return { type: "reveal", playerId, cardIndex: action.cardIndex };
    case "raise":
      return { type: "raise", playerId, total: action.total };
    case "call":
    case "fold":
    case "hit":
    case "stay":
      return { type: action.type, playerId };
  }
}

/** 타이머가 프로세스 종료를 붙잡지 않게 한다. */
function release<T extends { unref?: () => unknown }>(timer: T): T {
  timer.unref?.();
  return timer;
}

/**
 * Hit, Stay 방 관리자.
 * 이벤트: "change" (room) — 상태가 바뀔 때마다, "end" (room, outcome) — 방이 끝날 때 한 번.
 */
export class RoomManager extends EventEmitter {
  private readonly config: LimitConfig;
  private readonly ctx: EngineContext;
  private readonly rooms = new Map<string, RoomEntry>();
  /** 채널별 진행 중(lobby/playing) 방 코드 */
  private readonly activeByChannel = new Map<string, string>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(options: { config?: LimitConfig; ctx?: EngineContext } = {}) {
    super();
    this.config = options.config ?? LIMIT_CONFIG;
    this.ctx = options.ctx ?? defaultContext(undefined, this.config);
  }

  /**
   * 채널에 진행 중인 방이 있으면 그 방(created false), 없으면 새 방.
   * 방장도 이때 바로 앉지는 않는다. 방 화면을 열면 다른 사람처럼 자동 참가(join auto)한다.
   */
  create(guildId: string, channelId: string, hostId: string): { room: Room; created: boolean } {
    const key = channelKey(guildId, channelId);
    const existingCode = this.activeByChannel.get(key);
    const existing = existingCode === undefined ? undefined : this.rooms.get(existingCode);
    if (existing && isLive(existing.room.status)) return { room: existing.room, created: false };

    const room: Room = {
      code: this.newCode(),
      kind: "limit",
      guildId,
      channelId,
      hostId,
      status: "lobby",
      seats: [],
      game: null,
      deadline: null,
      createdAt: Date.now(),
      outcome: null,
      announcementMessageId: null,
    };
    this.rooms.set(room.code, {
      room,
      timer: null,
      deadlineKey: null,
      deleteTimer: null,
      connections: new Map(),
      lastLeftAt: new Map(),
      lastTouchedAt: new Map(),
      startedAt: null,
      optedOut: new Set(),
    });
    this.activeByChannel.set(key, room.code);
    this.ensureSweep();
    return { room, created: true };
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code)?.room;
  }

  /**
   * 대기실에 참가한다 (자리에 앉는다). 준비하지 않은 상태로 앉고, 이미 앉은 사람의 준비는 그대로 둔다.
   * auto: 방 화면을 연 브라우저가 대신 부르는 자동 참가다. 이미 앉아 있거나 이 대기실에서 스스로 나간 적이 있으면
   * 아무 일도 하지 않는다 (나간 사람이 새로고침으로 다시 앉혀지지 않게). 자리가 없으면 room_full을 던진다.
   * auto가 아니면([참가하기]) 스스로 나간 기록을 지운다.
   * 한 프로세스 안에서 차례로 처리되므로 동시에 여러 명이 들어와도 maxPlayers를 넘지 않는다.
   */
  join(code: string, player: MemberProfile, options: { auto?: boolean } = {}): Room {
    const entry = this.entryOf(code);
    const { room } = entry;
    const auto = options.auto ?? false;
    if (room.status !== "lobby") throw new RoomError("not_in_lobby");
    if (room.seats.some(seat => seat.userId === player.userId)) {
      if (auto) return room;
      throw new RoomError("already_seated");
    }
    if (auto && entry.optedOut.has(player.userId)) return room;
    if (room.seats.length >= this.config.maxPlayers) throw new RoomError("room_full");
    entry.optedOut.delete(player.userId);
    room.seats.push({ userId: player.userId, displayName: player.displayName, avatarUrl: player.avatarUrl, ready: false });
    this.emitChange(room);
    return room;
  }

  /** 대기실에서 준비를 켜거나 끈다. 앉은 사람만, 방장은 할 수 없다 (방장은 준비 없이 시작한다). */
  setReady(code: string, userId: string, ready: boolean): Room {
    const { room } = this.entryOf(code);
    if (room.status !== "lobby") throw new RoomError("not_in_lobby");
    const seat = room.seats.find(s => s.userId === userId);
    if (!seat) throw new RoomError("not_seated");
    if (room.hostId === userId) throw new RoomError("host_cannot_ready");
    if (seat.ready === ready) return room;
    seat.ready = ready;
    this.emitChange(room);
    return room;
  }

  /**
   * 대기실: 자리를 비운다 (방장이면 다음 자리로 권한 이전·모두의 준비 해제, 앉은 사람이 없으면 방을 닫는다).
   * 게임 중: 살아 있는 자리 주인이면 기권 (방장이면 다음 생존자로 권한 이전). 관전자·탈락자는 아무 일도 없다.
   * 끝난 방에서는 아무 일도 없다.
   */
  leave(code: string, userId: string): Room {
    const entry = this.entryOf(code);
    const { room } = entry;
    if (room.status === "lobby") {
      this.leaveLobby(entry, userId);
      return room;
    }
    if (room.status !== "playing" || !room.game) return room;

    const index = room.game.players.findIndex(p => p.id === userId);
    if (index < 0 || room.game.players[index].eliminated) return room;
    const next = applyAction(room.game, { type: "forfeit", playerId: userId }, this.ctx);
    // 방장 권한 이전은 commit이 한곳에서 한다 (연속 시간 초과 자동 기권과 같은 규칙)
    this.commit(entry, next, "forfeit");
    return room;
  }

  /** 방장만, 앉은 사람이 minPlayers..maxPlayers명이고 방장 밖의 모두가 준비했을 때 판을 시작한다. */
  start(code: string, userId: string): Room {
    const entry = this.entryOf(code);
    const { room } = entry;
    if (room.hostId !== userId) throw new RoomError("not_host");
    if (room.status !== "lobby") throw new RoomError("not_in_lobby");
    if (room.seats.length < this.config.minPlayers || room.seats.length > this.config.maxPlayers) {
      throw new RoomError("bad_player_count");
    }
    if (room.seats.some(seat => seat.userId !== room.hostId && !seat.ready)) throw new RoomError("not_all_ready");
    room.game = createGame(
      room.seats.map(seat => seat.userId),
      this.config,
      this.ctx,
    );
    room.status = "playing";
    entry.startedAt = Date.now();
    entry.deadlineKey = null;
    this.armDeadline(entry, false);
    this.emitChange(room);
    return room;
  }

  /** 자리 주인의 행동. 규칙 위반은 EngineError를 그대로 던진다. */
  act(code: string, userId: string, action: PlayerAction): Room {
    const entry = this.entryOf(code);
    const { room } = entry;
    if (room.status !== "playing" || !room.game) throw new RoomError("not_playing");
    if (!room.seats.some(seat => seat.userId === userId)) throw new RoomError("not_seated");
    const next = applyAction(room.game, toEngineAction(action, userId), this.ctx);
    this.commit(entry, next, action.type);
    return room;
  }

  /** 방장만, 대기실이나 게임 중에 방을 끝낸다 (순위 없음). */
  end(code: string, userId: string): Room {
    const entry = this.entryOf(code);
    const { room } = entry;
    if (!isLive(room.status)) throw new RoomError("not_playing");
    if (room.hostId !== userId) throw new RoomError("not_host");
    this.finish(entry, "aborted", { kind: "aborted", reason: "host" });
    return room;
  }

  /** 실시간 갱신 연결을 센다. 반환 함수로 연결을 해제한다 (여러 번 불러도 한 번만 센다). */
  connect(code: string, userId: string): () => void {
    const entry = this.entryOf(code);
    entry.connections.set(userId, (entry.connections.get(userId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (entry.connections.get(userId) ?? 0) - 1;
      if (count > 0) {
        entry.connections.set(userId, count);
        return;
      }
      entry.connections.delete(userId);
      entry.lastLeftAt.set(userId, Date.now());
    };
  }

  /**
   * 상태 조회를 기록한다. 조회 뒤 presenceTouchMs 동안은 SSE 연결이 없어도 접속 중으로 친다
   * (SSE가 끊겨 2초 간격 조회로 바뀐 화면). 모르는 방이면 아무 일도 하지 않는다.
   */
  touch(code: string, userId: string): void {
    const entry = this.rooms.get(code);
    if (!entry) return;
    entry.lastTouchedAt.set(userId, Date.now());
  }

  /**
   * 채널 안내 메시지 id를 기록하고 "change"를 낸다. 안내를 올리는 사이 바뀐 상태(누가 앉음 등)를
   * 안내 담당이 다시 그리게 하려는 것이다. 브라우저 갱신은 같은 상태를 다시 보내지 않으므로 영향이 없다.
   */
  setAnnouncement(code: string, messageId: string): void {
    const { room } = this.entryOf(code);
    room.announcementMessageId = messageId;
    if (isLive(room.status)) this.emitChange(room);
  }

  /** 모든 타이머와 방을 정리한다 (테스트용). */
  dispose(): void {
    for (const entry of this.rooms.values()) {
      this.clearDeadline(entry);
      if (entry.deleteTimer) clearTimeout(entry.deleteTimer);
      entry.deleteTimer = null;
    }
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    this.rooms.clear();
    this.activeByChannel.clear();
  }

  private entryOf(code: string): RoomEntry {
    const entry = this.rooms.get(code);
    if (!entry) throw new RoomError("not_found");
    return entry;
  }

  private newCode(): string {
    for (;;) {
      let code = "";
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  /**
   * 대기실 나가기. 앉아 있던 사람은 자리를 비우고 "스스로 나감"으로 기록한다 (자동 참가 안 함).
   * 다시 들어오면 준비하지 않은 상태로 앉는다. 남의 준비는 그대로 둔다.
   * 방장이 나가면 권한을 넘기고 모두의 준비를 끈다 (새 방장 아래에서 다시 준비한다).
   */
  private leaveLobby(entry: RoomEntry, userId: string): void {
    const { room } = entry;
    const index = room.seats.findIndex(seat => seat.userId === userId);
    if (index >= 0) entry.optedOut.add(userId);
    if (room.hostId !== userId) {
      if (index < 0) return;
      room.seats.splice(index, 1);
      this.emitChange(room);
      return;
    }
    // 방장: 방장 자리 다음 순서(방장이 안 앉았으면 첫 자리)의 사람에게 넘긴다
    if (index >= 0) room.seats.splice(index, 1);
    const heir = room.seats.length === 0 ? null : room.seats[index >= 0 ? index % room.seats.length : 0];
    if (!heir) {
      this.finish(entry, "closed", { kind: "closed", reason: "host_left" });
      return;
    }
    room.hostId = heir.userId;
    for (const seat of room.seats) seat.ready = false;
    this.emitChange(room);
  }

  /**
   * 엔진이 돌려준 새 상태를 반영하고, 마감을 다시 걸고, 알린다. 판이 끝났으면 방을 끝낸다.
   * byDeadline: 마감 타이머가 낸 변경이다. 이때 판이 끝났는데 자리 주인(탈락자 포함)이 아무도 접속해 있지 않으면
   * 아무도 보지 않은 순위를 올리지 않도록 순위 없이 중단(abandoned)으로 끝낸다.
   */
  private commit(entry: RoomEntry, next: GameState, actionType: Action["type"], byDeadline = false): void {
    const { room } = entry;
    passHostIfForfeited(room, next);
    room.game = next;
    if (next.phase === "finished") {
      const now = Date.now();
      if (byDeadline && !next.players.some(p => this.isPresent(entry, p.id, now))) {
        this.finish(entry, "aborted", { kind: "aborted", reason: "abandoned" });
        return;
      }
      this.finish(entry, "finished", { kind: "finished", ranking: structuredClone(next.ranking ?? []) });
      return;
    }
    // 남의 카드 공개나 차례가 아닌 사람의 기권은 지금 차례의 남은 시간을 바꾸지 않는다
    const sameTurn = entry.deadlineKey === deadlineKeyOf(next);
    this.armDeadline(entry, sameTurn && (actionType === "reveal" || actionType === "forfeit"));
    this.emitChange(room);
  }

  /** 현재 단계의 마감 시간(ms). 끝난 판은 null. */
  private phaseDurationMs(game: GameState): number | null {
    switch (game.phase) {
      case "reveal":
        return this.config.revealMs;
      case "bet1":
      case "bet2":
        return this.config.betMs;
      case "hitstay":
        return this.config.hitStayMs;
      case "showdown":
        return this.config.showdownMs;
      case "finished":
        return null;
    }
  }

  /**
   * 방의 마감 타이머를 하나만 건다. keepDeadline이면 마감 시각은 그대로 두고 지금 version으로 다시 건다.
   * 타이머는 건 때의 game.version을 기억하고, 터질 때 번호가 다르면 아무것도 하지 않는다.
   */
  private armDeadline(entry: RoomEntry, keepDeadline: boolean): void {
    const { room } = entry;
    this.clearDeadline(entry);
    const game = room.game;
    const duration = game ? this.phaseDurationMs(game) : null;
    if (!game || duration === null) {
      room.deadline = null;
      entry.deadlineKey = null;
      return;
    }
    const now = Date.now();
    if (!keepDeadline || room.deadline === null) room.deadline = now + duration;
    entry.deadlineKey = deadlineKeyOf(game);
    const version = game.version;
    const action: Action = game.phase === "showdown" ? { type: "advance" } : { type: "timeout" };
    entry.timer = release(setTimeout(() => this.onDeadline(entry, version, action), Math.max(0, room.deadline - now)));
  }

  private clearDeadline(entry: RoomEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
  }

  /**
   * 마감 처리. 오류가 나도 프로세스를 멈추지 않는다.
   * 엔진이 던지면 그 방은 더 진행할 수 없으므로(마감이 지난 채 멈춘다) 중단으로 끝낸다.
   */
  private onDeadline(entry: RoomEntry, version: number, action: Action): void {
    entry.timer = null;
    const { room } = entry;
    if (room.status !== "playing" || !room.game || room.game.version !== version) return;
    let next: GameState;
    try {
      next = applyAction(room.game, action, this.ctx);
    } catch (error) {
      console.error(`[게임] 방 ${room.code} 마감 처리 실패, 판을 중단한다:`, error);
      this.finish(entry, "aborted", { kind: "aborted", reason: "error" });
      return;
    }
    this.commit(entry, next, action.type, true);
  }

  /** 방을 끝낸다 (한 번만). 채널 자리를 바로 비우고 endedRoomTtlMs 뒤 메모리에서 지운다. */
  private finish(entry: RoomEntry, status: TerminalStatus, outcome: RoomOutcome): void {
    const { room } = entry;
    if (!isLive(room.status)) return;
    room.status = status;
    room.outcome = outcome;
    room.deadline = null;
    entry.deadlineKey = null;
    this.clearDeadline(entry);

    const key = channelKey(room.guildId, room.channelId);
    if (this.activeByChannel.get(key) === room.code) this.activeByChannel.delete(key);
    entry.deleteTimer = release(
      setTimeout(() => {
        if (this.rooms.get(room.code) === entry) this.rooms.delete(room.code);
      }, this.config.endedRoomTtlMs),
    );

    this.emitChange(room);
    this.safeEmit("end", room, outcome);
  }

  private emitChange(room: Room): void {
    this.safeEmit("change", room);
  }

  /**
   * 리스너를 하나씩 부르고 오류는 기록만 한다. 상태는 이미 바뀌었으므로
   * 리스너 오류가 호출한 쪽(leave·act 등)으로 번지거나 다른 리스너·"end"를 막으면 안 된다.
   * rawListeners는 once 래퍼를 돌려주므로 once 리스너도 한 번만 불리고 지워진다.
   */
  private safeEmit(event: "change" | "end", ...args: unknown[]): void {
    for (const listener of this.rawListeners(event)) {
      try {
        (listener as (...values: unknown[]) => unknown).apply(this, args);
      } catch (error) {
        console.error(`[게임] "${event}" 리스너 오류:`, error);
      }
    }
  }

  private ensureSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = release(setInterval(() => this.sweep(), this.config.sweepIntervalMs));
  }

  /** 아무도 없는 방 점검 (설계 5장). 진행 중인 방이 하나도 없으면 주기 점검을 멈춘다. */
  private sweep(): void {
    const now = Date.now();
    let live = 0;
    for (const entry of this.rooms.values()) {
      const { room } = entry;
      try {
        const since = this.emptySince(entry, now);
        if (since !== null && now - since >= this.config.emptyRoomMs) {
          if (room.status === "lobby") this.finish(entry, "closed", { kind: "closed", reason: "abandoned" });
          else this.finish(entry, "aborted", { kind: "aborted", reason: "abandoned" });
        }
      } catch (error) {
        console.error(`[게임] 방 ${room.code} 빈 방 점검 실패:`, error);
      }
      if (isLive(room.status)) live += 1;
    }
    if (live === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  /**
   * 방이 "아무도 없는" 상태가 된 시각. 누군가 있으면 null.
   * 접속 중 = SSE 연결이 1개 이상이거나, 마지막 touch 뒤 presenceTouchMs가 아직 지나지 않았다 (now < touch + presenceTouchMs).
   * 대기실: 접속자(관전자 포함)가 0명. 게임 중: 탈락하지 않은 자리 주인 중 접속자가 0명.
   * 빈 시각 = 마지막 연결이 끊긴 시각과 마지막 touch가 만료된 시각(touch + presenceTouchMs) 중 늦은 것.
   * 한 번도 접속한 적 없으면 만든 시각(게임 중이면 시작 시각)부터 잰다. 게임 중에는 시작 시각보다 앞서지 않는다.
   */
  private emptySince(entry: RoomEntry, now: number): number | null {
    const { room } = entry;
    if (room.status === "lobby") {
      const ids = new Set([...entry.connections.keys(), ...entry.lastTouchedAt.keys()]);
      if ([...ids].some(id => this.isPresent(entry, id, now))) return null;
      const expiries = [...entry.lastTouchedAt.keys()].map(id => this.touchExpiry(entry, id));
      return Math.max(room.createdAt, ...entry.lastLeftAt.values(), ...expiries);
    }
    if (room.status !== "playing" || !room.game) return null;
    const survivors = room.game.players.filter(p => !p.eliminated).map(p => p.id);
    if (survivors.some(id => this.isPresent(entry, id, now))) return null;
    const lastSeen = survivors.map(id => Math.max(entry.lastLeftAt.get(id) ?? 0, this.touchExpiry(entry, id)));
    return Math.max(entry.startedAt ?? room.createdAt, ...lastSeen);
  }

  /** 접속 중인가: SSE 연결이 1개 이상이거나, 마지막 touch 뒤 presenceTouchMs가 아직 지나지 않았다. */
  private isPresent(entry: RoomEntry, id: string, now: number): boolean {
    return entry.connections.has(id) || now < this.touchExpiry(entry, id);
  }

  /** 마지막 touch가 만료되는 시각 (touch + presenceTouchMs). touch한 적 없으면 0. */
  private touchExpiry(entry: RoomEntry, id: string): number {
    const touched = entry.lastTouchedAt.get(id);
    return touched === undefined ? 0 : touched + this.config.presenceTouchMs;
  }
}

/**
 * 방장이 자리 주인이고 기권한 상태면(게임 중 나가기·연속 시간 초과 자동 기권) 방장 자리 다음의 첫 생존자에게 권한을 넘긴다.
 * 0칩 탈락은 기권이 아니므로 권한을 유지한다. 승부 화면에서 혼자 남은 사람의 기권은 엔진이 1위로 판을 끝내므로 기권 상태가 아니다.
 * 넘긴 뒤의 방장은 기권 상태가 아니므로 같은 변경에 여러 번 불려도 한 번만 넘어간다.
 */
function passHostIfForfeited(room: Room, next: GameState): void {
  const index = next.players.findIndex(p => p.id === room.hostId);
  if (index < 0 || !next.players[index].forfeited) return;
  const heir = nextSurvivor(next, index);
  if (heir !== null) room.hostId = heir;
}

/** from 다음 자리부터 첫 생존자 id. 없으면 null. */
function nextSurvivor(game: GameState, from: number): string | null {
  const count = game.players.length;
  for (let step = 1; step < count; step++) {
    const player = game.players[(from + step) % count];
    if (!player.eliminated) return player.id;
  }
  return null;
}
