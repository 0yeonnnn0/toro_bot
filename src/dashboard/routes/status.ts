import { Router, Request, Response } from "express";
import { client } from "../../bot/client";
import { state, saveState } from "../../shared/state";
import { getQueueStats } from "../../bot/queue";

import { maskKey } from "../../shared/keys";

const router = Router();

function safeConfig() {
  const { googleApiKey, openaiApiKey, anthropicApiKey, dashboardSecret, ...safe } = state.config;
  return safe;
}

router.get("/status", (_req: Request, res: Response) => {
  res.json({
    online: client.isReady(),
    uptime: Date.now() - state.stats.startedAt,
    guilds: client.guilds?.cache.size || 0,
    stats: state.stats,
    queue: getQueueStats(),
    config: safeConfig(),
  });
});

router.get("/config", (_req: Request, res: Response) => res.json(safeConfig()));

router.put("/config", (req: Request, res: Response) => {
  const { aiProvider, model } = req.body;
  if (aiProvider !== undefined) {
    if (!["codex", "google", "openai", "anthropic"].includes(aiProvider)) {
      return res.status(400).json({ error: "잘못된 aiProvider" });
    }
    state.config.aiProvider = aiProvider;
  }
  if (model !== undefined) state.config.model = model;

  if (req.body.imageRecognition !== undefined) {
    state.config.imageRecognition = !!req.body.imageRecognition;
  }

  if (req.body.publicMusicAdd !== undefined) {
    if (typeof req.body.publicMusicAdd !== "boolean") {
      return res.status(400).json({ error: "publicMusicAdd는 true/false여야 합니다" });
    }
    state.config.publicMusicAdd = req.body.publicMusicAdd;
  }

  res.json(safeConfig());
});

router.get("/keys", (_req: Request, res: Response) => {
  res.json({
    googleApiKey: maskKey(state.config.googleApiKey || process.env.GOOGLE_API_KEY),
    openaiApiKey: maskKey(state.config.openaiApiKey || process.env.OPENAI_API_KEY),
    anthropicApiKey: maskKey(state.config.anthropicApiKey || process.env.ANTHROPIC_API_KEY),
    dashboardSecret: maskKey(state.config.dashboardSecret || process.env.DASHBOARD_SECRET),
  });
});

router.put("/keys", (req: Request, res: Response) => {
  const { googleApiKey, openaiApiKey, anthropicApiKey, dashboardSecret } = req.body;
  if (googleApiKey !== undefined && googleApiKey !== "") state.config.googleApiKey = googleApiKey;
  if (openaiApiKey !== undefined && openaiApiKey !== "") state.config.openaiApiKey = openaiApiKey;
  if (anthropicApiKey !== undefined && anthropicApiKey !== "") state.config.anthropicApiKey = anthropicApiKey;
  if (dashboardSecret !== undefined && dashboardSecret !== "") state.config.dashboardSecret = dashboardSecret;
  saveState();
  res.json({ ok: true });
});

router.get("/events", (_req: Request, res: Response) => res.json(state.events.slice().reverse()));
router.get("/errors", (_req: Request, res: Response) => res.json(state.errors.slice().reverse()));

export default router;
