import { afterEach, describe, expect, it } from "vitest";
import {
  buildDiscordAuthorizeUrl,
  consumeDiscordOAuthState,
  createDiscordOAuthState,
  getDiscordOAuthConfig,
  pruneDiscordOAuthStates,
  publicBaseUrl,
  readCookie,
  sanitizeReturnTo,
} from "./discord-oauth";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("Discord web OAuth", () => {
  it("requests only the identify scope with a state-bound callback", () => {
    const url = new URL(buildDiscordAuthorizeUrl({
      clientId: "app_1",
      clientSecret: "secret",
      redirectUri: "https://bot.example.com/api/auth/discord/callback",
    }, "state_1"));

    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe("app_1");
    expect(url.searchParams.get("scope")).toBe("identify");
    expect(url.searchParams.get("state")).toBe("state_1");
  });

  it("uses the public TORO URL for the callback", () => {
    process.env.DISCORD_CLIENT_ID = "app_1";
    process.env.DISCORD_CLIENT_SECRET = "secret";
    process.env.TORO_PUBLIC_URL = "https://bot.example.com/";
    delete process.env.DISCORD_REDIRECT_URI;

    expect(publicBaseUrl()).toBe("https://bot.example.com");
    expect(getDiscordOAuthConfig()).toEqual({
      clientId: "app_1",
      clientSecret: "secret",
      redirectUri: "https://bot.example.com/api/auth/discord/callback",
    });
  });

  it("accepts only game paths as return targets", () => {
    expect(sanitizeReturnTo("/game/limit/AB12CD")).toBe("/game/limit/AB12CD");
    for (const bad of ["https://evil.com/game/limit/AB12CD", "//evil.com", "/admin", "/game/limit/../admin", "/game/limit/AB12CD?x=1", 42, undefined]) {
      expect(sanitizeReturnTo(bad)).toBe("/");
    }
  });

  it("remembers the return target with the state once", () => {
    const state = createDiscordOAuthState("/game/limit/AB12CD", 1_000);

    expect(consumeDiscordOAuthState(state, 2_000)).toEqual({ returnTo: "/game/limit/AB12CD" });
    expect(consumeDiscordOAuthState(state, 2_000)).toBeNull();
  });

  it("sanitizes the return target stored with the state", () => {
    const state = createDiscordOAuthState("https://evil.com/game/limit/AB12CD", 1_000);

    expect(consumeDiscordOAuthState(state, 2_000)).toEqual({ returnTo: "/" });
  });

  it("prunes abandoned OAuth states", () => {
    pruneDiscordOAuthStates(Number.MAX_SAFE_INTEGER);
    const state = createDiscordOAuthState("/game/limit/AB12CD", 1_000);

    expect(pruneDiscordOAuthStates(1_000 + 11 * 60 * 1000)).toBe(1);
    expect(consumeDiscordOAuthState(state, 1_000)).toBeNull();
  });

  it("reads a cookie by exact name", () => {
    const header = "toro_user_sid=abc; sid=xyz";

    expect(readCookie(header, "sid")).toBe("xyz");
    expect(readCookie(header, "toro_user_sid")).toBe("abc");
    expect(readCookie(header, "missing")).toBeUndefined();
    expect(readCookie(undefined, "sid")).toBeUndefined();
  });
});
