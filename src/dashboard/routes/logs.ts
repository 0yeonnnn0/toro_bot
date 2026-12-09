import { Router, Request, Response } from "express";
import { readLogs, listLogDates } from "../../shared/log-store";

// 관리자 전용 로그 API (/api/admin 아래에 마운트됨)
const router = Router();

router.get("/logs", (req: Request, res: Response) => {
  const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
  let logs = readLogs(date);
  const channel = req.query.channel as string | undefined;
  if (channel) logs = logs.filter((l) => l.channel === channel);
  res.json(logs);
});

router.get("/log-dates", (_req: Request, res: Response) => {
  res.json(listLogDates());
});

export default router;
