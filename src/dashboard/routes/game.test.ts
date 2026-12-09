import express from "express";
import type { Server } from "http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMIT_CONFIG, type LimitConfig } from "../../games/limit/config";
import type { RoundSetup } from "../../games/limit/engine";
import { rigged } from "../../games/limit/test-helpers";
import type { MemberLookup, MemberProfile } from "../../games/membership";
import type { RoomView } from "../../games/room-view";
import { RoomManager } from "../../games/rooms";
import { jsonErrorHandler } from "../error-handler";
import type { WebSessionStore, WebSessionUser } from "../web-session-store";
import { createDevGameRouter, devGameEnabled, devMemberLookup } from "./dev-game";
import { createGameRouter } from "./game";
import { WEB_SESSION_COOKIE } from "./web-auth";

const GUILD = "guild-1";
const CHANNEL = "channel-1";
const ORIGINAL_ENV = { ...process.env };

/** 덱이 비어 있어 히트/스테이를 건너뛰는 라운드. 손패는 자리 순서로 나눠 준다 */
const QUIET_ROUND: RoundSetup = {
  limit: 9,
  hands: [
    [1, 1, 1],
    [2, 2, 2],
    [3, 3, 3],
  ],
  deck: [],
};

const servers: Server[] = [];
const managers: RoomManager[] = [];
const aborts: AbortController[] = [];

beforeEach(() => {
  // 공개 주소가 설정돼 있으면 Origin 검사 기준이 바뀌므로 테스트에서는 비운다
  delete process.env.TORO_PUBLIC_URL;
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.DASHBOARD_PUBLIC_URL;
});

afterEach(async () => {
  process.env = { ...ORIGINAL_ENV };
  for (const controller of aborts.splice(0)) controller.abort();
  for (const manager of managers.splice(0)) manager.dispose();
  await Promise.all(
    servers.splice(0).map(server => {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
    }),
  );
});

function profile(userId: string): MemberProfile {
  return { userId, displayName: userId.toUpperCase(), avatarUrl: null };
}

/** 토큰 "token-<id>" → 사용자 <id> 인 가짜 세션 저장소. */
function fakeSessions(): WebSessionStore {
  return {
    async create(user) {
      return `token-${user.id}`;
    },
    async get(token) {
      if (!token?.startsWith("token-")) return null;
      const id = token.slice("token-".length);
      const user: WebSessionUser = { id, username: id, globalName: null, avatar: null };
      return user;
    },
    async delete() {},
  };
}

interface TestApp {
  base: string;
  rooms: RoomManager;
  members: Set<string>;
}

async function startApp(options: { config?: LimitConfig; lookupDelayMs?: number } = {}): Promise<TestApp> {
  const rooms = new RoomManager({ config: options.config, ctx: rigged(Array.from({ length: 50 }, () => QUIET_ROUND)) });
  managers.push(rooms);
  const members = new Set(["a", "b", "c"]);
  const lookupMember: MemberLookup = async (guildId, userId) => {
    if (options.lookupDelayMs) await new Promise(resolve => setTimeout(resolve, options.lookupDelayMs));
    return guildId === GUILD && members.has(userId) ? profile(userId) : null;
  };

  const app = express();
  app.use(express.json());
  app.use("/api", createGameRouter({ rooms, lookupMember, sessions: fakeSessions() }));
  app.use(jsonErrorHandler);
  const server: Server = await new Promise(resolve => {
    const instance = app.listen(0, () => resolve(instance));
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return { base: `http://127.0.0.1:${address.port}`, rooms, members };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function cookieFor(userId: string): string {
  return `${WEB_SESSION_COOKIE}=token-${userId}`;
}

function get(app: TestApp, path: string, userId?: string): Promise<Response> {
  return fetch(app.base + path, { headers: userId ? { cookie: cookieFor(userId) } : {} });
}

function post(app: TestApp, path: string, userId: string, body?: unknown, origin = app.base): Promise<Response> {
  return fetch(app.base + path, {
    method: "POST",
    headers: { cookie: cookieFor(userId), origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function viewOf(app: TestApp, code: string, userId: string): Promise<RoomView> {
  const response = await get(app, `/api/game/limit/${code}`, userId);
  expect(response.status).toBe(200);
  return ((await response.json()) as { room: RoomView }).room;
}

/** a·b·c 를 앉히고(방장 a) b·c 가 준비한 뒤 시작한 방의 코드. */
function startedRoom(app: TestApp): string {
  const { room } = app.rooms.create(GUILD, CHANNEL, "a");
  for (const id of ["a", "b", "c"]) app.rooms.join(room.code, profile(id));
  for (const id of ["b", "c"]) app.rooms.setReady(room.code, id, true);
  app.rooms.start(room.code, "a");
  return room.code;
}

/** 모두 첫 카드를 공개해 1차 베팅으로 넘긴다. */
function revealAll(app: TestApp, code: string): void {
  for (const id of ["a", "b", "c"]) app.rooms.act(code, id, { type: "reveal", cardIndex: 0 });
}

function turnOf(app: TestApp, code: string): string {
  const game = app.rooms.get(code)?.game;
  if (!game || game.turn === null) throw new Error("차례가 없다");
  return game.players[game.turn].id;
}

/** SSE 응답에서 state 이벤트를 하나씩 꺼내는 읽기 도구. */
function sseReader(response: Response): { next: () => Promise<RoomView>; raw: () => string } {
  if (!response.body) throw new Error("No body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let all = "";
  return {
    raw: () => all,
    async next() {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const lines = block.split("\n");
          if (!lines.includes("event: state")) continue;
          const data = lines.find(line => line.startsWith("data: "));
          if (!data) continue;
          return JSON.parse(data.slice("data: ".length)) as RoomView;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("스트림이 끝났다");
        const text = decoder.decode(value, { stream: true });
        buffer += text;
        all += text;
      }
    },
  };
}

describe("game API", () => {
  it("requires a login", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const response = await get(app, `/api/game/limit/${room.code}`);

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "login_required" });
  });

  it("refuses users outside the room's server", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const response = await get(app, `/api/game/limit/${room.code}`, "outsider");
    const join = await post(app, `/api/game/limit/${room.code}/join`, "outsider");

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "not_member" });
    expect(join.status).toBe(403);
    expect(app.rooms.get(room.code)?.seats).toEqual([]);
  });

  it("returns 404 for an unknown room", async () => {
    const app = await startApp();

    const response = await get(app, "/api/game/limit/ZZZZZZ", "a");
    const action = await post(app, "/api/game/limit/ZZZZZZ/join", "a");

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "not_found" });
    expect(action.status).toBe(404);
  });

  it("returns the viewer's room state without caching", async () => {
    const app = await startApp();
    const code = startedRoom(app);

    const response = await get(app, `/api/game/limit/${code}`, "b");
    const { room } = (await response.json()) as { room: RoomView };

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(room.me).toEqual({ userId: "b", isHost: false, seated: true });
    expect(room.game?.me?.hand).toEqual([2, 2, 2]);
    expect(room.game?.seats.find(seat => seat.id === "a")?.hand).toBeNull();
  });

  it("marks a member as present on a successful GET only", async () => {
    const app = await startApp();
    const code = startedRoom(app);
    const touch = vi.spyOn(app.rooms, "touch");

    expect((await get(app, `/api/game/limit/${code}`)).status).toBe(401);
    expect((await get(app, `/api/game/limit/${code}`, "outsider")).status).toBe(403);
    expect((await get(app, "/api/game/limit/ZZZZZZ", "b")).status).toBe(404);
    expect(touch).not.toHaveBeenCalled();

    expect((await get(app, `/api/game/limit/${code}`, "b")).status).toBe(200);
    expect(touch).toHaveBeenCalledTimes(1);
    expect(touch).toHaveBeenCalledWith(code, "b");
  });

  it("joins with the member profile, readies up and lets the host start", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const joinA = await post(app, `/api/game/limit/${room.code}/join`, "a", { auto: true });
    const joinB = await post(app, `/api/game/limit/${room.code}/join`, "b");
    const startEarly = await post(app, `/api/game/limit/${room.code}/start`, "a");
    const readyB = await post(app, `/api/game/limit/${room.code}/ready`, "b", { ready: true });
    const startByB = await post(app, `/api/game/limit/${room.code}/start`, "b");
    const start = await post(app, `/api/game/limit/${room.code}/start`, "a");

    expect(joinA.status).toBe(200);
    expect(((await joinB.json()) as { room: RoomView }).room.seats).toEqual([
      { ...profile("a"), ready: false },
      { ...profile("b"), ready: false },
    ]);
    expect(startEarly.status).toBe(409);
    await expect(startEarly.json()).resolves.toEqual({ error: "not_all_ready" });
    expect(((await readyB.json()) as { room: RoomView }).room.seats.map(s => s.ready)).toEqual([false, true]);
    expect(startByB.status).toBe(409);
    await expect(startByB.json()).resolves.toEqual({ error: "not_host" });
    expect(start.status).toBe(200);
    expect(app.rooms.get(room.code)?.status).toBe("playing");
  });

  it("validates join and ready bodies and their permissions", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");
    const path = (action: string) => `/api/game/limit/${room.code}/${action}`;
    await post(app, path("join"), "a");
    await post(app, path("join"), "b");

    for (const body of [undefined, {}, { ready: "yes" }, { ready: 1 }, { ready: null }]) {
      const response = await post(app, path("ready"), "b", body);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "invalid_body" });
    }
    const badAuto = await post(app, path("join"), "c", { auto: "true" });
    expect(badAuto.status).toBe(400);

    const hostReady = await post(app, path("ready"), "a", { ready: true });
    const spectatorReady = await post(app, path("ready"), "c", { ready: true });
    expect(hostReady.status).toBe(409);
    await expect(hostReady.json()).resolves.toEqual({ error: "host_cannot_ready" });
    expect(spectatorReady.status).toBe(409);
    await expect(spectatorReady.json()).resolves.toEqual({ error: "not_seated" });
    expect(app.rooms.get(room.code)?.seats.map(s => s.ready)).toEqual([false, false]);
  });

  it("never seats more than the maximum on concurrent joins and skips a left user's auto-join", async () => {
    const app = await startApp();
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    for (const id of ids) app.members.add(id);
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const responses = await Promise.all(ids.map(id => post(app, `/api/game/limit/${room.code}/join`, id, { auto: true })));

    const statuses = responses.map(r => r.status);
    expect(statuses.filter(status => status === 200)).toHaveLength(LIMIT_CONFIG.maxPlayers);
    expect(statuses.filter(status => status === 409)).toHaveLength(ids.length - LIMIT_CONFIG.maxPlayers);
    expect(app.rooms.get(room.code)?.seats).toHaveLength(LIMIT_CONFIG.maxPlayers);

    // 스스로 나간 사람의 자동 참가는 200 이지만 앉히지 않는다. [참가하기](auto 없음)는 앉힌다
    const seated = app.rooms.get(room.code)?.seats.map(s => s.userId) ?? [];
    const leaver = seated[seated.length - 1];
    await post(app, `/api/game/limit/${room.code}/leave`, leaver);
    const auto = await post(app, `/api/game/limit/${room.code}/join`, leaver, { auto: true });
    expect(auto.status).toBe(200);
    expect(((await auto.json()) as { room: RoomView }).room.me.seated).toBe(false);
    const explicit = await post(app, `/api/game/limit/${room.code}/join`, leaver);
    expect(((await explicit.json()) as { room: RoomView }).room.me.seated).toBe(true);
  });

  it("keeps GET free of seating side effects", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const view = await viewOf(app, room.code, "b");

    expect(view.me.seated).toBe(false);
    expect(app.rooms.get(room.code)?.seats).toEqual([]);
  });

  it("does not accept the old sit action", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const response = await post(app, `/api/game/limit/${room.code}/sit`, "a");

    expect(response.status).toBe(404);
    expect(app.rooms.get(room.code)?.seats).toEqual([]);
  });

  it("rejects POSTs from another origin", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const response = await post(app, `/api/game/limit/${room.code}/join`, "a", undefined, "https://evil.example");

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "bad_origin" });
    expect(app.rooms.get(room.code)?.seats).toEqual([]);
  });

  it("rejects a duplicated call", async () => {
    const app = await startApp();
    const code = startedRoom(app);
    revealAll(app, code);
    // 첫 차례가 레이즈해야 다음 사람의 콜에 칩이 든다
    const raiser = turnOf(app, code);
    const raise = await post(app, `/api/game/limit/${code}/raise`, raiser, { total: 3 });
    expect(raise.status).toBe(200);
    const caller = turnOf(app, code);
    const before = app.rooms.get(code)?.game?.players.find(p => p.id === caller);
    expect(before?.contributed).toBe(1);

    const responses = await Promise.all([
      post(app, `/api/game/limit/${code}/call`, caller),
      post(app, `/api/game/limit/${code}/call`, caller),
    ]);

    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const rejected = responses.find(r => r.status === 409);
    await expect(rejected?.json()).resolves.toEqual({ error: "not_your_turn" });
    const after = app.rooms.get(code)?.game?.players.find(p => p.id === caller);
    expect(after?.contributed).toBe(3);
    expect(after?.chips).toBe((before?.chips ?? 0) - 2);
  });

  it("rejects malformed raise totals", async () => {
    const app = await startApp();
    const code = startedRoom(app);
    revealAll(app, code);
    const raiser = turnOf(app, code);
    const potBefore = app.rooms.get(code)?.game?.pot;

    for (const total of ["10", 3.5, -1, 1e9, null]) {
      const response = await post(app, `/api/game/limit/${code}/raise`, raiser, { total });
      const body = (await response.json()) as { error: string };
      if (Number.isInteger(total)) {
        expect(response.status).toBe(409);
        expect(body).toEqual({ error: "invalid_amount" });
      } else {
        expect(response.status).toBe(400);
        expect(body).toEqual({ error: "invalid_body" });
      }
    }
    const missing = await post(app, `/api/game/limit/${code}/raise`, raiser);
    expect(missing.status).toBe(400);

    const game = app.rooms.get(code)?.game;
    expect(game?.pot).toBe(potBefore);
    expect(turnOf(app, code)).toBe(raiser);
  });

  it("validates the revealed card index", async () => {
    const app = await startApp();
    const code = startedRoom(app);

    const bad = await post(app, `/api/game/limit/${code}/reveal`, "a", { cardIndex: "0" });
    const good = await post(app, `/api/game/limit/${code}/reveal`, "a", { cardIndex: 2 });

    expect(bad.status).toBe(400);
    await expect(bad.json()).resolves.toEqual({ error: "invalid_body" });
    expect(good.status).toBe(200);
    expect(((await good.json()) as { room: RoomView }).room.game?.me?.chosenIndex).toBe(2);
  });

  it("streams a redacted state to each viewer", async () => {
    const app = await startApp();
    const code = startedRoom(app);
    const controller = new AbortController();
    aborts.push(controller);

    const response = await fetch(`${app.base}/api/game/limit/${code}/events`, {
      headers: { cookie: cookieFor("a") },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const events = sseReader(response);

    const first = await events.next();
    expect(first.me.userId).toBe("a");
    expect(first.game?.me?.hand).toEqual([1, 1, 1]);
    for (const seat of first.game?.seats ?? []) {
      if (seat.id !== "a") expect(seat.hand).toBeNull();
    }
    expect(JSON.stringify(first)).not.toContain("deck\"");

    // 다른 사람의 행동이 A 에게 A 기준 상태로 전달된다
    const reveal = await post(app, `/api/game/limit/${code}/reveal`, "b", { cardIndex: 1 });
    expect(reveal.status).toBe(200);
    const second = await events.next();
    expect(second.game?.version).toBeGreaterThan(first.game?.version ?? 0);
    expect(second.game?.seats.find(seat => seat.id === "b")?.chosen).toBe(true);
    expect(second.game?.seats.find(seat => seat.id === "b")?.hand).toBeNull();
    expect(second.game?.me?.hand).toEqual([1, 1, 1]);
    expect(events.raw()).not.toContain("[2,2,2]");

    controller.abort();
  });

  it("sends a final state when the room ends", async () => {
    const app = await startApp();
    const code = startedRoom(app);
    const controller = new AbortController();
    aborts.push(controller);
    const response = await fetch(`${app.base}/api/game/limit/${code}/events`, {
      headers: { cookie: cookieFor("b") },
      signal: controller.signal,
    });
    const events = sseReader(response);
    await events.next();

    const end = await post(app, `/api/game/limit/${code}/end`, "a");
    expect(end.status).toBe(200);
    const final = await events.next();

    expect(final.status).toBe("aborted");
    expect(final.outcome).toEqual({ kind: "aborted", reason: "host" });
    controller.abort();
  });

  it("cleans up when the client leaves before the stream opens", async () => {
    // 빈 방 판정을 짧게 해서, 연결이 새면 방이 닫히지 않는 것으로 드러나게 한다
    const config: LimitConfig = { ...LIMIT_CONFIG, emptyRoomMs: 300, sweepIntervalMs: 20 };
    const app = await startApp({ config, lookupDelayMs: 100 });
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");
    const controller = new AbortController();
    aborts.push(controller);

    const pending = fetch(`${app.base}/api/game/limit/${room.code}/events`, {
      headers: { cookie: cookieFor("a") },
      signal: controller.signal,
    }).catch(() => null);
    await sleep(30);
    controller.abort();
    await pending;
    await sleep(150);

    expect(app.rooms.listenerCount("change")).toBe(0);
    expect(app.rooms.listenerCount("end")).toBe(0);
    await sleep(500);
    expect(app.rooms.get(room.code)?.status).toBe("closed");
  });

  it("does not stream another room that reuses the code", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");
    const controller = new AbortController();
    aborts.push(controller);
    const response = await fetch(`${app.base}/api/game/limit/${room.code}/events`, {
      headers: { cookie: cookieFor("a") },
      signal: controller.signal,
    });
    const events = sseReader(response);
    await events.next();

    // 같은 코드를 가진 다른 방 객체의 변화는 이 연결에 오지 않는다
    const impostor = { ...room, hostId: "impostor" };
    app.rooms.emit("change", impostor);
    app.rooms.join(room.code, profile("b"));
    const next = await events.next();

    expect(next.hostId).toBe("a");
    expect(next.seats.map(seat => seat.userId)).toEqual(["b"]);
    controller.abort();
  });

  it("answers malformed JSON with a JSON error", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const response = await fetch(`${app.base}/api/game/limit/${room.code}/raise`, {
      method: "POST",
      headers: { cookie: cookieFor("a"), origin: app.base, "content-type": "application/json" },
      body: "{\"total\": 3",
    });

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({ error: "invalid_body" });
  });

  it("does not stream to users outside the room's server", async () => {
    const app = await startApp();
    const { room } = app.rooms.create(GUILD, CHANNEL, "a");

    const anonymous = await get(app, `/api/game/limit/${room.code}/events`);
    const outsider = await get(app, `/api/game/limit/${room.code}/events`, "outsider");

    expect(anonymous.status).toBe(401);
    expect(outsider.status).toBe(403);
  });
});

describe("dev game login", () => {
  it("is not registered in production", () => {
    process.env.NODE_ENV = "production";
    process.env.GAME_DEV_AUTH = "1";
    expect(devGameEnabled()).toBe(false);

    process.env.NODE_ENV = "development";
    expect(devGameEnabled()).toBe(true);

    // 개발 환경이라고 분명히 적었을 때만 켠다 (test·미설정은 꺼짐)
    process.env.NODE_ENV = "test";
    expect(devGameEnabled()).toBe(false);
    delete process.env.NODE_ENV;
    expect(devGameEnabled()).toBe(false);

    process.env.NODE_ENV = "development";
    delete process.env.GAME_DEV_AUTH;
    expect(devGameEnabled()).toBe(false);
  });

  it("issues a dev session and creates a room in the dev server", async () => {
    const rooms = new RoomManager({ ctx: rigged(Array.from({ length: 50 }, () => QUIET_ROUND)) });
    managers.push(rooms);
    const profiles = new Map<string, MemberProfile>();
    const created: WebSessionUser[] = [];
    const sessions = fakeSessions();
    const app = express();
    app.use(express.json());
    app.use("/api", createDevGameRouter({
      rooms,
      profiles,
      sessions: { ...sessions, create: async user => { created.push(user); return sessions.create(user); } },
    }));
    const server: Server = await new Promise(resolve => {
      const instance = app.listen(0, () => resolve(instance));
    });
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const base = `http://127.0.0.1:${address.port}`;
    const json = { "content-type": "application/json" };

    const evil = await fetch(`${base}/api/auth/dev-login`, {
      method: "POST", headers: { ...json, origin: "https://evil.example" }, body: JSON.stringify({ name: "kim" }),
    });
    const badName = await fetch(`${base}/api/auth/dev-login`, {
      method: "POST", headers: { ...json, origin: base }, body: JSON.stringify({ name: "a b;c" }),
    });
    const login = await fetch(`${base}/api/auth/dev-login`, {
      method: "POST", headers: { ...json, origin: base }, body: JSON.stringify({ name: "kim" }),
    });
    const anonymousCreate = await fetch(`${base}/api/game/limit/dev-create`, { method: "POST", headers: { origin: base } });
    const createRoom = await fetch(`${base}/api/game/limit/dev-create`, {
      method: "POST", headers: { origin: base, cookie: `${WEB_SESSION_COOKIE}=token-dev-kim` },
    });

    expect(evil.status).toBe(403);
    expect(badName.status).toBe(400);
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${WEB_SESSION_COOKIE}=token-dev-kim`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(created.map(user => user.id)).toEqual(["dev-kim"]);
    expect(profiles.get("dev-kim")).toEqual({ userId: "dev-kim", displayName: "kim", avatarUrl: null });
    expect(anonymousCreate.status).toBe(401);
    expect(createRoom.status).toBe(200);
    const { code } = (await createRoom.json()) as { code: string };
    expect(rooms.get(code)?.hostId).toBe("dev-kim");

    const lookup = devMemberLookup(profiles);
    await expect(lookup("dev-guild", "dev-kim")).resolves.toEqual(profiles.get("dev-kim"));
    await expect(lookup("other-guild", "dev-kim")).resolves.toBeNull();
    await expect(lookup("dev-guild", "dev-lee")).resolves.toBeNull();
  });
});

describe("jsonErrorHandler", () => {
  it("returns JSON for oversized bodies and unexpected errors without a stack", async () => {
    const app = express();
    app.use(express.json({ limit: "10b" }));
    app.post("/echo", (_req, res) => res.json({ ok: true }));
    app.get("/boom", () => {
      throw new Error("secret detail");
    });
    app.get("/missing", () => {
      throw Object.assign(new Error("ENOENT index.html"), { status: 404 });
    });
    app.use(jsonErrorHandler);
    const server: Server = await new Promise(resolve => {
      const instance = app.listen(0, () => resolve(instance));
    });
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const base = `http://127.0.0.1:${address.port}`;

    const large = await fetch(`${base}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(100) }),
    });
    const boom = await fetch(`${base}/boom`);
    const boomText = await boom.text();
    const missing = await fetch(`${base}/missing`);

    expect(large.status).toBe(413);
    await expect(large.json()).resolves.toEqual({ error: "too_large" });
    expect(boom.status).toBe(500);
    expect(JSON.parse(boomText)).toEqual({ error: "internal" });
    expect(boomText).not.toContain("secret detail");
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: "not_found" });
  });
});
