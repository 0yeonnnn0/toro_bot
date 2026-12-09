import express from "express";
import type { Server } from "http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSessionStore, WebSessionUser } from "../web-session-store";
import { createWebAuthRouter, WEB_SESSION_COOKIE } from "./web-auth";

const servers: Server[] = [];
const ORIGINAL_ENV = { ...process.env };
const RETURN_TO = "/game/limit/AB12CD";
const CONFIG = { clientId: "app_1", clientSecret: "secret", redirectUri: "https://bot.example.com/api/auth/discord/callback" };

beforeEach(() => {
  // 공개 주소가 설정돼 있으면 Origin 검사 기준이 바뀌므로 테스트에서는 비운다
  delete process.env.TORO_PUBLIC_URL;
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.DASHBOARD_PUBLIC_URL;
});

afterEach(async () => {
  process.env = { ...ORIGINAL_ENV };
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()))));
});

/** 메모리에 세션을 두는 가짜 저장소. */
function memorySessions(): WebSessionStore & { tokens: Map<string, WebSessionUser> } {
  const tokens = new Map<string, WebSessionUser>();
  let counter = 0;
  return {
    tokens,
    async create(user) {
      counter += 1;
      const token = `token_${counter}`;
      tokens.set(token, user);
      return token;
    },
    async get(token) {
      return token ? tokens.get(token) ?? null : null;
    },
    async delete(token) {
      if (token) tokens.delete(token);
    },
  };
}

async function startApp(router = createWebAuthRouter({ sessions: memorySessions() })) {
  const app = express();
  app.use("/api", router);
  const server: Server = await new Promise(resolve => {
    const instance = app.listen(0, () => resolve(instance));
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return `http://127.0.0.1:${address.port}`;
}

function firstCookie(response: Response): string {
  const header = response.headers.get("set-cookie");
  if (!header) throw new Error("No set-cookie header");
  return header.split(";")[0];
}

describe("web Discord auth routes", () => {
  it("fails closed when Discord OAuth is not configured", async () => {
    const base = await startApp(createWebAuthRouter({ getConfig: () => null, sessions: memorySessions() }));

    const response = await fetch(`${base}/api/auth/discord?return_to=${encodeURIComponent(RETURN_TO)}`, { redirect: "manual" });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${RETURN_TO}?login_error=oauth_unavailable`);
  });

  it("ignores a return target outside the game pages", async () => {
    const base = await startApp(createWebAuthRouter({ getConfig: () => null, sessions: memorySessions() }));

    const response = await fetch(`${base}/api/auth/discord?return_to=${encodeURIComponent("https://evil.com/")}`, { redirect: "manual" });

    expect(response.headers.get("location")).toBe("/?login_error=oauth_unavailable");
  });

  it("creates a web session after a state-checked Discord callback and returns to the game", async () => {
    const sessions = memorySessions();
    const base = await startApp(createWebAuthRouter({
      getConfig: () => CONFIG,
      exchangeCode: vi.fn(async () => "access_token"),
      fetchIdentity: vi.fn(async () => ({ id: "user_1", username: "tester", global_name: "테스터", avatar: "abc" })),
      sessions,
    }));

    const start = await fetch(`${base}/api/auth/discord?return_to=${encodeURIComponent(RETURN_TO)}`, { redirect: "manual" });
    const stateCookie = firstCookie(start);
    const authorizeUrl = new URL(start.headers.get("location")!);
    expect(authorizeUrl.searchParams.get("scope")).toBe("identify");

    const callback = await fetch(`${base}/api/auth/discord/callback?code=code_1&state=${authorizeUrl.searchParams.get("state")}`, {
      redirect: "manual",
      headers: { cookie: stateCookie },
    });

    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(RETURN_TO);
    const setCookie = callback.headers.get("set-cookie") || "";
    expect(setCookie).toContain(`${WEB_SESSION_COOKIE}=`);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(sessions.tokens.size).toBe(1);
    expect([...sessions.tokens.values()][0]).toEqual({ id: "user_1", username: "tester", globalName: "테스터", avatar: "abc" });
  });

  it("rejects a callback whose state cookie does not match", async () => {
    const base = await startApp(createWebAuthRouter({ getConfig: () => CONFIG, sessions: memorySessions() }));

    const start = await fetch(`${base}/api/auth/discord?return_to=${encodeURIComponent(RETURN_TO)}`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const response = await fetch(`${base}/api/auth/discord/callback?code=code_1&state=${state}`, {
      redirect: "manual",
      headers: { cookie: "toro_oauth_state=wrong" },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${RETURN_TO}?login_error=invalid_state`);
  });

  it("rejects an unknown state", async () => {
    const base = await startApp(createWebAuthRouter({ getConfig: () => CONFIG, sessions: memorySessions() }));

    const response = await fetch(`${base}/api/auth/discord/callback?code=code_1&state=wrong`, {
      redirect: "manual",
      headers: { cookie: "toro_oauth_state=wrong" },
    });

    expect(response.headers.get("location")).toBe("/?login_error=invalid_state");
  });

  it("reports a failed Discord exchange back to the game page", async () => {
    const base = await startApp(createWebAuthRouter({
      getConfig: () => CONFIG,
      exchangeCode: vi.fn(async () => { throw new Error("boom"); }),
      sessions: memorySessions(),
    }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const start = await fetch(`${base}/api/auth/discord?return_to=${encodeURIComponent(RETURN_TO)}`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const response = await fetch(`${base}/api/auth/discord/callback?code=code_1&state=${state}`, {
      redirect: "manual",
      headers: { cookie: firstCookie(start) },
    });

    expect(response.headers.get("location")).toBe(`${RETURN_TO}?login_error=oauth_failed`);
    errorSpy.mockRestore();
  });

  it("returns the logged-in user from the session store", async () => {
    const sessions = memorySessions();
    sessions.tokens.set("live", { id: "user_1", username: "tester", globalName: "테스터", avatar: null });
    const base = await startApp(createWebAuthRouter({ sessions }));

    const [ok, missing, unknown] = await Promise.all([
      fetch(`${base}/api/auth/session`, { headers: { cookie: `sid=admin; ${WEB_SESSION_COOKIE}=live` } }),
      fetch(`${base}/api/auth/session`),
      fetch(`${base}/api/auth/session`, { headers: { cookie: `${WEB_SESSION_COOKIE}=nope` } }),
    ]);

    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toEqual({ user: { id: "user_1", displayName: "테스터", avatarUrl: null } });
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toEqual({ error: "login_required" });
    expect(unknown.status).toBe(401);
  });

  it("logs out only for same-origin requests", async () => {
    const sessions = memorySessions();
    sessions.tokens.set("live", { id: "user_1", username: "tester", globalName: null, avatar: null });
    const base = await startApp(createWebAuthRouter({ sessions }));
    const cookie = `${WEB_SESSION_COOKIE}=live`;

    const noOrigin = await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { cookie } });
    const otherOrigin = await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { cookie, origin: "https://evil.example" } });
    expect(noOrigin.status).toBe(403);
    expect(otherOrigin.status).toBe(403);
    expect(sessions.tokens.has("live")).toBe(true);

    const sameOrigin = await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { cookie, origin: base } });
    expect(sameOrigin.status).toBe(200);
    expect(sessions.tokens.has("live")).toBe(false);
    expect(sameOrigin.headers.get("set-cookie") || "").toContain(`${WEB_SESSION_COOKIE}=;`);
  });
});
