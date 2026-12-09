import { spawn } from "child_process";
import type { Track } from "./player";
import { cleanYoutubeUrl, formatDuration, MAX_DURATION_SEC, trackThumbnailUrl } from "./utils";

export function ytdlpGetInfo(url: string): Promise<{ title: string; url: string; duration: number; thumbnail: string } | null> {
  return new Promise((resolve) => {
    const proc = spawn("yt-dlp", [
      "--print", "%(title)s\t%(id)s\t%(duration)s\t%(thumbnail)s",
      "--no-warnings", "--quiet", "--no-playlist",
      url,
    ]);
    let out = "";
    proc.stdout.on("data", (d) => out += d.toString());
    proc.on("error", () => resolve(null));
    proc.on("close", (code) => {
      if (code !== 0) return resolve(null);
      const [title, id, dur, thumb] = out.trim().split("\t");
      if (!title || !id) return resolve(null);
      resolve({
        title,
        url: `https://www.youtube.com/watch?v=${id}`,
        duration: parseInt(dur) || 0,
        thumbnail: trackThumbnailUrl(thumb, `https://www.youtube.com/watch?v=${id}`),
      });
    });
    setTimeout(() => { proc.kill(); resolve(null); }, 10000);
  });
}

type SearchHit = Omit<Track, "requestedBy">;

// ── 검색어 결과 캐시 ──
// 같은 검색어를 짧은 시간에 다시 찾을 때 yt-dlp 를 또 띄우지 않는다.
export const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
export const SEARCH_CACHE_MAX_ENTRIES = 100;
const SEARCH_TIMEOUT_MS = 30000;

interface SearchCacheEntry {
  hits: SearchHit[];
  expiresAt: number;
}

// Map 은 넣은 순서를 지키므로 맨 앞이 가장 오래된 항목이다
const searchCache = new Map<string, SearchCacheEntry>();

function searchCacheKey(query: string, limit: number): string {
  return `${limit}\u0000${query.trim().toLowerCase()}`;
}

function readSearchCache(key: string): SearchHit[] | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  return entry.hits;
}

function writeSearchCache(key: string, hits: SearchHit[]): void {
  searchCache.delete(key);
  searchCache.set(key, { hits: hits.map(h => ({ ...h })), expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
  while (searchCache.size > SEARCH_CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next().value;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
}

/** 테스트용: 검색 캐시 비우기 */
export function clearSearchCache(): void {
  searchCache.clear();
}

function runYtdlpSearch(query: string, limit: number): Promise<{ ok: boolean; hits: SearchHit[] }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { ok: boolean; hits: SearchHit[] }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fetchCount = Math.min(limit + 5, 20);
    const proc = spawn("yt-dlp", [
      `ytsearch${fetchCount}:${query}`,
      "--flat-playlist",
      "--print", "%(title)s\t%(id)s\t%(duration)s\t%(thumbnail)s",
      "--no-warnings", "--quiet",
    ]);
    const timer = setTimeout(() => { proc.kill(); finish({ ok: false, hits: [] }); }, SEARCH_TIMEOUT_MS);
    let out = "";
    proc.stdout.on("data", (d) => out += d.toString());
    proc.on("error", () => finish({ ok: false, hits: [] }));
    proc.on("close", (code) => {
      const hits: SearchHit[] = [];
      for (const line of out.trim().split("\n")) {
        if (hits.length >= limit) break;
        const [title, id, dur, thumb] = line.split("\t");
        if (!title || !id) continue;
        const sec = parseInt(dur) || 0;
        if (sec > MAX_DURATION_SEC) continue;
        hits.push({
          title,
          url: `https://www.youtube.com/watch?v=${id}`,
          duration: formatDuration(sec),
          thumbnail: trackThumbnailUrl(thumb, `https://www.youtube.com/watch?v=${id}`),
        });
      }
      finish({ ok: code === 0, hits });
    });
  });
}

/**
 * yt-dlp 검색어 검색 (10분 메모리 캐시)
 * - 키: 앞뒤 공백 제거·소문자 검색어 + 개수
 * - 성공하고 결과가 있을 때만 저장한다
 * - 반환값은 매번 새 객체라 바깥에서 바꿔도 캐시는 그대로다
 */
export async function ytdlpSearch(query: string, requestedBy: string, limit: number): Promise<Track[]> {
  const key = searchCacheKey(query, limit);
  let hits = readSearchCache(key);
  if (!hits) {
    const result = await runYtdlpSearch(query, limit);
    if (result.ok && result.hits.length > 0) writeSearchCache(key, result.hits);
    hits = result.hits;
  }
  return hits.map(h => ({ ...h, requestedBy }));
}

export async function searchTracks(query: string, requestedBy: string, limit: number = 5): Promise<Track[]> {
  try {
    const cleaned = cleanYoutubeUrl(query);
    const isUrl = /^https?:\/\/(www\.)?youtube\.com\/watch\?v=/.test(cleaned);

    if (isUrl) {
      // URL → yt-dlp로 영상 정보 추출
      const info = await ytdlpGetInfo(cleaned);
      if (!info || info.duration > MAX_DURATION_SEC) return [];
      return [{
        title: info.title,
        url: info.url,
        duration: formatDuration(info.duration),
        thumbnail: info.thumbnail,
        requestedBy,
      }];
    }

    // 텍스트 검색 → yt-dlp
    return await ytdlpSearch(query, requestedBy, limit);
  } catch (err) {
    console.error("유튜브 검색 실패:", (err as Error).message);
    return [];
  }
}
