// Hit, Stay 게임 API (/api 아래). 모든 경로는 디스코드 로그인 + 방을 만든 서버의 멤버 확인이 필요하다.
// 브라우저로 나가는 방 정보는 toRoomView(보는 사람 기준)뿐이다 — 남의 비공개 카드·덱 순서는 넣지 않는다.
import { Router, type Request, type Response } from "express";
import { EngineError } from "../../games/limit/engine";
import type { MemberLookup, MemberProfile } from "../../games/membership";
import { toRoomView } from "../../games/room-view";
import { RoomError, type PlayerAction, type Room, type RoomManager } from "../../games/rooms";
import { readCookie } from "../discord-oauth";
import { isSameOrigin } from "../origin";
import type { WebSessionStore } from "../web-session-store";
import { WEB_SESSION_COOKIE } from "./web-auth";

/** 실시간 갱신 연결이 중간 장비에서 끊기지 않게 보내는 빈 신호 간격 */
const SSE_PING_INTERVAL_MS = 25_000;

export interface GameRouterDeps {
  rooms: RoomManager;
  lookupMember: MemberLookup;
  sessions: WebSessionStore;
}

/** 검사를 모두 통과한 요청의 방·사용자 */
interface Access {
  room: Room;
  userId: string;
  member: MemberProfile;
}

type ActionName =
  | "join"
  | "ready"
  | "leave"
  | "start"
  | "end"
  | "reveal"
  | "call"
  | "raise"
  | "fold"
  | "hit"
  | "stay";

/** 방 관리 행동 (게임 행동이 아닌 것) */
type RoomActionName = "join" | "ready" | "leave" | "start" | "end";

const ACTION_NAMES: ReadonlySet<string> = new Set<ActionName>([
  "join",
  "ready",
  "leave",
  "start",
  "end",
  "reveal",
  "call",
  "raise",
  "fold",
  "hit",
  "stay",
]);

class InvalidBodyError extends Error {
  constructor() {
    super("invalid_body");
    this.name = "InvalidBodyError";
  }
}

/** 방 코드는 대문자로 만든다. 주소에 소문자로 적어도 같은 방으로 본다. */
function roomCode(req: Request): string {
  return String(req.params.code ?? "").toUpperCase();
}

function bodyField(req: Request, key: string): unknown {
  const body: unknown = req.body;
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}

/** 본문의 정수 필드. 정수가 아니면(문자열·소수·null·없음) InvalidBodyError. */
function integerField(req: Request, key: string): number {
  const value = bodyField(req, key);
  if (typeof value !== "number" || !Number.isInteger(value)) throw new InvalidBodyError();
  return value;
}

/** 본문의 true/false 필드. 없으면 fallback(없으면 필수), 참·거짓이 아니면(문자열·숫자·null) InvalidBodyError. */
function booleanField(req: Request, key: string, fallback?: boolean): boolean {
  const value = bodyField(req, key);
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "boolean") throw new InvalidBodyError();
  return value;
}

function toPlayerAction(name: Exclude<ActionName, RoomActionName>, req: Request): PlayerAction {
  switch (name) {
    case "reveal":
      return { type: "reveal", cardIndex: integerField(req, "cardIndex") };
    case "raise":
      return { type: "raise", total: integerField(req, "total") };
    case "call":
    case "fold":
    case "hit":
    case "stay":
      return { type: name };
  }
}

/** 행동 하나를 방 관리자에 적용한다. 규칙 위반은 RoomError·EngineError로 던져진다. */
function applyNamedAction(rooms: RoomManager, access: Access, name: ActionName, req: Request): Room {
  const { room, userId, member } = access;
  switch (name) {
    case "join":
      // { auto: true } = 방 화면이 열릴 때 브라우저가 대신 부르는 자동 참가 (스스로 나간 사람은 다시 앉히지 않는다)
      return rooms.join(room.code, member, { auto: booleanField(req, "auto", false) });
    case "ready":
      return rooms.setReady(room.code, userId, booleanField(req, "ready"));
    case "leave":
      return rooms.leave(room.code, userId);
    case "start":
      return rooms.start(room.code, userId);
    case "end":
      return rooms.end(room.code, userId);
    default:
      return rooms.act(room.code, userId, toPlayerAction(name, req));
  }
}

function sendError(res: Response, error: unknown, label: string): void {
  if (error instanceof InvalidBodyError) {
    res.status(400).json({ error: "invalid_body" });
    return;
  }
  if (error instanceof RoomError) {
    // 검사 직후 방이 지워졌으면 처음부터 없던 것처럼 404
    res.status(error.code === "not_found" ? 404 : 409).json({ error: error.code });
    return;
  }
  if (error instanceof EngineError) {
    res.status(409).json({ error: error.code });
    return;
  }
  console.error(`[게임] ${label} 실패:`, error);
  res.status(500).json({ error: "internal_error" });
}

export function createGameRouter(deps: GameRouterDeps): Router {
  const router = Router();
  const { rooms } = deps;

  /**
   * 공통 검사: 세션 없음 401 → 방 없음 404 → 서버 멤버 아님 403 → (POST) 다른 출처 403.
   * 통과하면 Access, 아니면 응답을 보내고 null.
   */
  async function authorize(req: Request, res: Response, checkOrigin: boolean): Promise<Access | null> {
    const user = await deps.sessions.get(readCookie(req.headers.cookie, WEB_SESSION_COOKIE));
    if (!user) {
      res.status(401).json({ error: "login_required" });
      return null;
    }
    const room = rooms.get(roomCode(req));
    if (!room) {
      res.status(404).json({ error: "not_found" });
      return null;
    }
    const member = await deps.lookupMember(room.guildId, user.id);
    if (!member) {
      res.status(403).json({ error: "not_member" });
      return null;
    }
    if (checkOrigin && !isSameOrigin(req)) {
      res.status(403).json({ error: "bad_origin" });
      return null;
    }
    return { room, userId: user.id, member };
  }

  router.get("/game/limit/:code", async (req, res) => {
    try {
      const access = await authorize(req, res, false);
      if (!access) return;
      // SSE가 안 돼 조회로 바뀐 화면도 접속 중으로 친다 (빈 방 판정)
      rooms.touch(access.room.code, access.userId);
      res.set("Cache-Control", "no-store");
      res.json({ room: toRoomView(access.room, access.userId) });
    } catch (error) {
      sendError(res, error, "상태 조회");
    }
  });

  router.get("/game/limit/:code/events", async (req, res) => {
    let access: Access | null;
    try {
      access = await authorize(req, res, false);
    } catch (error) {
      sendError(res, error, "실시간 갱신 연결");
      return;
    }
    if (!access) return;
    // 검사를 기다리는 동안 브라우저가 이미 떠났으면 close 가 지나갔으므로 아무것도 등록하지 않는다
    if (res.destroyed || req.socket.destroyed) return;
    const { userId } = access;
    // 코드가 아니라 방 객체로 비교한다 (끝난 방이 지워진 뒤 같은 코드의 새 방이 생겨도 섞이지 않게)
    const watched = access.room;

    // 정리 작업을 먼저 묶어 두고 close 에 건 다음에 연결한다 (중간에 끊겨도 빠짐없이 풀리게)
    let disconnect: (() => void) | null = null;
    let ping: NodeJS.Timeout | null = null;
    let lastSent = "";
    const sendState = (room: Room): void => {
      if (res.writableEnded || res.destroyed) return;
      const data = JSON.stringify(toRoomView(room, userId));
      // 같은 상태를 두 번 보내지 않는다 ("end"는 마지막 "change" 직후에 온다)
      if (data === lastSent) return;
      lastSent = data;
      res.write(`event: state\ndata: ${data}\n\n`);
    };
    const onRoomEvent = (room: Room): void => {
      if (room === watched) sendState(room);
    };
    const cleanup = (): void => {
      if (ping) clearInterval(ping);
      ping = null;
      rooms.off("change", onRoomEvent);
      rooms.off("end", onRoomEvent);
      disconnect?.();
      disconnect = null;
    };
    // 요청 객체의 close는 Node 버전에 따라 본문을 다 읽은 직후에도 오므로, 응답 쪽 close로 끊김을 잡는다
    res.on("close", cleanup);

    try {
      disconnect = rooms.connect(watched.code, userId);
    } catch (error) {
      cleanup();
      sendError(res, error, "실시간 갱신 연결");
      return;
    }
    rooms.on("change", onRoomEvent);
    rooms.on("end", onRoomEvent);
    ping = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
    }, SSE_PING_INTERVAL_MS);

    res.status(200);
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    sendState(watched);
  });

  router.post("/game/limit/:code/:action", async (req, res, next) => {
    const name = req.params.action;
    if (!ACTION_NAMES.has(name)) return next();
    try {
      const access = await authorize(req, res, true);
      if (!access) return;
      const room = applyNamedAction(rooms, access, name as ActionName, req);
      res.json({ room: toRoomView(room, access.userId) });
    } catch (error) {
      sendError(res, error, `행동(${name})`);
    }
  });

  return router;
}
