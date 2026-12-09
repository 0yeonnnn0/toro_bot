import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("child_process", () => ({ spawn: spawnMock }));

import { clearSearchCache, SEARCH_CACHE_MAX_ENTRIES, SEARCH_CACHE_TTL_MS, ytdlpSearch } from "./search";

interface FakeRun {
  stdout?: string;
  code?: number;
}

/** yt-dlp 대신 정해진 출력과 종료 코드를 내는 가짜 프로세스 */
function fakeProcess({ stdout = "", code = 0 }: FakeRun) {
  const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; kill: () => void };
  proc.stdout = new EventEmitter();
  proc.kill = vi.fn();
  queueMicrotask(() => {
    if (stdout) proc.stdout.emit("data", Buffer.from(stdout));
    proc.emit("close", code);
  });
  return proc;
}

function line(title: string, id: string, sec = 200): string {
  return `${title}\t${id}\t${sec}\thttps://i.ytimg.com/vi/${id}/hq.jpg\n`;
}

function respondWith(run: FakeRun) {
  spawnMock.mockImplementation(() => fakeProcess(run));
}

describe("ytdlpSearch cache", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    spawnMock.mockReset();
    clearSearchCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs yt-dlp once for the same query (trim + lowercase) and count", async () => {
    respondWith({ stdout: line("Song A", "aaaaaaaaaaa") + line("Song B", "bbbbbbbbbbb") });

    const first = await ytdlpSearch("Hello World", "alice", 2);
    const second = await ytdlpSearch("  hello world ", "bob", 2);

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(first.map(t => t.title)).toEqual(["Song A", "Song B"]);
    expect(second.map(t => t.title)).toEqual(["Song A", "Song B"]);
    // 요청자는 캐시가 아니라 이번 요청 기준
    expect(first[0].requestedBy).toBe("alice");
    expect(second[0].requestedBy).toBe("bob");
  });

  it("treats a different count as a different key", async () => {
    respondWith({ stdout: line("Song A", "aaaaaaaaaaa") });

    await ytdlpSearch("hello", "alice", 1);
    await ytdlpSearch("hello", "alice", 5);

    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it("returns copies so callers cannot change the cache", async () => {
    respondWith({ stdout: line("Song A", "aaaaaaaaaaa") });

    const first = await ytdlpSearch("hello", "alice", 1);
    first[0].title = "changed";
    first.push({ ...first[0], title: "extra" });

    const second = await ytdlpSearch("hello", "alice", 1);
    expect(second.map(t => t.title)).toEqual(["Song A"]);
  });

  it("calls yt-dlp again after the TTL", async () => {
    respondWith({ stdout: line("Song A", "aaaaaaaaaaa") });

    await ytdlpSearch("hello", "alice", 1);
    vi.advanceTimersByTime(SEARCH_CACHE_TTL_MS - 1);
    await ytdlpSearch("hello", "alice", 1);
    expect(spawnMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await ytdlpSearch("hello", "alice", 1);
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it("drops the oldest entry when the cache is full", async () => {
    respondWith({ stdout: line("Song A", "aaaaaaaaaaa") });

    for (let i = 0; i < SEARCH_CACHE_MAX_ENTRIES; i++) {
      await ytdlpSearch(`query ${i}`, "alice", 1);
    }
    expect(spawnMock).toHaveBeenCalledTimes(SEARCH_CACHE_MAX_ENTRIES);

    // 하나 더 넣으면 가장 오래된 "query 0" 이 밀려난다
    await ytdlpSearch("query new", "alice", 1);
    expect(spawnMock).toHaveBeenCalledTimes(SEARCH_CACHE_MAX_ENTRIES + 1);

    await ytdlpSearch("query 1", "alice", 1);
    expect(spawnMock).toHaveBeenCalledTimes(SEARCH_CACHE_MAX_ENTRIES + 1);

    await ytdlpSearch("query 0", "alice", 1);
    expect(spawnMock).toHaveBeenCalledTimes(SEARCH_CACHE_MAX_ENTRIES + 2);
  });

  it("does not cache failures", async () => {
    respondWith({ stdout: line("Song A", "aaaaaaaaaaa"), code: 1 });

    await ytdlpSearch("hello", "alice", 1);
    await ytdlpSearch("hello", "alice", 1);

    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it("does not cache spawn errors", async () => {
    spawnMock.mockImplementation(() => {
      const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; kill: () => void };
      proc.stdout = new EventEmitter();
      proc.kill = vi.fn();
      queueMicrotask(() => proc.emit("error", new Error("ENOENT")));
      return proc;
    });

    expect(await ytdlpSearch("hello", "alice", 1)).toEqual([]);
    await ytdlpSearch("hello", "alice", 1);

    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it("does not cache empty results", async () => {
    respondWith({ stdout: "" });

    expect(await ytdlpSearch("nothing", "alice", 1)).toEqual([]);
    await ytdlpSearch("nothing", "alice", 1);

    expect(spawnMock).toHaveBeenCalledTimes(2);
  });
});
