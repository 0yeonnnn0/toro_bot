import { Router, type Request, type Response } from "express";
import {
  buildDiscordAuthorizeUrl,
  consumeDiscordOAuthState,
  createDiscordOAuthState,
  exchangeDiscordCode,
  fetchDiscordIdentity,
  getDiscordOAuthConfig,
  readCookie,
  sanitizeReturnTo,
  type DiscordOAuthConfig,
} from "../discord-oauth";
import { isSameOrigin } from "../origin";
import {
  prismaWebSessionStore,
  WEB_SESSION_TTL_MS,
  webUserProfile,
  type WebSessionStore,
} from "../web-session-store";

const OAUTH_STATE_COOKIE = "toro_oauth_state";
const OAUTH_STATE_COOKIE_MAX_AGE_MS = 10 * 60 * 1000;
export const WEB_SESSION_COOKIE = "toro_user_sid";

type LoginError = "oauth_unavailable" | "invalid_state" | "oauth_failed";

interface WebAuthDependencies {
  getConfig: () => DiscordOAuthConfig | null;
  exchangeCode: typeof exchangeDiscordCode;
  fetchIdentity: typeof fetchDiscordIdentity;
  sessions: WebSessionStore;
}

const defaultDependencies: WebAuthDependencies = {
  getConfig: getDiscordOAuthConfig,
  exchangeCode: exchangeDiscordCode,
  fetchIdentity: fetchDiscordIdentity,
  sessions: prismaWebSessionStore,
};

function cookieOptions(secure: boolean, maxAge: number) {
  return { httpOnly: true, sameSite: "lax" as const, secure, maxAge, path: "/" };
}

/** 공개 주소가 https 일 때만 쿠키에 Secure 를 붙인다. */
function isSecure(config: DiscordOAuthConfig | null): boolean {
  return config?.redirectUri.startsWith("https://") ?? false;
}

/** 돌아갈 주소(이미 검사된 게임 경로 또는 `/`)에 로그인 오류를 붙인다. */
function withLoginError(returnTo: string, error: LoginError): string {
  return `${returnTo}?login_error=${error}`;
}

function queryString(req: Request, key: string): string {
  const value = req.query[key];
  return typeof value === "string" ? value : "";
}

function clearStateCookie(res: Response, secure: boolean): void {
  res.clearCookie(OAUTH_STATE_COOKIE, { httpOnly: true, sameSite: "lax", secure, path: "/" });
}

export function createWebAuthRouter(overrides: Partial<WebAuthDependencies> = {}): Router {
  const router = Router();
  const deps: WebAuthDependencies = { ...defaultDependencies, ...overrides };

  router.get("/auth/discord", (req, res) => {
    const returnTo = sanitizeReturnTo(req.query.return_to);
    const config = deps.getConfig();
    if (!config) return res.redirect(withLoginError(returnTo, "oauth_unavailable"));

    const state = createDiscordOAuthState(returnTo);
    res.cookie(OAUTH_STATE_COOKIE, state, cookieOptions(isSecure(config), OAUTH_STATE_COOKIE_MAX_AGE_MS));
    return res.redirect(buildDiscordAuthorizeUrl(config, state));
  });

  router.get("/auth/discord/callback", async (req, res) => {
    const state = queryString(req, "state");
    const code = queryString(req, "code");
    const cookieState = readCookie(req.headers.cookie, OAUTH_STATE_COOKIE);
    // state 는 성공·실패와 관계없이 한 번만 쓴다. 돌아갈 주소는 state 에 기억해 둔 값뿐이다.
    const pending = state ? consumeDiscordOAuthState(state) : null;
    const returnTo = pending?.returnTo ?? sanitizeReturnTo(undefined);

    const config = deps.getConfig();
    clearStateCookie(res, isSecure(config));
    if (!config) return res.redirect(withLoginError(returnTo, "oauth_unavailable"));
    if (!pending || state !== cookieState) return res.redirect(withLoginError(returnTo, "invalid_state"));
    // 사용자가 디스코드 화면에서 취소하면 code 없이 error 만 온다
    if (!code) return res.redirect(withLoginError(returnTo, "oauth_failed"));

    try {
      const accessToken = await deps.exchangeCode(code, config);
      const identity = await deps.fetchIdentity(accessToken);
      const token = await deps.sessions.create({
        id: identity.id,
        username: identity.username,
        globalName: identity.global_name ?? null,
        avatar: identity.avatar ?? null,
      });
      res.cookie(WEB_SESSION_COOKIE, token, cookieOptions(isSecure(config), WEB_SESSION_TTL_MS));
      return res.redirect(returnTo);
    } catch (err) {
      console.error(`[Discord OAuth] 로그인 실패: ${(err as Error).message}`);
      return res.redirect(withLoginError(returnTo, "oauth_failed"));
    }
  });

  router.get("/auth/session", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const user = await deps.sessions.get(readCookie(req.headers.cookie, WEB_SESSION_COOKIE));
      if (!user) return res.status(401).json({ error: "login_required" });
      return res.json({ user: webUserProfile(user) });
    } catch (err) {
      console.error(`[Discord OAuth] 세션 조회 실패: ${(err as Error).message}`);
      return res.status(500).json({ error: "session_unavailable" });
    }
  });

  router.post("/auth/logout", async (req, res) => {
    if (!isSameOrigin(req)) return res.status(403).json({ error: "bad_origin" });
    try {
      await deps.sessions.delete(readCookie(req.headers.cookie, WEB_SESSION_COOKIE));
    } catch (err) {
      console.error(`[Discord OAuth] 세션 삭제 실패: ${(err as Error).message}`);
      return res.status(500).json({ error: "session_unavailable" });
    }
    res.clearCookie(WEB_SESSION_COOKIE, { httpOnly: true, sameSite: "lax", secure: isSecure(deps.getConfig()), path: "/" });
    return res.json({ ok: true });
  });

  return router;
}
