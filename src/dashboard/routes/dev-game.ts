// 개발 환경 전용 가짜 로그인과 임시 방 만들기. 디스코드 없이 로컬에서 여러 명이 Hit, Stay를 해 보기 위한 것이다.
// NODE_ENV=development 이고 GAME_DEV_AUTH=1 일 때만 등록된다 (production·test·미설정이면 꺼짐).
import { Router } from "express";
import type { MemberLookup, MemberProfile } from "../../games/membership";
import type { RoomManager } from "../../games/rooms";
import { getDiscordOAuthConfig, readCookie } from "../discord-oauth";
import { isSameOrigin } from "../origin";
import { WEB_SESSION_TTL_MS, webUserProfile, type WebSessionStore, type WebSessionUser } from "../web-session-store";
import { WEB_SESSION_COOKIE } from "./web-auth";

/** 가짜 사용자의 서버·채널 ID */
export const DEV_GUILD_ID = "dev-guild";
const DEV_CHANNEL_ID = "dev-channel";
/** 가짜 사용자 ID 앞에 붙는 글자 (실제 디스코드 ID는 숫자뿐이라 겹치지 않는다) */
const DEV_USER_PREFIX = "dev-";
/** 가짜 이름: 영문·숫자·한글·_·- 1~16자 */
const DEV_NAME_PATTERN = /^[A-Za-z0-9가-힣_-]{1,16}$/;

export function devGameEnabled(): boolean {
  return process.env.NODE_ENV === "development" && process.env.GAME_DEV_AUTH === "1";
}

export interface DevGameRouterDeps {
  rooms: RoomManager;
  sessions: WebSessionStore;
  profiles: Map<string, MemberProfile>;
}

/** web-auth.ts 와 같은 쿠키 옵션 (공개 주소가 https 일 때만 Secure). */
function sessionCookieOptions() {
  const secure = getDiscordOAuthConfig()?.redirectUri.startsWith("https://") ?? false;
  return { httpOnly: true, sameSite: "lax" as const, secure, maxAge: WEB_SESSION_TTL_MS, path: "/" };
}

function nameFrom(body: unknown): string | null {
  const value = typeof body === "object" && body !== null ? (body as Record<string, unknown>).name : undefined;
  return typeof value === "string" && DEV_NAME_PATTERN.test(value) ? value : null;
}

export function createDevGameRouter(deps: DevGameRouterDeps): Router {
  const router = Router();

  // 이름만으로 dev-<이름> 사용자의 실제 세션을 만든다 (같은 출처만)
  router.post("/auth/dev-login", async (req, res) => {
    if (!isSameOrigin(req)) return res.status(403).json({ error: "bad_origin" });
    const name = nameFrom(req.body);
    if (!name) return res.status(400).json({ error: "invalid_body" });

    const user: WebSessionUser = { id: `${DEV_USER_PREFIX}${name}`, username: name, globalName: name, avatar: null };
    try {
      const token = await deps.sessions.create(user);
      deps.profiles.set(user.id, { userId: user.id, displayName: name, avatarUrl: null });
      res.cookie(WEB_SESSION_COOKIE, token, sessionCookieOptions());
      return res.json({ user: webUserProfile(user) });
    } catch (error) {
      console.error("[게임] 개발용 로그인 실패:", error);
      return res.status(500).json({ error: "session_unavailable" });
    }
  });

  // 로그인한 사람이 방장인 임시 방 (같은 출처만). 이미 있으면 그 방 코드
  router.post("/game/limit/dev-create", async (req, res) => {
    try {
      const user = await deps.sessions.get(readCookie(req.headers.cookie, WEB_SESSION_COOKIE));
      if (!user) return res.status(401).json({ error: "login_required" });
      if (!isSameOrigin(req)) return res.status(403).json({ error: "bad_origin" });
      const { room } = deps.rooms.create(DEV_GUILD_ID, DEV_CHANNEL_ID, user.id);
      return res.json({ code: room.code });
    } catch (error) {
      console.error("[게임] 개발용 방 만들기 실패:", error);
      return res.status(500).json({ error: "internal_error" });
    }
  });

  return router;
}

/** 개발용 서버(dev-guild)에서 dev-login 으로 등록된 사용자만 멤버로 본다. */
export function devMemberLookup(profiles: Map<string, MemberProfile>): MemberLookup {
  return async (guildId, userId) => {
    if (guildId !== DEV_GUILD_ID) return null;
    const found = profiles.get(userId);
    return found ? { ...found } : null;
  };
}
