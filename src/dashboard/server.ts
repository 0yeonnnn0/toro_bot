import path from "path";
import crypto from "crypto";
import express from "express";
import adminRoutes from "./routes/api";
import publicRoutes from "./routes/public";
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


  // 공개 API: GET /api/music-logs, /api/music-logs/stats 만 연다.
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
    const cookieHeader = req.headers.cookie || "";
    const sidMatch = cookieHeader.match(/sid=([^;]+)/);
    if (sidMatch && sessions.has(sidMatch[1])) return next();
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

  return app;
}
