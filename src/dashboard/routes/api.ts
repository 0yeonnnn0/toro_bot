import { Router } from "express";
import statusRoutes from "./status";
import logRoutes from "./logs";
import musicControlRoutes from "./music-control";

// 관리자 API — server.ts 에서 /api/admin 아래, 관리자 인증 뒤에 마운트된다.
const router = Router();

router.use(statusRoutes);
router.use(logRoutes);
router.use(musicControlRoutes);

export default router;
