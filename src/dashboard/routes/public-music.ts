import { Router, Request, Response } from "express";
import { client } from "../../bot/client";
import { getActiveMusicQueues, getQueue, searchTracks, addTrackToQueue, type Track } from "../../bot/music";
import { state } from "../../shared/state";

// 공개 음악 대기열 — 로그인 없이 보기·곡 추가만 연다. 순서 변경·삭제·자동 재생은 관리자 API 에만 있다.
// 관리자가 공개 추가를 끄면(publicMusicAdd=false) 대기열 보기와 추가 모두 403 이다 (설정 조회만 열림).

export const MAX_QUERY_LENGTH = 200;
export const RATE_LIMIT_MAX = 5;
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;
// 메모리 속도 제한 기록이 이 수를 넘으면 만료된 항목을 정리한다
const RATE_LIMIT_PRUNE_SIZE = 1000;
// 공개 추가 곡의 요청자 표시 (익명)
export const PUBLIC_REQUESTER = "Web";

/** 공개 응답에 싣는 곡 정보 — 요청자(requestedBy) 같은 사용자 정보는 넣지 않는다. */
export interface PublicTrack {
  title: string;
  url: string;
  duration: string;
  thumbnail: string;
}

export interface PublicMusicDeps {
  isEnabled: () => boolean;
  getActiveMusicQueues: typeof getActiveMusicQueues;
  getQueue: typeof getQueue;
  searchTracks: typeof searchTracks;
  addTrackToQueue: typeof addTrackToQueue;
  guildName: (guildId: string) => string;
  now: () => number;
}

const defaultDeps: PublicMusicDeps = {
  isEnabled: () => state.config.publicMusicAdd,
  getActiveMusicQueues,
  getQueue,
  searchTracks,
  addTrackToQueue,
  guildName: (guildId) => client.guilds.cache.get(guildId)?.name || guildId,
  now: () => Date.now(),
};

/** 허용한 필드만 골라 담는다 (트랙 객체에 새 필드가 생겨도 새어 나가지 않게). */
function toPublicTrack(track: Track): PublicTrack {
  return { title: track.title, url: track.url, duration: track.duration, thumbnail: track.thumbnail };
}

/**
 * 속도 제한용 클라이언트 IP.
 * Cloudflare 뒤에서는 CF-Connecting-IP 가 실제 방문자 IP 다. 다만 이 헤더는 누구나 보낼 수 있어서,
 * Cloudflare 를 거치지 않고 원 서버에 직접 닿을 수 있으면 헤더를 바꿔 가며 제한을 피할 수 있다.
 * 원 서버 포트는 Cloudflare(터널)로만 열어 둔다는 전제다.
 */
export function clientIp(req: Request): string {
  const cf = req.headers["cf-connecting-ip"];
  const value = Array.isArray(cf) ? cf[0] : cf;
  if (value && value.trim()) return value.trim();
  return req.ip || req.socket.remoteAddress || "unknown";
}

function getParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] : (value || "");
}

export function createPublicMusicRouter(overrides: Partial<PublicMusicDeps> = {}): Router {
  const deps: PublicMusicDeps = { ...defaultDeps, ...overrides };
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const router = Router();

  function isRateLimited(ip: string): boolean {
    const now = deps.now();
    if (attempts.size > RATE_LIMIT_PRUNE_SIZE) {
      for (const [key, entry] of attempts) {
        if (now > entry.resetAt) attempts.delete(key);
      }
    }
    const entry = attempts.get(ip);
    if (!entry || now > entry.resetAt) {
      attempts.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return false;
    }
    entry.count++;
    return entry.count > RATE_LIMIT_MAX;
  }

  function rejectIfDisabled(res: Response): boolean {
    if (deps.isEnabled()) return false;
    res.status(403).json({ error: "공개 곡 추가가 꺼져 있습니다" });
    return true;
  }

  router.get("/music-queues/settings", (_req: Request, res: Response) => {
    res.json({ publicAdd: deps.isEnabled() });
  });

  router.get("/music-queues", (_req: Request, res: Response) => {
    if (rejectIfDisabled(res)) return;
    res.json(deps.getActiveMusicQueues().map(queue => ({
      guildId: queue.guildId,
      guildName: deps.guildName(queue.guildId),
      current: queue.current ? toPublicTrack(queue.current) : null,
      trackCount: queue.trackCount,
    })));
  });

  router.get("/music-queues/:guildId", (req: Request, res: Response) => {
    if (rejectIfDisabled(res)) return;
    const guildId = getParam(req.params.guildId);
    const tracks = deps.getQueue(guildId);
    if (tracks.length === 0) return res.status(404).json({ error: "활성 음악 큐가 없습니다" });

    const publicTracks = tracks.map(toPublicTrack);
    res.json({
      guildId,
      guildName: deps.guildName(guildId),
      nowPlaying: publicTracks[0] || null,
      tracks: publicTracks,
    });
  });

  router.post("/music-queues/:guildId/tracks", async (req: Request, res: Response) => {
    if (rejectIfDisabled(res)) return;
    // 검색(yt-dlp)이 무거우므로 실패한 요청도 횟수에 넣는다
    if (isRateLimited(clientIp(req))) {
      return res.status(429).json({ error: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요" });
    }

    const guildId = getParam(req.params.guildId);
    const query = String(req.body?.query || "").trim();
    if (!query) return res.status(400).json({ error: "query가 필요합니다" });
    if (query.length > MAX_QUERY_LENGTH) {
      return res.status(400).json({ error: `검색어는 ${MAX_QUERY_LENGTH}자 이하로 입력해 주세요` });
    }
    if (deps.getQueue(guildId).length === 0) return res.status(404).json({ error: "활성 음악 큐가 없습니다" });

    const tracks = await deps.searchTracks(query, PUBLIC_REQUESTER, 1);
    if (tracks.length === 0) return res.status(404).json({ error: "노래를 찾을 수 없습니다" });

    // 검색하는 동안 관리자가 끄거나 큐가 끝났을 수 있다
    if (rejectIfDisabled(res)) return;
    const position = deps.addTrackToQueue(guildId, tracks[0]);
    if (position === null) return res.status(404).json({ error: "활성 음악 큐가 없습니다" });
    res.json({
      ok: true,
      track: toPublicTrack(tracks[0]),
      position,
      tracks: deps.getQueue(guildId).map(toPublicTrack),
    });
  });

  return router;
}
