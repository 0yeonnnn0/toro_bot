import crypto from "crypto";

const DISCORD_API_BASE = "https://discord.com/api/v10";
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_OAUTH_STATES = 2_048;
// 로그인 후 돌아갈 수 있는 주소: 게임 화면(/game/<종류>/<방코드>)만 허용한다
const RETURN_TO_PATTERN = /^\/game\/[a-z]+\/[A-Za-z0-9]{4,16}$/;
const DEFAULT_RETURN_TO = "/";

export interface DiscordOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface DiscordIdentity {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

interface PendingOAuthState {
  returnTo: string;
  expiresAt: number;
}

// 로그인 중간 상태(state)는 몇 분짜리라 메모리에 둔다
const oauthStates = new Map<string, PendingOAuthState>();

/** 만료된 state 를 지우고 지운 개수를 돌려준다. */
export function pruneDiscordOAuthStates(now = Date.now()): number {
  let removed = 0;
  for (const [state, pending] of oauthStates) {
    if (pending.expiresAt < now) {
      oauthStates.delete(state);
      removed += 1;
    }
  }
  return removed;
}

function evictOldest<K, V>(store: Map<K, V>, limit: number): void {
  while (store.size >= limit) {
    const oldest = store.keys().next().value as K | undefined;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

/** 공개 주소 (끝의 `/` 제거). 설정이 없으면 빈 문자열. */
export function publicBaseUrl(): string {
  return (process.env.TORO_PUBLIC_URL || process.env.PUBLIC_BASE_URL || process.env.DASHBOARD_PUBLIC_URL || "")
    .replace(/\/$/, "");
}

/** 돌아갈 주소가 게임 화면 상대 경로일 때만 그대로, 아니면 `/`. */
export function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== "string" || !RETURN_TO_PATTERN.test(raw)) return DEFAULT_RETURN_TO;
  return raw;
}

export function getDiscordOAuthConfig(): DiscordOAuthConfig | null {
  const clientId = process.env.DISCORD_CLIENT_ID || "";
  const clientSecret = process.env.DISCORD_CLIENT_SECRET || "";
  const redirectUri = process.env.DISCORD_REDIRECT_URI
    || (publicBaseUrl() ? `${publicBaseUrl()}/api/auth/discord/callback` : "http://localhost:3000/api/auth/discord/callback");
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri };
}

export function buildDiscordAuthorizeUrl(config: DiscordOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    scope: "identify",
    state,
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

/** 새 state 를 만들고 돌아갈 주소를 함께 기억한다. */
export function createDiscordOAuthState(returnTo: string, now = Date.now()): string {
  pruneDiscordOAuthStates(now);
  evictOldest(oauthStates, MAX_OAUTH_STATES);
  const state = crypto.randomBytes(24).toString("base64url");
  oauthStates.set(state, { returnTo: sanitizeReturnTo(returnTo), expiresAt: now + STATE_TTL_MS });
  return state;
}

/** state 를 한 번만 꺼낸다. 없거나 만료면 null. */
export function consumeDiscordOAuthState(state: string, now = Date.now()): { returnTo: string } | null {
  const pending = oauthStates.get(state);
  oauthStates.delete(state);
  if (!pending || pending.expiresAt < now) return null;
  return { returnTo: pending.returnTo };
}

export async function exchangeDiscordCode(code: string, config: DiscordOAuthConfig): Promise<string> {
  const response = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
    }),
  });
  if (!response.ok) throw new Error(`Discord OAuth token exchange failed: ${response.status}`);
  const data = await response.json() as { access_token?: string };
  if (!data.access_token) throw new Error("Discord OAuth response did not include an access token");
  return data.access_token;
}

async function discordGet<T>(path: string, accessToken: string): Promise<T> {
  const response = await fetch(`${DISCORD_API_BASE}${path}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error(`Discord API request failed: ${response.status}`);
  return await response.json() as T;
}

export async function fetchDiscordIdentity(accessToken: string): Promise<DiscordIdentity> {
  return discordGet<DiscordIdentity>("/users/@me", accessToken);
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const item of cookieHeader.split(";")) {
    const [key, ...value] = item.trim().split("=");
    if (key === name) {
      try {
        return decodeURIComponent(value.join("="));
      } catch {
        // 잘못 인코딩된 쿠키 값은 없는 것으로 본다
        return undefined;
      }
    }
  }
  return undefined;
}
