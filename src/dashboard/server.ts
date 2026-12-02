import path from "path";
import crypto from "crypto";
import express from "express";
import adminRoutes from "./routes/api";
import publicRoutes from "./routes/public";
import { readCookie } from "./discord-oauth";
import { jsonErrorHandler } from "./error-handler";
import { state } from "../shared/state";

const FRONTEND_DIR = path.join(__dirname, "../../frontend/dist");

function getSecret(): string {
  return state.config.dashboardSecret || process.env.DASHBOARD_SECRET || "";
}

// ── Rate Limiter for login ──
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count++;
  return entry.count > MAX_ATTEMPTS;
}

export function createServer(): express.Application {
  const app = express();
  app.use(express.json());

  const sessions = new Set<string>();

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });


  // 공개 API: 열리는 경로 목록은 routes/public.ts 에 적혀 있다.
  app.use("/api", publicRoutes);

  // 관리자 API: /api/admin 아래는 /login 을 빼고 전부 관리자 로그인이 필요하다.
  const admin = express.Router();

  admin.post("/login", (req, res) => {
    const secret = getSecret();
    if (!secret || secret === "changeme") {
      return res.status(503).json({ error: "dashboard secret is not configured" });
    }

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (isRateLimited(ip)) {
      return res.status(429).json({ error: "too many attempts, try again later" });
    }

    if (req.body.password === secret) {
      const sessionId = crypto.randomUUID();
      sessions.add(sessionId);
      res.cookie("sid", sessionId, { httpOnly: true, sameSite: "strict", maxAge: 86400000 });
      return res.json({ ok: true });
    }
    res.status(401).json({ error: "wrong password" });
  });

  admin.use((req, res, next) => {
    const secret = getSecret();
    if (!secret || secret === "changeme") {
      return res.status(503).json({ error: "dashboard secret is not configured" });
    }
    // 쿠키 이름을 정확히 비교한다 (정규식은 게임 로그인 쿠키 toro_user_sid 에도 걸렸다)
    const sid = readCookie(req.headers.cookie, "sid");
    if (sid && sessions.has(sid)) return next();
    if (req.headers.authorization === secret) return next();
    res.status(401).json({ error: "unauthorized" });
  });

  admin.use(adminRoutes);
  app.use("/api/admin", admin);

  // 그 밖의 /api 경로는 모두 404
  app.use("/api", (_req, res) => res.status(404).json({ error: "not found" }));
  app.use(express.static(FRONTEND_DIR));

  app.get("*", (_req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "index.html"));
  });

  // 마지막: 본문 해석 실패 등도 JSON 으로 답한다
  app.use(jsonErrorHandler);

  return app;
}
