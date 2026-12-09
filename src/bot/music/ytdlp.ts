import { spawn, type ChildProcessWithoutNullStreams } from "child_process";

export const YTDLP_BIN = "yt-dlp";

/**
 * 모든 yt-dlp 호출 앞에 붙이는 공통 인자.
 *
 * - `--js-runtimes node:<경로>`: 유튜브 JS 챌린지를 node 로 푼다. yt-dlp 는 deno 만 기본으로 켜 두므로
 *   node 를 쓰려면 직접 켜야 한다. 경로는 지금 봇을 돌리는 node(`process.execPath`)라 PATH 와 상관없다.
 *   풀이 스크립트는 `yt-dlp[default]` 에 들어 있는 `yt-dlp-ejs` 패키지에서 읽는다(원격으로 받지 않음).
 * - 이 옵션은 yt-dlp 2025.11.12 부터 있다. 그보다 낮은 yt-dlp 는 "no such option" 으로 바로 실패한다.
 *   node 는 22 이상이어야 한다(yt-dlp 2026.06.09 부터).
 */
export function ytdlpCommonArgs(nodePath: string = process.execPath): string[] {
  return ["--js-runtimes", `node:${nodePath}`];
}

/** yt-dlp 를 공통 인자와 함께 실행한다. yt-dlp 는 반드시 이 함수로만 띄운다. */
export function spawnYtdlp(args: string[]): ChildProcessWithoutNullStreams {
  return spawn(YTDLP_BIN, [...ytdlpCommonArgs(), ...args]);
}
