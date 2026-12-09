import { EventEmitter } from "events";
import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
const queuesMock = vi.hoisted(() => new Map<string, unknown>());

vi.mock("child_process", () => ({ spawn: spawnMock }));
// autoplay 가 쓰는 player 는 음성 연결까지 끌고 오므로 필요한 것만 흉내 낸다
vi.mock("./player", () => ({ queues: queuesMock, playNext: vi.fn(), disconnect: vi.fn() }));

import { autoplayNext } from "./autoplay";
import { clearSearchCache, ytdlpGetInfo, ytdlpSearch } from "./search";
import { downloadAudio } from "./stream";
import { spawnYtdlp, YTDLP_BIN, ytdlpCommonArgs } from "./ytdlp";

/** 바로 실패(code 1)로 끝나는 가짜 yt-dlp 프로세스 */
function failingProcess() {
  const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  queueMicrotask(() => proc.emit("close", 1));
  return proc;
}

/** spawn 이 받은 [명령, 인자] 목록 */
function spawnCalls(): Array<[string, string[]]> {
  return spawnMock.mock.calls.map(([cmd, args]) => [cmd as string, args as string[]]);
}

function expectCommonArgsOnEveryCall(): void {
  const calls = spawnCalls();
  expect(calls.length).toBeGreaterThan(0);
  for (const [cmd, args] of calls) {
    expect(cmd).toBe(YTDLP_BIN);
    expect(args.slice(0, ytdlpCommonArgs().length)).toEqual(ytdlpCommonArgs());
  }
}

describe("ytdlpCommonArgs", () => {
  it("enables node at the path of the running node binary", () => {
    expect(ytdlpCommonArgs()).toEqual(["--js-runtimes", `node:${process.execPath}`]);
    expect(ytdlpCommonArgs("/usr/local/bin/node")).toEqual(["--js-runtimes", "node:/usr/local/bin/node"]);
  });
});

describe("yt-dlp calls carry the common args", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    spawnMock.mockReset();
    spawnMock.mockImplementation(() => failingProcess());
    clearSearchCache();
    queuesMock.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("spawnYtdlp puts the common args before the given args", () => {
    spawnYtdlp(["--version"]);
    expect(spawnCalls()).toEqual([[YTDLP_BIN, [...ytdlpCommonArgs(), "--version"]]]);
  });

  it("URL info", async () => {
    await ytdlpGetInfo("https://www.youtube.com/watch?v=jNQXAC9IVRw");
    expectCommonArgsOnEveryCall();
  });

  it("search", async () => {
    await ytdlpSearch("hello", "alice", 1);
    expectCommonArgsOnEveryCall();
  });

  it("download", async () => {
    await expect(downloadAudio("https://www.youtube.com/watch?v=jNQXAC9IVRw")).rejects.toThrow();
    expectCommonArgsOnEveryCall();
  });

  it("autoplay (YouTube mix and search fallback)", async () => {
    queuesMock.set("g1", {
      tracks: [],
      playing: true,
      leaveTimer: null,
      autoplay: true,
      autoplayGenre: null,
      playedUrls: new Set<string>(),
      playedTitles: new Set<string>(),
      artistHistory: new Map<string, number>(),
    });
    await autoplayNext("g1", {
      title: "Artist - Song",
      url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
      duration: "0:19",
      thumbnail: "",
      requestedBy: "alice",
    });
    // 1차 믹스 1번 + 2차 검색 3번
    expect(spawnCalls().length).toBe(4);
    expectCommonArgsOnEveryCall();
  });
});

describe("yt-dlp is only spawned through spawnYtdlp", () => {
  it("no source file outside ytdlp.ts spawns yt-dlp directly", () => {
    const srcRoot = path.resolve(__dirname, "../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "ytdlp.ts") {
          const text = fs.readFileSync(full, "utf8");
          if (/spawn\w*\(\s*["'`]yt-dlp["'`]/.test(text) || /exec\w*\(\s*["'`]yt-dlp/.test(text)) {
            offenders.push(path.relative(srcRoot, full));
          }
        }
      }
    };
    walk(srcRoot);
    expect(offenders).toEqual([]);
  });
});
