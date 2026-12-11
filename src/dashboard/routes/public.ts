import { Router, Request, Response } from "express";
import { getMusicLogs, getMusicStats } from "../music-logs";
import type { MemberProfile } from "../../games/membership";
import { limitRooms, lookupMember } from "../../games/registry";
import { prismaWebSessionStore } from "../web-session-store";
import { createDevGameRouter, devGameEnabled, devMemberLookup } from "./dev-game";
import { createGameRouter } from "./game";
import { createPublicMusicRouter } from "./public-music";
import { createWebAuthRouter } from "./web-auth";

// 공개 API — 관리자 로그인 없이 열리는 /api 경로는 여기 적힌 것뿐이다.
// 새 공개 경로는 이 라우터에 명시적으로 추가한다.
//   GET  /music-logs, /music-logs/stats       음악 기록 (요청자 정보 없음)
//   GET  /music-queues/settings                공개 곡 추가가 켜져 있는지 ({ publicAdd })
//   GET  /music-queues, /music-queues/:guildId 활성 대기열 보기 (요청자 정보 없음, 공개 추가가 꺼지면 403)
//   POST /music-queues/:guildId/tracks         곡 추가 (공개 추가가 꺼지면 403, IP 별 1분 5회)
//                                              순서 변경·삭제·자동 재생은 공개하지 않는다 (/api/admin/music 만)
//   GET  /auth/discord, /auth/discord/callback 디스코드 로그인 (identify 만)
//   GET  /auth/session                         로그인한 사용자 (없으면 401)
//   POST /auth/logout                          로그아웃 (같은 출처만)
//   GET  /game/limit/:code, /game/limit/:code/events  Hit, Stay 상태·실시간 갱신 (로그인 + 서버 멤버)
//   POST /game/limit/:code/{sit,leave,start,end,reveal,call,raise,fold,hit,stay}
//                                              Hit, Stay 행동 (로그인 + 서버 멤버 + 같은 출처)
//   개발 환경 전용 (NODE_ENV=development + GAME_DEV_AUTH=1 일 때만 등록):
//   POST /auth/dev-login                       이름만으로 가짜 로그인 (같은 출처만)
//   POST /game/limit/dev-create                임시 방 만들기 (로그인 + 같은 출처)
const router = Router();

router.get("/music-logs", (req: Request, res: Response) => {
  const limit = parseInt(req.query.limit as string || "100");
  res.json(getMusicLogs(limit));
});

router.get("/music-logs/stats", (_req: Request, res: Response) => {
  res.json(getMusicStats());
});

router.use(createPublicMusicRouter());

router.use(createWebAuthRouter());

if (devGameEnabled()) {
  // 개발용: 디스코드 대신 dev-login 으로 등록한 가짜 사용자만 dev-guild 멤버로 본다
  console.warn("[게임] 개발용 가짜 로그인이 켜져 있다 (GAME_DEV_AUTH=1). 운영에서는 쓰지 않는다.");
  const profiles = new Map<string, MemberProfile>();
  router.use(createDevGameRouter({ rooms: limitRooms, sessions: prismaWebSessionStore, profiles }));
  router.use(createGameRouter({ rooms: limitRooms, lookupMember: devMemberLookup(profiles), sessions: prismaWebSessionStore }));
} else {
  router.use(createGameRouter({ rooms: limitRooms, lookupMember, sessions: prismaWebSessionStore }));
}

export default router;
