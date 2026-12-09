import express from "express";
import type { Server } from "http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../../bot/music";
import { createServer } from "../server";
import { state } from "../../shared/state";
import { createPublicMusicRouter, MAX_QUERY_LENGTH, PUBLIC_REQUESTER, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS, type PublicMusicDeps } from "./public-music";

const servers: Server[] = [];
const GUILD = "guild_1";

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()))));
});

function track(title: string, requestedBy: string): Track {
  return { title, url: `https://www.youtube.com/watch?v=${title}`, duration: "3:00", thumbnail: "", requestedBy };
}

/** 메모리 대기열 하나를 가진 가짜 음악 모듈. */
function fakeDeps(overrides: Partial<PublicMusicDeps> = {}) {
  const queues = new Map<string, Track[]>([[GUILD, [track("now", "디스코드닉네임"), track("next", "다른사용자")]]]);
  let enabled = true;
  let now = 1_000_000;
  const searchTracks = vi.fn(async (query: string, requestedBy: string) => [track(`found-${query}`, requestedBy)]);
  const deps: Partial<PublicMusicDeps> = {
    isEnabled: () => enabled,
    getActiveMusicQueues: () => [...queues.entries()].map(([guildId, tracks]) => ({
      guildId,
      current: tracks[0] || null,
      trackCount: tracks.length,
      autoplay: false,
      autoplayGenre: null,
    })),
    getQueue: (guildId) => queues.get(guildId) || [],
    searchTracks,
    addTrackToQueue: (guildId, item) => {
      const tracks = queues.get(guildId);
      if (!tracks) return null;
      tracks.push(item);
      return tracks.length - 1;
    },
    guildName: () => "테스트 서버",
    now: () => now,
    ...overrides,
  };
  return {
    deps,
    queues,
    searchTracks,
    setEnabled: (value: boolean) => { enabled = value; },
    advance: (ms: number) => { now += ms; },
  };
}

async function startApp(router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use("/api", router);
  const server: Server = await new Promise(resolve => {
    const instance = app.listen(0, () => resolve(instance));
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return `http://127.0.0.1:${address.port}`;
}

function addTrack(base: string, query: string, ip = "203.0.113.1") {
  return fetch(`${base}/api/music-queues/${GUILD}/tracks`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ query }),
  });
}

/** 응답 JSON 어디에도 요청자 정보가 없는지 본다. */
function expectNoRequester(body: unknown) {
  const text = JSON.stringify(body);
  expect(text).not.toContain("requestedBy");
  expect(text).not.toContain("디스코드닉네임");
  expect(text).not.toContain("다른사용자");
  expect(text).not.toContain(`"${PUBLIC_REQUESTER}"`);
}

describe("public music queue API", () => {
  it("reports whether public adding is enabled", async () => {
    const fake = fakeDeps();
    const base = await startApp(createPublicMusicRouter(fake.deps));

    await expect((await fetch(`${base}/api/music-queues/settings`)).json()).resolves.toEqual({ publicAdd: true });
    fake.setEnabled(false);
    await expect((await fetch(`${base}/api/music-queues/settings`)).json()).resolves.toEqual({ publicAdd: false });
  });

  it("adds a track anonymously when enabled", async () => {
    const fake = fakeDeps();
    const base = await startApp(createPublicMusicRouter(fake.deps));

    const response = await addTrack(base, "  노래 제목  ");

    expect(response.status).toBe(200);
    const body = await response.json() as { ok: boolean; position: number; track: { title: string }; tracks: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.position).toBe(2);
    expect(body.track.title).toBe("found-노래 제목");
    expect(body.tracks).toHaveLength(3);
    expect(fake.searchTracks).toHaveBeenCalledWith("노래 제목", PUBLIC_REQUESTER, 1);
    // 대기열에는 익명 요청자로 들어간다
    expect(fake.queues.get(GUILD)?.[2].requestedBy).toBe(PUBLIC_REQUESTER);
    expectNoRequester(body);
  });

  it("returns 403 for viewing and adding when disabled", async () => {
    const fake = fakeDeps();
    fake.setEnabled(false);
    const base = await startApp(createPublicMusicRouter(fake.deps));

    const [list, detail, add] = await Promise.all([
      fetch(`${base}/api/music-queues`),
      fetch(`${base}/api/music-queues/${GUILD}`),
      addTrack(base, "노래"),
    ]);

    expect([list.status, detail.status, add.status]).toEqual([403, 403, 403]);
    expect(fake.searchTracks).not.toHaveBeenCalled();
    expect(fake.queues.get(GUILD)).toHaveLength(2);
  });

  it("rate limits adds per IP and resets after the window", async () => {
    const fake = fakeDeps();
    const base = await startApp(createPublicMusicRouter(fake.deps));

    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      expect((await addTrack(base, `곡${i}`)).status).toBe(200);
    }
    const limited = await addTrack(base, "한 곡 더");
    expect(limited.status).toBe(429);
    await expect(limited.json()).resolves.toEqual({ error: expect.any(String) });

    // 다른 IP 는 따로 센다
    expect((await addTrack(base, "다른 사람", "203.0.113.2")).status).toBe(200);

    fake.advance(RATE_LIMIT_WINDOW_MS + 1);
    expect((await addTrack(base, "1분 뒤")).status).toBe(200);
    expect(fake.searchTracks).toHaveBeenCalledTimes(RATE_LIMIT_MAX + 2);
  });

  it("rejects empty and too long queries", async () => {
    const fake = fakeDeps();
    const base = await startApp(createPublicMusicRouter(fake.deps));

    const [empty, tooLong, maxLength] = await Promise.all([
      addTrack(base, "   ", "203.0.113.10"),
      addTrack(base, "a".repeat(MAX_QUERY_LENGTH + 1), "203.0.113.11"),
      addTrack(base, "a".repeat(MAX_QUERY_LENGTH), "203.0.113.12"),
    ]);

    expect(empty.status).toBe(400);
    expect(tooLong.status).toBe(400);
    expect(maxLength.status).toBe(200);
    expect(fake.searchTracks).toHaveBeenCalledTimes(1);
  });

  it("returns 404 when the guild has no active queue", async () => {
    const fake = fakeDeps();
    const base = await startApp(createPublicMusicRouter(fake.deps));

    const [detail, add] = await Promise.all([
      fetch(`${base}/api/music-queues/no_queue`),
      fetch(`${base}/api/music-queues/no_queue/tracks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "노래" }),
      }),
    ]);

    expect(detail.status).toBe(404);
    expect(add.status).toBe(404);
    expect(fake.searchTracks).not.toHaveBeenCalled();
  });

  it("does not expose requester names in queue responses", async () => {
    const fake = fakeDeps();
    const base = await startApp(createPublicMusicRouter(fake.deps));

    const list = await fetch(`${base}/api/music-queues`);
    const detail = await fetch(`${base}/api/music-queues/${GUILD}`);

    expect(list.status).toBe(200);
    expect(detail.status).toBe(200);
    const listBody = await list.json() as Record<string, unknown>[];
    const detailBody = await detail.json() as { nowPlaying: Record<string, unknown>; tracks: Record<string, unknown>[] };
    expect(listBody).toEqual([{
      guildId: GUILD,
      guildName: "테스트 서버",
      current: { title: "now", url: "https://www.youtube.com/watch?v=now", duration: "3:00", thumbnail: "" },
      trackCount: 2,
    }]);
    expect(Object.keys(detailBody.tracks[0]).sort()).toEqual(["duration", "thumbnail", "title", "url"]);
    expectNoRequester(listBody);
    expectNoRequester(detailBody);
  });
});

describe("public music queue API on the real server", () => {
  it("does not expose move, delete, or autoplay publicly", async () => {
    state.config.dashboardSecret = "test-secret-123";
    const app = createServer();
    const server: Server = await new Promise(resolve => {
      const instance = app.listen(0, () => resolve(instance));
    });
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const base = `http://127.0.0.1:${address.port}`;
    const json = { "content-type": "application/json" };

    const responses = await Promise.all([
      fetch(`${base}/api/music-queues/${GUILD}/tracks/move`, { method: "PATCH", headers: json, body: JSON.stringify({ from: 1, to: 2 }) }),
      fetch(`${base}/api/music-queues/${GUILD}/tracks/1`, { method: "DELETE" }),
      fetch(`${base}/api/music-queues/${GUILD}/autoplay`, { method: "PUT", headers: json, body: JSON.stringify({ genre: "off" }) }),
      fetch(`${base}/api/music/queues/${GUILD}/tracks/move`, { method: "PATCH", headers: json, body: JSON.stringify({ from: 1, to: 2 }) }),
      fetch(`${base}/api/music/queues/${GUILD}/tracks/1`, { method: "DELETE" }),
      fetch(`${base}/api/music/queues/${GUILD}/autoplay`, { method: "PUT", headers: json, body: JSON.stringify({ genre: "off" }) }),
      fetch(`${base}/api/music/queues/${GUILD}/tracks`, { method: "POST", headers: json, body: JSON.stringify({ query: "노래" }) }),
    ]);

    expect(responses.map(response => response.status)).toEqual(responses.map(() => 404));
    await expect(responses[0].json()).resolves.toEqual({ error: "not found" });
  });

  it("serves the settings endpoint without login and follows the admin switch", async () => {
    state.config.dashboardSecret = "test-secret-123";
    const app = createServer();
    const server: Server = await new Promise(resolve => {
      const instance = app.listen(0, () => resolve(instance));
    });
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const base = `http://127.0.0.1:${address.port}`;
    const admin = { "content-type": "application/json", authorization: "test-secret-123" };
    const original = state.config.publicMusicAdd;

    try {
      const off = await fetch(`${base}/api/admin/config`, { method: "PUT", headers: admin, body: JSON.stringify({ publicMusicAdd: false }) });
      expect(off.status).toBe(200);
      await expect(off.json()).resolves.toMatchObject({ publicMusicAdd: false });
      await expect((await fetch(`${base}/api/music-queues/settings`)).json()).resolves.toEqual({ publicAdd: false });
      expect((await fetch(`${base}/api/music-queues`)).status).toBe(403);

      const invalid = await fetch(`${base}/api/admin/config`, { method: "PUT", headers: admin, body: JSON.stringify({ publicMusicAdd: "yes" }) });
      expect(invalid.status).toBe(400);

      const on = await fetch(`${base}/api/admin/config`, { method: "PUT", headers: admin, body: JSON.stringify({ publicMusicAdd: true }) });
      await expect(on.json()).resolves.toMatchObject({ publicMusicAdd: true });
      const list = await fetch(`${base}/api/music-queues`);
      expect(list.status).toBe(200);
      await expect(list.json()).resolves.toEqual([]);

      // 공개 추가 스위치는 관리자만 바꾼다
      const anonymous = await fetch(`${base}/api/admin/config`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ publicMusicAdd: false }) });
      expect(anonymous.status).toBe(401);
    } finally {
      state.config.publicMusicAdd = original;
    }
  });
});
