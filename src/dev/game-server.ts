// 로컬 게임 확인용 진입점: 봇·관리자 API 없이 공개 API와 화면만 띄운다 (실제 디스코드 토큰을 쓰지 않는다).
// createServer() 를 쓰지 않는 이유: 관리자 라우트가 shared/state 를 불러와 data/state.json 을
// 주기적으로 다시 쓰는데, dotenv 없이 띄우면 환경 변수 기반 값이 빈 문자열로 덮인다.
// 예: NODE_ENV=development GAME_DEV_AUTH=1 DATABASE_URL="file:./dev-game.db" npx tsx src/dev/game-server.ts
// (Prisma 는 상대 경로를 prisma/ 기준으로 풀어 prisma/dev-game.db 가 되고, prisma/*.db 는 git 에서 무시된다)
import path from "path";
import express from "express";
import { jsonErrorHandler } from "../dashboard/error-handler";
import publicRoutes from "../dashboard/routes/public";

/** DASHBOARD_PORT 가 없을 때 쓰는 포트 */
const DEFAULT_PORT = 3000;
/** server.ts 와 같은 화면 빌드 위치 (src/<폴더>/ 기준 두 단계 위) */
const FRONTEND_DIR = path.join(__dirname, "../../frontend/dist");

function createGameDevServer(): express.Application {
  const app = express();
  app.use(express.json());
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api", publicRoutes);
  app.use("/api", (_req, res) => res.status(404).json({ error: "not found" }));
  app.use(express.static(FRONTEND_DIR));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "index.html"));
  });
  app.use(jsonErrorHandler);
  return app;
}

const port = Number.parseInt(process.env.DASHBOARD_PORT || String(DEFAULT_PORT), 10);
createGameDevServer().listen(port, () => {
  console.log(`게임 개발 서버 실행 중: http://localhost:${port}`);
});
