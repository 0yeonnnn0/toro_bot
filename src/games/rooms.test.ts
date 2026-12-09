import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMIT_CONFIG, type LimitConfig } from "./limit/config";
import type { EngineContext, RoundSetup } from "./limit/engine";
import { rigged } from "./limit/test-helpers";
import type { MemberProfile } from "./membership";
import { toRoomView } from "./room-view";
import { RoomError, RoomManager, type Room, type RoomOutcome } from "./rooms";

const GUILD = "guild-1";
const CHANNEL = "channel-1";

function profile(userId: string): MemberProfile {
  return { userId, displayName: userId.toUpperCase(), avatarUrl: null };
}

/** 덱이 비어 있어 히트/스테이를 건너뛰는 라운드. 손패는 자리 순서로 나눠 준다 */
const QUIET_ROUND: RoundSetup = {
  limit: 9,
  hands: [
    [1, 1, 1],
    [2, 2, 2],
    [3, 3, 3],
    [1, 2, 3],
    [3, 2, 1],
  ],
  deck: [],
};

/** 몇 라운드를 가도 같은 판을 돌려주는 컨텍스트 (rng 0 → 선은 첫 자리) */
function quietContext(): EngineContext {
  return rigged(Array.from({ length: 50 }, () => QUIET_ROUND));
}

let managers: RoomManager[] = [];

function makeManager(options: { config?: LimitConfig; ctx?: EngineContext } = {}): RoomManager {
  const manager = new RoomManager({ ctx: quietContext(), ...options });
  managers.push(manager);
  return manager;
}

/** 이벤트 기록기 */
function record(manager: RoomManager): { changes: Room[]; ends: Array<[Room, RoomOutcome]> } {
  const changes: Room[] = [];
  const ends: Array<[Room, RoomOutcome]> = [];
  manager.on("change", (room: Room) => changes.push(room));
  manager.on("end", (room: Room, outcome: RoomOutcome) => ends.push([room, outcome]));
  return { changes, ends };
}

/** 방장이 아닌 앉은 사람을 모두 준비시킨다. */
function readyAll(manager: RoomManager, code: string): void {
  const room = manager.get(code);
  if (!room) throw new Error(`방 ${code}가 없다`);
  for (const seat of room.seats) if (seat.userId !== room.hostId) manager.setReady(code, seat.userId, true);
}

/** 방을 만들고 seatIds를 앉혀 모두 준비시킨 뒤 방장 hostId로 시작한다. */
function startedRoom(manager: RoomManager, seatIds: string[], hostId = "h", channelId = CHANNEL): string {
  const { room } = manager.create(GUILD, channelId, hostId);
  for (const id of seatIds) manager.join(room.code, profile(id));
  readyAll(manager, room.code);
  manager.start(room.code, hostId);
  return room.code;
}

function readyOf(manager: RoomManager, code: string): Record<string, boolean> {
  return Object.fromEntries((manager.get(code)?.seats ?? []).map(seat => [seat.userId, seat.ready]));
}

function roomOf(manager: RoomManager, code: string): Room {
  const room = manager.get(code);
  if (!room) throw new Error(`방 ${code}가 없다`);
  return room;
}

function expectRoomError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RoomError);
    expect((error as RoomError).code).toBe(code);
    return;
  }
  throw new Error(`RoomError(${code})가 나지 않았다`);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
});

afterEach(() => {
  for (const manager of managers) manager.dispose();
  managers = [];
  vi.useRealTimers();
});

describe("RoomManager: rooms and seats", () => {
  it("allows one active room per channel", () => {
    const manager = makeManager();
    const first = manager.create(GUILD, CHANNEL, "h");
    const second = manager.create(GUILD, CHANNEL, "x");
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.room.code).toBe(first.room.code);
    expect(second.room.hostId).toBe("h");
    expect(first.room.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(first.room.code).not.toMatch(/[01ILO]/);
    expect(manager.create(GUILD, "channel-2", "h").created).toBe(true);
  });

  it("does not seat the host automatically and rejects bad seating", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    expect(room.seats).toEqual([]);
    manager.join(room.code, profile("a"));
    expectRoomError(() => manager.join(room.code, profile("a")), "already_seated");
    for (const id of ["b", "c", "d", "e"]) manager.join(room.code, profile(id));
    expectRoomError(() => manager.join(room.code, profile("f")), "room_full");
    expectRoomError(() => manager.join("NOPE00", profile("a")), "not_found");
  });

  it("starts only for the host with 2..5 seated players", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("a"));
    expectRoomError(() => manager.start(room.code, "h"), "bad_player_count");
    manager.join(room.code, profile("b"));
    readyAll(manager, room.code);
    expectRoomError(() => manager.start(room.code, "a"), "not_host");
    const started = manager.start(room.code, "h");
    expect(started.status).toBe("playing");
    expect(started.game?.players.map(p => p.id)).toEqual(["a", "b"]);
    expect(started.deadline).toBe(Date.now() + LIMIT_CONFIG.revealMs);
    expectRoomError(() => manager.start(room.code, "h"), "not_in_lobby");
    expectRoomError(() => manager.join(room.code, profile("c")), "not_in_lobby");
  });

  it("transfers host in the lobby and closes an empty lobby", () => {
    const manager = makeManager();
    const events = record(manager);
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("h"));
    manager.join(room.code, profile("a"));
    const afterHost = manager.leave(room.code, "h");
    expect(afterHost.hostId).toBe("a");
    expect(afterHost.seats.map(s => s.userId)).toEqual(["a"]);
    const closed = manager.leave(room.code, "a");
    expect(closed.status).toBe("closed");
    expect(closed.outcome).toEqual({ kind: "closed", reason: "host_left" });
    expect(events.ends).toHaveLength(1);
    expect(events.ends[0][1]).toEqual({ kind: "closed", reason: "host_left" });
    expect(events.changes.length).toBeGreaterThanOrEqual(4);
    // 닫힌 방에서 다시 나가도 "end"는 다시 나지 않는다
    manager.leave(room.code, "a");
    expect(events.ends).toHaveLength(1);
  });

  it("passes the host to the first seat when a spectating host leaves the lobby", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("a"));
    manager.join(room.code, profile("b"));
    expect(manager.leave(room.code, "h").hostId).toBe("a");
    // 앉지 않은 사람이 나가는 것은 아무 일도 하지 않는다
    expect(manager.leave(room.code, "zz").seats.map(s => s.userId)).toEqual(["a", "b"]);
  });

  it("lets a host who is not seated start and end the game", () => {
    const manager = makeManager();
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    expect(roomOf(manager, code).status).toBe("playing");
    const ended = manager.end(code, "h");
    expect(ended.status).toBe("aborted");
    expect(ended.outcome).toEqual({ kind: "aborted", reason: "host" });
    expect(ended.deadline).toBeNull();
    expectRoomError(() => manager.end(code, "h"), "not_playing");
    expect(events.ends).toHaveLength(1);
  });

  it("lets only the host end a lobby", () => {
    const manager = makeManager();
    const events = record(manager);
    const { room } = manager.create(GUILD, CHANNEL, "h");
    expectRoomError(() => manager.end(room.code, "a"), "not_host");
    expect(manager.end(room.code, "h").outcome).toEqual({ kind: "aborted", reason: "host" });
    expect(events.ends).toHaveLength(1);
    // 채널 자리가 비었다
    expect(manager.create(GUILD, CHANNEL, "h").created).toBe(true);
  });
});

describe("RoomManager: joining and readiness", () => {
  it("auto-joins once, keeps the seat limit and never double-seats", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("h"), { auto: true });
    // 이미 앉은 사람의 자동 참가는 아무 일도 하지 않는다 (직접 참가는 already_seated)
    expect(manager.join(room.code, profile("h"), { auto: true }).seats).toHaveLength(1);
    expectRoomError(() => manager.join(room.code, profile("h")), "already_seated");
    for (const id of ["a", "b", "c", "d"]) manager.join(room.code, profile(id), { auto: true });
    expect(room.seats).toHaveLength(LIMIT_CONFIG.maxPlayers);
    // 여섯째부터는 자동이든 직접이든 자리가 없다 (관전)
    expectRoomError(() => manager.join(room.code, profile("f"), { auto: true }), "room_full");
    expectRoomError(() => manager.join(room.code, profile("f")), "room_full");
    expect(room.seats).toHaveLength(LIMIT_CONFIG.maxPlayers);
    // 자리가 나면 관전자가 [참가하기]로 들어온다
    manager.leave(room.code, "d");
    manager.join(room.code, profile("f"));
    expect(room.seats.map(s => s.userId)).toEqual(["h", "a", "b", "c", "f"]);
  });

  it("does not auto-join someone who left the lobby until they join explicitly", () => {
    const manager = makeManager();
    const events = record(manager);
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("h"), { auto: true });
    manager.join(room.code, profile("a"), { auto: true });
    manager.leave(room.code, "a");
    const changes = events.changes.length;
    // 새로고침·재접속으로 다시 온 자동 참가는 무시한다
    expect(manager.join(room.code, profile("a"), { auto: true }).seats.map(s => s.userId)).toEqual(["h"]);
    expect(events.changes).toHaveLength(changes);
    // [참가하기]는 받아 주고, 그 뒤로는 다시 자동 참가 대상이다
    manager.join(room.code, profile("a"));
    expect(room.seats.map(s => s.userId)).toEqual(["h", "a"]);
    manager.leave(room.code, "a");
    manager.join(room.code, profile("a"));
    expect(manager.join(room.code, profile("a"), { auto: true }).seats.map(s => s.userId)).toEqual(["h", "a"]);
  });

  it("does not auto-join after the game started", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["h", "a"]);
    expectRoomError(() => manager.join(code, profile("b"), { auto: true }), "not_in_lobby");
  });

  it("lets only seated non-hosts toggle ready in the lobby", () => {
    const manager = makeManager();
    const events = record(manager);
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("h"));
    manager.join(room.code, profile("a"));
    expect(readyOf(manager, room.code)).toEqual({ h: false, a: false });

    manager.setReady(room.code, "a", true);
    expect(readyOf(manager, room.code)).toEqual({ h: false, a: true });
    expect(toRoomView(room, "b").seats.map(s => s.ready)).toEqual([false, true]);
    // 같은 값이면 알리지 않는다
    const changes = events.changes.length;
    manager.setReady(room.code, "a", true);
    expect(events.changes).toHaveLength(changes);
    manager.setReady(room.code, "a", false);
    expect(readyOf(manager, room.code)).toEqual({ h: false, a: false });

    expectRoomError(() => manager.setReady(room.code, "h", true), "host_cannot_ready");
    expectRoomError(() => manager.setReady(room.code, "spectator", true), "not_seated");
    expectRoomError(() => manager.setReady("NOPE00", "a", true), "not_found");

    manager.setReady(room.code, "a", true);
    manager.start(room.code, "h");
    expectRoomError(() => manager.setReady(room.code, "a", false), "not_in_lobby");
  });

  it("starts only when every non-host participant is ready", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("h"));
    // 방장 혼자는 인원 부족
    expectRoomError(() => manager.start(room.code, "h"), "bad_player_count");
    manager.join(room.code, profile("a"));
    manager.join(room.code, profile("b"));
    expectRoomError(() => manager.start(room.code, "h"), "not_all_ready");
    manager.setReady(room.code, "a", true);
    expectRoomError(() => manager.start(room.code, "h"), "not_all_ready");
    manager.setReady(room.code, "b", true);
    // 방장이 아닌 사람은 모두 준비해도 시작할 수 없다
    expectRoomError(() => manager.start(room.code, "a"), "not_host");
    expect(manager.start(room.code, "h").game?.players.map(p => p.id)).toEqual(["h", "a", "b"]);
  });

  it("joins unready without touching others, and resets readiness on rejoin and host change", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    for (const id of ["h", "a", "b"]) manager.join(room.code, profile(id));
    manager.setReady(room.code, "a", true);
    manager.setReady(room.code, "b", true);
    // 새로 들어온 사람은 준비 전, 남의 준비는 그대로
    manager.join(room.code, profile("c"));
    expect(readyOf(manager, room.code)).toEqual({ h: false, a: true, b: true, c: false });
    // 나갔다 다시 들어오면 준비 전, 남이 나가도 준비는 그대로
    manager.leave(room.code, "b");
    expect(readyOf(manager, room.code)).toEqual({ h: false, a: true, c: false });
    manager.join(room.code, profile("b"));
    expect(readyOf(manager, room.code)).toEqual({ h: false, a: true, c: false, b: false });
    // 방장이 바뀌면 모두 준비 전으로 (새 방장 아래에서 다시 준비)
    manager.setReady(room.code, "b", true);
    manager.setReady(room.code, "c", true);
    manager.leave(room.code, "h");
    expect(room.hostId).toBe("a");
    expect(readyOf(manager, room.code)).toEqual({ a: false, c: false, b: false });
    expectRoomError(() => manager.start(room.code, "a"), "not_all_ready");
  });
});

describe("RoomManager: playing", () => {
  it("rejects actions from people who are not seated or not playing", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.join(room.code, profile("a"));
    expectRoomError(() => manager.act(room.code, "a", { type: "call" }), "not_playing");
    manager.join(room.code, profile("b"));
    readyAll(manager, room.code);
    manager.start(room.code, "h");
    expectRoomError(() => manager.act(room.code, "h", { type: "reveal", cardIndex: 0 }), "not_seated");
  });

  it("treats leaving mid-game as a forfeit and passes the host on", () => {
    const manager = makeManager();
    const events = record(manager);
    const code = startedRoom(manager, ["h", "a", "b"]);
    const room = manager.leave(code, "h");
    expect(room.status).toBe("playing");
    expect(room.game?.players.find(p => p.id === "h")?.forfeited).toBe(true);
    expect(room.hostId).toBe("a");
    expect(room.seats.map(s => s.userId)).toEqual(["h", "a", "b"]);
    // 이미 기권한 사람이 다시 나가도 관전자가 나가는 것과 같다
    const version = room.game?.version;
    const changes = events.changes.length;
    const again = manager.leave(code, "h");
    expect(again.game?.version).toBe(version);
    expect(again.hostId).toBe("a");
    expect(events.changes).toHaveLength(changes);
    expect(events.ends).toHaveLength(0);
  });

  it("lets an eliminated host end the game", () => {
    const config: LimitConfig = { ...LIMIT_CONFIG, startingChips: 3 };
    const ctx = rigged([
      { limit: 9, hands: [[1, 1, 1], [3, 3, 3], [1, 1, 1]], deck: [] },
      { limit: 9, hands: [[1, 1, 1], [2, 2, 2]], deck: [] },
    ]);
    const manager = makeManager({ config, ctx });
    const events = record(manager);
    const code = startedRoom(manager, ["h", "a", "b"]);
    for (const id of ["h", "a", "b"]) manager.act(code, id, { type: "reveal", cardIndex: 0 });
    manager.act(code, "h", { type: "raise", total: 3 });
    manager.act(code, "a", { type: "call" });
    manager.act(code, "b", { type: "fold" });
    expect(roomOf(manager, code).game?.phase).toBe("showdown");
    vi.advanceTimersByTime(config.showdownMs);
    const room = roomOf(manager, code);
    expect(room.game?.round).toBe(2);
    expect(room.game?.players.find(p => p.id === "h")?.eliminated).toBe(true);
    expect(room.hostId).toBe("h");
    const ended = manager.end(code, "h");
    expect(ended.outcome).toEqual({ kind: "aborted", reason: "host" });
    expect(events.ends).toHaveLength(1);
  });

  it("auto-plays a turn when the deadline passes", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["a", "b"]);
    manager.act(code, "a", { type: "reveal", cardIndex: 0 });
    manager.act(code, "b", { type: "reveal", cardIndex: 0 });
    const before = roomOf(manager, code);
    expect(before.game?.phase).toBe("bet1");
    expect(before.game?.turn).toBe(0);
    expect(before.deadline).toBe(Date.now() + LIMIT_CONFIG.betMs);
    const events = record(manager);
    vi.advanceTimersByTime(LIMIT_CONFIG.betMs);
    const after = roomOf(manager, code);
    expect(after.game?.turn).toBe(1);
    expect(after.game?.log.slice(-2).map(e => [e.playerId, e.kind])).toEqual([
      ["a", "timeout"],
      ["a", "check"],
    ]);
    expect(after.deadline).toBe(Date.now() + LIMIT_CONFIG.betMs);
    expect(events.changes).toHaveLength(1);
  });

  it("ignores a stale timer after the player acted", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["a", "b"]);
    manager.act(code, "a", { type: "reveal", cardIndex: 0 });
    manager.act(code, "b", { type: "reveal", cardIndex: 0 });
    vi.advanceTimersByTime(LIMIT_CONFIG.betMs - 1);
    manager.act(code, "a", { type: "call" });
    const acted = roomOf(manager, code);
    expect(acted.game?.turn).toBe(1);
    const version = acted.game?.version;
    vi.advanceTimersByTime(1);
    const room = roomOf(manager, code);
    expect(room.game?.turn).toBe(1);
    expect(room.game?.version).toBe(version);
    expect(room.deadline).toBe(Date.now() + LIMIT_CONFIG.betMs - 1);
  });

  it("keeps the reveal deadline when one player reveals", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["a", "b"]);
    const deadline = roomOf(manager, code).deadline;
    vi.advanceTimersByTime(5_000);
    manager.act(code, "a", { type: "reveal", cardIndex: 1 });
    expect(roomOf(manager, code).deadline).toBe(deadline);
    vi.advanceTimersByTime(LIMIT_CONFIG.revealMs - 5_000);
    const room = roomOf(manager, code);
    expect(room.game?.phase).toBe("bet1");
    expect(room.game?.players.map(p => p.revealIndex)).toEqual([1, 0]);
  });

  it("frees the channel when a game ends and forgets the room later", () => {
    const manager = makeManager();
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    const room = manager.leave(code, "a");
    expect(room.status).toBe("finished");
    expect(room.outcome).toEqual({
      kind: "finished",
      ranking: [
        { playerId: "b", rank: 1 },
        { playerId: "a", rank: 2 },
      ],
    });
    expect(room.deadline).toBeNull();
    expect(events.ends).toHaveLength(1);
    expect(events.ends[0][1].kind).toBe("finished");
    const next = manager.create(GUILD, CHANNEL, "h");
    expect(next.created).toBe(true);
    expect(next.room.code).not.toBe(code);
    vi.advanceTimersByTime(LIMIT_CONFIG.endedRoomTtlMs - 1);
    expect(manager.get(code)).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(manager.get(code)).toBeUndefined();
    // 새 대기실은 그사이 아무도 없어 닫혔지만 아직 메모리에 있다. 옛 방의 "end"는 한 번뿐
    expect(manager.get(next.room.code)?.outcome).toEqual({ kind: "closed", reason: "abandoned" });
    expect(events.ends.filter(([ended]) => ended.code === code)).toHaveLength(1);
  });
});

describe("RoomManager: robustness", () => {
  it("aborts the room when the engine fails at a deadline", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // 2라운드 준비 데이터가 없어 다음 라운드 시작(advance)에서 엔진이 던진다
    const manager = makeManager({ ctx: rigged([QUIET_ROUND]) });
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    manager.act(code, "a", { type: "reveal", cardIndex: 0 });
    manager.act(code, "b", { type: "reveal", cardIndex: 0 });
    for (const id of ["a", "b", "a", "b"]) manager.act(code, id, { type: "call" });
    expect(roomOf(manager, code).game?.phase).toBe("showdown");
    vi.advanceTimersByTime(LIMIT_CONFIG.showdownMs);
    const room = roomOf(manager, code);
    expect(room.status).toBe("aborted");
    expect(room.outcome).toEqual({ kind: "aborted", reason: "error" });
    expect(room.deadline).toBeNull();
    expect(events.ends).toHaveLength(1);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("keeps going when a listener throws", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const manager = makeManager();
    manager.on("change", () => {
      throw new Error("listener failure");
    });
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    const room = manager.leave(code, "a");
    expect(room.status).toBe("finished");
    expect(events.ends).toHaveLength(1);
    // 던지는 리스너 뒤에 붙은 "change" 리스너도 불린다
    expect(events.changes.at(-1)?.status).toBe("finished");
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});

/**
 * 빈 방 판정만 보려고 자동 기권을 끈 설정. 아무도 행동하지 않는 2인 판은 연속 시간 초과 자동 기권으로
 * 약 155초에 끝나 버려 5분 빈 방 판정까지 가지 못한다.
 */
const NO_AUTO_FORFEIT: LimitConfig = { ...LIMIT_CONFIG, autoForfeitTimeouts: Number.MAX_SAFE_INTEGER };

describe("RoomManager: presence", () => {
  it("keeps a user present while any tab is open", () => {
    const manager = makeManager({ config: NO_AUTO_FORFEIT });
    const code = startedRoom(manager, ["a", "b"]);
    const closeFirst = manager.connect(code, "a");
    manager.connect(code, "a");
    closeFirst();
    closeFirst(); // 두 번 불러도 한 번만 센다
    vi.advanceTimersByTime(LIMIT_CONFIG.emptyRoomMs + LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, code).status).toBe("playing");
  });

  it("aborts a game when no surviving player is connected for 5 minutes", () => {
    const manager = makeManager({ config: NO_AUTO_FORFEIT });
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    manager.connect(code, "h");
    vi.advanceTimersByTime(LIMIT_CONFIG.emptyRoomMs - LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, code).status).toBe("playing");
    vi.advanceTimersByTime(2 * LIMIT_CONFIG.sweepIntervalMs);
    const room = roomOf(manager, code);
    expect(room.status).toBe("aborted");
    expect(room.outcome).toEqual({ kind: "aborted", reason: "abandoned" });
    expect(events.ends).toHaveLength(1);
  });

  it("counts from the last disconnect of a surviving player", () => {
    const manager = makeManager({ config: NO_AUTO_FORFEIT });
    const code = startedRoom(manager, ["a", "b"]);
    const close = manager.connect(code, "b");
    vi.advanceTimersByTime(LIMIT_CONFIG.emptyRoomMs);
    close();
    vi.advanceTimersByTime(LIMIT_CONFIG.emptyRoomMs - LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, code).status).toBe("playing");
    vi.advanceTimersByTime(2 * LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, code).status).toBe("aborted");
  });

  it("closes a lobby nobody opened after 5 minutes", () => {
    const manager = makeManager();
    const events = record(manager);
    const { room } = manager.create(GUILD, CHANNEL, "h");
    vi.advanceTimersByTime(LIMIT_CONFIG.emptyRoomMs - LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, room.code).status).toBe("lobby");
    vi.advanceTimersByTime(2 * LIMIT_CONFIG.sweepIntervalMs);
    const closed = roomOf(manager, room.code);
    expect(closed.status).toBe("closed");
    expect(closed.outcome).toEqual({ kind: "closed", reason: "abandoned" });
    expect(events.ends).toHaveLength(1);
  });

  it("keeps a lobby open while a spectator is connected", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    manager.connect(room.code, "watcher");
    vi.advanceTimersByTime(2 * LIMIT_CONFIG.emptyRoomMs);
    expect(roomOf(manager, room.code).status).toBe("lobby");
  });
});

describe("RoomManager: presence by polling", () => {
  /** 5초마다 userId를 touch하며 durationMs만큼 시간을 보낸다 (마지막 touch는 끝 시각). */
  function pollFor(manager: RoomManager, code: string, userId: string, durationMs: number): void {
    const step = 5_000;
    for (let elapsed = 0; elapsed < durationMs; elapsed += step) {
      vi.advanceTimersByTime(step);
      manager.touch(code, userId);
    }
  }

  it("keeps a game alive while a survivor polls without a stream, then aborts after polling stops", () => {
    const manager = makeManager({ config: NO_AUTO_FORFEIT });
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    pollFor(manager, code, "a", 2 * LIMIT_CONFIG.emptyRoomMs);
    expect(roomOf(manager, code).status).toBe("playing");
    // 마지막 touch 뒤 presenceTouchMs가 지나야 빈 방으로 치고, 거기서부터 emptyRoomMs를 잰다
    vi.advanceTimersByTime(LIMIT_CONFIG.presenceTouchMs + LIMIT_CONFIG.emptyRoomMs - LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, code).status).toBe("playing");
    vi.advanceTimersByTime(2 * LIMIT_CONFIG.sweepIntervalMs);
    const room = roomOf(manager, code);
    expect(room.status).toBe("aborted");
    expect(room.outcome).toEqual({ kind: "aborted", reason: "abandoned" });
    expect(events.ends).toHaveLength(1);
  });

  it("does not keep a game alive for a polling spectator", () => {
    const manager = makeManager({ config: NO_AUTO_FORFEIT });
    const code = startedRoom(manager, ["a", "b"]);
    pollFor(manager, code, "h", LIMIT_CONFIG.emptyRoomMs + 2 * LIMIT_CONFIG.sweepIntervalMs);
    expect(roomOf(manager, code).status).toBe("aborted");
  });

  it("keeps a lobby open while anyone polls", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    pollFor(manager, room.code, "watcher", 2 * LIMIT_CONFIG.emptyRoomMs);
    expect(roomOf(manager, room.code).status).toBe("lobby");
  });

  it("ignores a touch on an unknown room", () => {
    const manager = makeManager();
    expect(() => manager.touch("NOPE00", "a")).not.toThrow();
  });
});

describe("toRoomView", () => {
  it("gives a spectator no hand and a seated player only their own", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["a", "b"]);
    const room = roomOf(manager, code);

    const spectator = toRoomView(room, "s");
    expect(spectator.me).toEqual({ userId: "s", isHost: false, seated: false });
    expect(spectator.game?.me).toBeNull();
    expect(spectator.game?.seats.map(s => s.hand)).toEqual([null, null]);

    const host = toRoomView(room, "h");
    expect(host.me).toEqual({ userId: "h", isHost: true, seated: false });
    expect(host.game?.me).toBeNull();

    const seated = toRoomView(room, "a");
    expect(seated.me).toEqual({ userId: "a", isHost: false, seated: true });
    expect(seated.game?.me?.hand).toEqual([1, 1, 1]);
    expect(seated.game?.seats.map(s => s.hand)).toEqual([[1, 1, 1], null]);
    expect(seated.seats.map(s => s.userId)).toEqual(["a", "b"]);
    expect(seated.deadline).toBe(room.deadline);
    expect(JSON.stringify(seated)).not.toContain('"deck"');
  });

  it("has no game in the lobby", () => {
    const manager = makeManager();
    const { room } = manager.create(GUILD, CHANNEL, "h");
    expect(toRoomView(room, "h").game).toBeNull();
  });
});

describe("RoomManager: consecutive timeouts", () => {
  it("passes the host on when the host is auto-forfeited by timers", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["h", "a", "b"]);
    manager.act(code, "a", { type: "reveal", cardIndex: 0 });
    manager.act(code, "b", { type: "reveal", cardIndex: 0 });
    vi.advanceTimersByTime(LIMIT_CONFIG.revealMs); // h 1번째
    expect(roomOf(manager, code).game?.turn).toBe(0);
    vi.advanceTimersByTime(LIMIT_CONFIG.betMs); // h 2번째 (체크)
    manager.act(code, "a", { type: "call" });
    manager.act(code, "b", { type: "call" }); // 덱이 비어 bet2, 차례 h
    expect(roomOf(manager, code).hostId).toBe("h");
    vi.advanceTimersByTime(LIMIT_CONFIG.betMs); // h 3번째 → 자동 기권
    const room = roomOf(manager, code);
    expect(room.status).toBe("playing");
    expect(room.game?.players[0]).toMatchObject({ id: "h", forfeited: true, timeoutStreak: 3 });
    expect(room.game?.log.at(-1)).toMatchObject({ playerId: "h", kind: "forfeit", auto: true });
    expect(room.hostId).toBe("a");
    expect(room.game?.turn).toBe(1);
  });

  it("does not pass the host twice when the host leaves", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["h", "a", "b"]);
    expect(manager.leave(code, "h").hostId).toBe("a");
  });

  it("finishes a 2-player game nobody plays within 15 minutes", () => {
    const manager = makeManager();
    const startedAt = Date.now();
    const ends: Array<{ at: number; outcome: RoomOutcome }> = [];
    manager.on("end", (_room: Room, outcome: RoomOutcome) => ends.push({ at: Date.now(), outcome }));
    const code = startedRoom(manager, ["a", "b"]);
    // 탭은 열어 두고 자리만 비운 상황 (빈 방 정리에 걸리지 않게)
    manager.connect(code, "a");
    manager.connect(code, "b");
    vi.advanceTimersByTime(15 * 60_000);
    expect(ends).toHaveLength(1);
    expect(ends[0].outcome.kind).toBe("finished");
    expect(ends[0].at - startedAt).toBeLessThanOrEqual(15 * 60_000);
  });
});

describe("RoomManager: deadline end with nobody present", () => {
  /**
   * 아무도 두지 않는 판이 마감 경로로 끝나기에 충분하고, 빈 방 점검(emptyRoomMs)과
   * 끝난 방 삭제(endedRoomTtlMs)보다는 짧은 시간.
   */
  const IDLE_WINDOW_MS = LIMIT_CONFIG.emptyRoomMs - LIMIT_CONFIG.sweepIntervalMs;

  /** 2인 판을 아무도 두지 않을 때 시작부터 마감 경로로 판이 끝나기까지 걸리는 시간(ms). 다른 채널의 탐색용 방에서 잰다 */
  function idleEndOffset(): number {
    const probe = makeManager();
    let endedAt: number | null = null;
    probe.on("end", () => {
      endedAt = Date.now();
    });
    const startedAt = Date.now();
    const code = startedRoom(probe, ["a", "b"], "h", "probe-channel");
    probe.connect(code, "a");
    vi.advanceTimersByTime(IDLE_WINDOW_MS);
    if (endedAt === null) throw new Error("탐색용 판이 끝나지 않았다");
    return endedAt - startedAt;
  }

  it("aborts as abandoned when an idle game ends by timers with no player connected", () => {
    const manager = makeManager();
    const startedAt = Date.now();
    const ends: Array<{ at: number; outcome: RoomOutcome }> = [];
    manager.on("end", (_room: Room, outcome: RoomOutcome) => ends.push({ at: Date.now(), outcome }));
    const code = startedRoom(manager, ["a", "b"]);
    vi.advanceTimersByTime(IDLE_WINDOW_MS);
    const room = roomOf(manager, code);
    expect(room.status).toBe("aborted");
    expect(room.outcome).toEqual({ kind: "aborted", reason: "abandoned" });
    expect(ends).toHaveLength(1);
    expect(ends[0].outcome).toEqual({ kind: "aborted", reason: "abandoned" });
    // 빈 방 점검(5분)이 아니라 마감 경로에서 끝났다
    expect(ends[0].at - startedAt).toBeLessThan(LIMIT_CONFIG.emptyRoomMs);
  });

  it("finishes with a ranking when one player is connected by stream", () => {
    const manager = makeManager();
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    manager.connect(code, "b");
    vi.advanceTimersByTime(IDLE_WINDOW_MS);
    const room = roomOf(manager, code);
    expect(room.status).toBe("finished");
    expect(room.outcome?.kind).toBe("finished");
    expect(room.outcome?.kind === "finished" && room.outcome.ranking).toHaveLength(2);
    expect(events.ends).toHaveLength(1);
    expect(events.ends[0][1].kind).toBe("finished");
  });

  it("finishes when a player touched within presenceTouchMs before the end", () => {
    const offset = idleEndOffset();
    const manager = makeManager();
    const code = startedRoom(manager, ["a", "b"]);
    vi.advanceTimersByTime(offset - 1_000);
    expect(roomOf(manager, code).status).toBe("playing");
    manager.touch(code, "a");
    vi.advanceTimersByTime(1_000);
    const room = roomOf(manager, code);
    expect(room.status).toBe("finished");
    expect(room.outcome?.kind).toBe("finished");
  });

  it("aborts as abandoned when the last touch expired before the end", () => {
    const offset = idleEndOffset();
    const manager = makeManager();
    const events = record(manager);
    const code = startedRoom(manager, ["a", "b"]);
    // 끝나는 순간 정확히 touch + presenceTouchMs에 닿아 이미 만료됐다 (now < touch + presenceTouchMs 가 아님)
    vi.advanceTimersByTime(offset - LIMIT_CONFIG.presenceTouchMs);
    manager.touch(code, "a");
    vi.advanceTimersByTime(LIMIT_CONFIG.presenceTouchMs);
    const room = roomOf(manager, code);
    expect(room.status).toBe("aborted");
    expect(room.outcome).toEqual({ kind: "aborted", reason: "abandoned" });
    expect(events.ends).toHaveLength(1);
  });

  it("counts a forfeited player who keeps the page open as present", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["h", "a", "b"]);
    manager.connect(code, "h");
    manager.leave(code, "h");
    vi.advanceTimersByTime(IDLE_WINDOW_MS);
    const room = roomOf(manager, code);
    expect(room.status).toBe("finished");
    expect(room.outcome?.kind).toBe("finished");
  });

  it("still finishes with a ranking when a player's own action ends the game with nobody connected", () => {
    const manager = makeManager();
    const code = startedRoom(manager, ["a", "b"]);
    vi.advanceTimersByTime(LIMIT_CONFIG.revealMs);
    const room = manager.leave(code, "a");
    expect(room.status).toBe("finished");
    expect(room.outcome?.kind).toBe("finished");
  });
});
