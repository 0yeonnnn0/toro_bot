import { createAudioResource, StreamType, type AudioResource } from "@discordjs/voice";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { spawnYtdlp } from "./ytdlp";

const TEMP_DIR = path.join(os.tmpdir(), "toro-audio");
const DOWNLOAD_TIMEOUT_MS = 30000;
// Opus 가 아닌 원본을 바꿀 때의 비트레이트
const TRANSCODE_BITRATE = "128k";

// 시작 시 임시 디렉토리 생성 + 기존 파일 정리
try {
  if (fs.existsSync(TEMP_DIR)) {
    for (const f of fs.readdirSync(TEMP_DIR)) fs.unlinkSync(path.join(TEMP_DIR, f));
  } else {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }
} catch {}

/** 다운로드된 오디오 파일과 yt-dlp 가 알려 준 실제 형식 */
export interface DownloadedAudio {
  filePath: string;
  /** yt-dlp `%(acodec)s` (예: "opus", "mp4a.40.2") */
  acodec: string;
  /** yt-dlp `%(ext)s` (예: "webm", "m4a") */
  ext: string;
}

/**
 * 재생 방식
 * - webm-opus / ogg-opus: 파일 안의 Opus 패킷을 디코딩·인코딩 없이 그대로 넘긴다
 * - transcode: ffmpeg(libopus)가 Ogg/Opus 로 바꿔서 넘긴다 (JS Opus 인코더는 쓰지 않는다)
 */
export type PlaybackMode = "webm-opus" | "ogg-opus" | "transcode";

export function selectPlaybackMode(acodec: string, ext: string): PlaybackMode {
  const codec = acodec.trim().toLowerCase();
  const container = ext.trim().toLowerCase();
  if (codec !== "opus") return "transcode";
  if (container === "webm") return "webm-opus";
  if (container === "ogg" || container === "opus") return "ogg-opus";
  return "transcode";
}

const PRINT_SEPARATOR = "\t";

/**
 * yt-dlp `--print after_move:%(filepath)s\t%(acodec)s\t%(ext)s` 출력에서 마지막 줄을 읽는다.
 * 형식이 맞지 않으면 null.
 */
export function parseDownloadPrint(stdout: string): DownloadedAudio | null {
  const lines = stdout.split("\n").map(l => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return null;
  const [filePath, acodec, ext] = last.split(PRINT_SEPARATOR);
  if (!filePath) return null;
  return {
    filePath,
    acodec: acodec && acodec !== "NA" ? acodec : "",
    ext: ext && ext !== "NA" ? ext : path.extname(filePath).slice(1),
  };
}

function removeFilesWithPrefix(prefix: string): void {
  try {
    for (const f of fs.readdirSync(TEMP_DIR)) {
      if (f.startsWith(prefix)) cleanupFile(path.join(TEMP_DIR, f));
    }
  } catch {}
}

/**
 * yt-dlp로 오디오를 임시 파일로 다운로드
 * 확장자는 yt-dlp 가 정한 실제 형식(`%(ext)s`)을 쓰고, 다운로드 후 파일 경로·코덱·확장자를 받는다.
 */
export function downloadAudio(url: string): Promise<DownloadedAudio> {
  const baseName = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const outputTemplate = path.join(TEMP_DIR, `${baseName}.%(ext)s`);

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = "";
    // --print 의 after_move 단계는 다운로드가 끝난 뒤 실행되므로 --simulate 로 바뀌지 않는다
    const proc = spawnYtdlp([
      "-f", "bestaudio[acodec=opus]/bestaudio",
      "-o", outputTemplate,
      "--print", `after_move:%(filepath)s${PRINT_SEPARATOR}%(acodec)s${PRINT_SEPARATOR}%(ext)s`,
      "--no-warnings",
      "--quiet",
      "--no-part",
      "--no-playlist",
      "--retries", "5",
      "--fragment-retries", "5",
      "--throttled-rate", "100K",
      url,
    ]);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeFilesWithPrefix(baseName);
      reject(err);
    };

    const timer = setTimeout(() => {
      proc.kill();
      fail(new Error("다운로드 타임아웃"));
    }, DOWNLOAD_TIMEOUT_MS);

    proc.stdout.on("data", (d) => stdout += d.toString());
    proc.on("error", (err) => fail(err));
    proc.on("close", (code) => {
      if (settled) return;
      const info = parseDownloadPrint(stdout);
      if (code === 0 && info && fs.existsSync(info.filePath)) {
        settled = true;
        clearTimeout(timer);
        resolve(info);
      } else {
        fail(new Error(`yt-dlp 다운로드 실패 (code: ${code})`));
      }
    });
  });
}

/**
 * 다운로드된 파일에서 AudioResource 생성
 * - Opus(WebM/Ogg): 파일 → demuxer → Opus 패킷 그대로 (디코딩·인코딩 없음)
 * - 그 밖(m4a/aac 등): 파일 → ffmpeg(libopus, Ogg) → demuxer → Opus 패킷
 * 볼륨 조절은 하지 않는다(원본 음량). 사용자는 Discord 에서 봇 음량을 각자 조절한다.
 */
export function createAudioResourceFromDownload(audio: DownloadedAudio): AudioResource {
  const mode = selectPlaybackMode(audio.acodec, audio.ext);

  if (mode === "webm-opus" || mode === "ogg-opus") {
    const file = fs.createReadStream(audio.filePath);
    return createAudioResource(file, {
      inputType: mode === "webm-opus" ? StreamType.WebmOpus : StreamType.OggOpus,
      silencePaddingFrames: 5,
    });
  }

  console.log(`[PLAY] Opus 아님(acodec=${audio.acodec || "?"}, ext=${audio.ext || "?"}) — ffmpeg 로 Opus 변환`);
  const ffmpeg = spawn("ffmpeg", [
    "-loglevel", "error",
    "-i", audio.filePath,
    "-vn",
    "-c:a", "libopus",
    "-b:a", TRANSCODE_BITRATE,
    "-ar", "48000",
    "-ac", "2",
    "-f", "ogg",
    "pipe:1",
  ]);

  ffmpeg.stdin?.on("error", () => {});
  ffmpeg.stdout.on("error", () => {});
  ffmpeg.on("error", (err) => console.error("ffmpeg 실행 실패:", err.message));
  ffmpeg.stderr.on("data", (d) => console.error("ffmpeg:", d.toString().trim()));
  // 스킵·정지로 스트림이 닫히면 ffmpeg 도 끝낸다
  ffmpeg.stdout.once("close", () => { ffmpeg.kill(); });

  return createAudioResource(ffmpeg.stdout, {
    inputType: StreamType.OggOpus,
    silencePaddingFrames: 5,
  });
}

/**
 * 임시 파일 삭제
 */
export function cleanupFile(filePath: string): void {
  try { fs.unlinkSync(filePath); } catch {}
}
