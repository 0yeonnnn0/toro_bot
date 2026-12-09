import { describe, expect, it } from "vitest";
import { parseDownloadPrint, selectPlaybackMode } from "./stream";

describe("selectPlaybackMode", () => {
  it("passes WebM/Opus through without re-encoding", () => {
    expect(selectPlaybackMode("opus", "webm")).toBe("webm-opus");
    expect(selectPlaybackMode(" OPUS ", "WEBM")).toBe("webm-opus");
  });

  it("passes Ogg/Opus through without re-encoding", () => {
    expect(selectPlaybackMode("opus", "ogg")).toBe("ogg-opus");
    expect(selectPlaybackMode("opus", "opus")).toBe("ogg-opus");
  });

  it("transcodes anything that is not Opus in WebM/Ogg with ffmpeg", () => {
    expect(selectPlaybackMode("mp4a.40.2", "m4a")).toBe("transcode");
    expect(selectPlaybackMode("opus", "mp4")).toBe("transcode");
    expect(selectPlaybackMode("", "webm")).toBe("transcode");
  });
});

describe("parseDownloadPrint", () => {
  it("reads file path, codec and extension from yt-dlp --print", () => {
    expect(parseDownloadPrint("/tmp/toro-audio/1-a.webm\topus\twebm\n")).toEqual({
      filePath: "/tmp/toro-audio/1-a.webm",
      acodec: "opus",
      ext: "webm",
    });
  });

  it("uses the last printed line", () => {
    expect(parseDownloadPrint("noise\n/tmp/x/1-a.m4a\tmp4a.40.2\tm4a\n")?.filePath).toBe("/tmp/x/1-a.m4a");
  });

  it("falls back to the file extension when yt-dlp prints NA", () => {
    expect(parseDownloadPrint("/tmp/x/1-a.m4a\tNA\tNA")).toEqual({ filePath: "/tmp/x/1-a.m4a", acodec: "", ext: "m4a" });
  });

  it("returns null for empty output", () => {
    expect(parseDownloadPrint("")).toBeNull();
    expect(parseDownloadPrint("\n\n")).toBeNull();
  });
});
