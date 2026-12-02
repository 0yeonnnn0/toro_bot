import { describe, it, expect, beforeEach } from "vitest";
import type { Server } from "http";
import { state } from "../shared/state";

// Test that the server module exports createServer
import { createServer } from "./server";

describe("createServer", () => {
  beforeEach(() => {
    state.config.dashboardSecret = "test-secret-123";
  });

  it("returns an express app", () => {
    const app = createServer();
    expect(app).toBeDefined();
    expect(typeof app.listen).toBe("function");
  });

  it("has /api routes registered", () => {
    const app = createServer();
    // Express stores routes in _router.stack
    const routes = (app as any)._router?.stack || [];
    expect(routes.length).toBeGreaterThan(0);
  });

  it("does not expose web chat, team login, calendar, or memory APIs", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;
      const headers = { authorization: "test-secret-123" };

      const paths = [
        "/api/chat/characters",
        "/api/account/guilds",
        "/api/teams/overview",
        "/api/calendar/oauth/callback",
        "/api/rag-stats",
        "/api/stored/conversations",
        "/api/presets",
        "/api/chat-logs",
        "/api/chat-logs/stats",
        "/api/user-stats",
        "/api/keywords",
      ];
      const responses = await Promise.all(paths.map(path => fetch(base + path, { headers })));

      expect(responses.map(response => response.status)).toEqual(paths.map(() => 404));
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("exposes unauthenticated healthcheck endpoint", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const health = await fetch(`${base}/healthz`);

      expect(health.status).toBe(200);
      await expect(health.json()).resolves.toEqual({ ok: true });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("fails closed for admin APIs when no dashboard secret is configured", async () => {
    state.config.dashboardSecret = "";
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const [queues, musicLogs] = await Promise.all([
        fetch(`${base}/api/admin/music/queues`),
        fetch(`${base}/api/music-logs`),
      ]);

      expect(queues.status).toBe(503);
      expect(musicLogs.status).toBe(200);
      const logs = await musicLogs.json() as Record<string, unknown>[];
      expect(logs.every(log => !("requestedBy" in log))).toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("requires admin auth for /api/admin routes", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const paths = [
        "/api/admin/status",
        "/api/admin/config",
        "/api/admin/keys",
        "/api/admin/events",
        "/api/admin/errors",
        "/api/admin/logs",
        "/api/admin/log-dates",
        "/api/admin/music/queues",
      ];
      const responses = await Promise.all(paths.map(path => fetch(base + path)));

      expect(responses.map(response => response.status)).toEqual(paths.map(() => 401));
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("allows /api/admin routes with the Authorization header", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const headers = { authorization: "test-secret-123" };

      const [events, errors, logDates, wrongSecret] = await Promise.all([
        fetch(`${base}/api/admin/events`, { headers }),
        fetch(`${base}/api/admin/errors`, { headers }),
        fetch(`${base}/api/admin/log-dates`, { headers }),
        fetch(`${base}/api/admin/events`, { headers: { authorization: "wrong" } }),
      ]);

      expect(events.status).toBe(200);
      expect(errors.status).toBe(200);
      expect(logDates.status).toBe(200);
      expect(wrongSecret.status).toBe(401);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("fails closed for every /api/admin route when no dashboard secret is configured", async () => {
    state.config.dashboardSecret = "";
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const headers = { authorization: "" };

      const [events, logs, login] = await Promise.all([
        fetch(`${base}/api/admin/events`),
        fetch(`${base}/api/admin/logs`, { headers }),
        fetch(`${base}/api/admin/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password: "" }),
        }),
      ]);

      expect(events.status).toBe(503);
      expect(logs.status).toBe(503);
      expect(login.status).toBe(503);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("logs in at /api/admin/login without a session and the cookie opens admin routes", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const login = (password: string) => fetch(`${base}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });

      const wrong = await login("nope");
      expect(wrong.status).toBe(401);
      expect(wrong.headers.get("set-cookie")).toBeNull();

      const right = await login("test-secret-123");
      expect(right.status).toBe(200);
      const cookie = right.headers.get("set-cookie") || "";
      expect(cookie).toMatch(/^sid=[^;]+/);

      const events = await fetch(`${base}/api/admin/events`, {
        headers: { cookie: cookie.split(";")[0] },
      });
      expect(events.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("exposes Discord session lookup publicly but requires a login", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const session = await fetch(`${base}/api/auth/session`);

      expect(session.status).toBe(401);
      await expect(session.json()).resolves.toEqual({ error: "login_required" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("keeps admin auth working when a game session cookie is also present", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const login = await fetch(`${base}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "test-secret-123" }),
      });
      expect(login.status).toBe(200);
      const sid = (login.headers.get("set-cookie") || "").split(";")[0];
      expect(sid).toMatch(/^sid=/);

      const status = await fetch(`${base}/api/admin/status`, {
        headers: { cookie: `toro_user_sid=abc; ${sid}` },
      });
      expect(status.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("removes the old pre-/api/admin admin paths", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const headers = { authorization: "test-secret-123" };

      const paths = [
        "/api/status",
        "/api/config",
        "/api/keys",
        "/api/events",
        "/api/errors",
        "/api/logs",
        "/api/log-dates",
        "/api/music/queues",
        "/api/unknown",
      ];
      const [oldLogin, ...responses] = await Promise.all([
        fetch(`${base}/api/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password: "test-secret-123" }),
        }),
        ...paths.map(path => fetch(base + path, { headers })),
      ]);

      expect(oldLogin.status).toBe(404);
      await expect(oldLogin.json()).resolves.toEqual({ error: "not found" });
      expect(responses.map(response => response.status)).toEqual(paths.map(() => 404));
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("keeps music logs public but not the admin-only logs", async () => {
    const app = createServer();
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No test server address");
      const base = `http://127.0.0.1:${addr.port}`;

      const [musicLogs, musicStats, oldLogs, adminLogs, adminLogDates] = await Promise.all([
        fetch(`${base}/api/music-logs`),
        fetch(`${base}/api/music-logs/stats`),
        fetch(`${base}/api/logs`),
        fetch(`${base}/api/admin/logs`),
        fetch(`${base}/api/admin/log-dates`),
      ]);

      expect(musicLogs.status).toBe(200);
      expect(musicStats.status).toBe(200);
      expect(oldLogs.status).toBe(404);
      expect(adminLogs.status).toBe(401);
      expect(adminLogDates.status).toBe(401);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });
});
