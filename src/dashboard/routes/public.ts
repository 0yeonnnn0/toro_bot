import { Router, Request, Response } from "express";
import { getMusicLogs, getMusicStats } from "../music-logs";

// 공개 API — 로그인 없이 열리는 /api 경로는 여기 적힌 것뿐이다.
// 새 공개 경로는 이 라우터에 명시적으로 추가한다.
const router = Router();

router.get("/music-logs", (req: Request, res: Response) => {
  const limit = parseInt(req.query.limit as string || "100");
  res.json(getMusicLogs(limit));
});

router.get("/music-logs/stats", (_req: Request, res: Response) => {
  res.json(getMusicStats());
});

export default router;
