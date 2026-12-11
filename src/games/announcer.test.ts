import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../shared/state", () => ({ addError: vi.fn() }));

import { ButtonStyle, ComponentType, DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import { addError } from "../shared/state";
import { attachAnnouncer, buildAnnouncement, formatRanking, roomUrl } from "./announcer";
import { LIMIT_CONFIG } from "./limit/config";
import { createGame } from "./limit/engine";
import { rigged } from "./limit/test-helpers";
import type { MemberProfile } from "./membership";
import type { Room, RoomManager, RoomOutcome, RoomStatus } from "./rooms";

const BASE = "https://bot.example.com";
/** publicBaseUrl()이 읽는 환경 변수 */
const URL_ENV_KEYS = ["TORO_PUBLIC_URL", "PUBLIC_BASE_URL", "DASHBOARD_PUBLIC_URL"] as const;

function discordError(code: number): DiscordAPIError {
  return new DiscordAPIError({ code, message: "Unknown" }, code, 404, "GET", "/test", {});
}

function profile(userId: string, displayName: string): MemberProfile {
  return { userId, displayName, avatarUrl: null };
}

function room(status: RoomStatus, overrides: Partial<Room> = {}): Room {
  return {
    code: "AB12CD",
    kind: "limit",
    guildId: "guild_1",
    channelId: "channel_1",
    hostId: "host",
    status,
    seats: [profile("host", "민수"), profile("u2", "지영")],
    game: null,
    deadline: null,
    createdAt: 0,
    outcome: null,
    announcementMessageId: "message_1",
    ...overrides,
  };
}

/** 시작된 판 (방장이 게임 중에 끝낸 방을 대기실에서 닫은 방과 구분하려고 쓴다) */
const STARTED_GAME = createGame(
  ["host", "u2"],
  LIMIT_CONFIG,
  rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6]], deck: [] }]),
  { dealer: 0 },
);

const ALL_ROOMS: Room[] = [
  room("lobby"),
  room("playing"),
  room("finished", { outcome: { kind: "finished", ranking: [{ playerId: "host", rank: 1 }, { playerId: "u2", rank: 2 }] } }),
  room("closed", { outcome: { kind: "closed", reason: "abandoned" } }),
  room("closed", { outcome: { kind: "closed", reason: "host_left" } }),
  room("aborted", { outcome: { kind: "aborted", reason: "host" }, game: STARTED_GAME }),
  room("aborted", { outcome: { kind: "aborted", reason: "abandoned" }, game: STARTED_GAME }),
  room("aborted", { outcome: { kind: "aborted", reason: "host" } }),
  room("aborted", { outcome: { kind: "aborted", reason: "error" }, game: STARTED_GAME }),
];

describe("room announcement", () => {
  it("links to the room page", () => {
    expect(roomUrl("AB12CD", BASE)).toBe("https://bot.example.com/game/limit/AB12CD");
  });

  it("shows a join link only while the room is open", () => {
    for (const status of ["lobby", "playing"] as const) {
      const { components } = buildAnnouncement(room(status), BASE);
      expect(components).toHaveLength(1);
      const buttons = components[0].components;
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toMatchObject({
        type: ComponentType.Button,
        style: ButtonStyle.Link,
        label: "참가하기",
        url: "https://bot.example.com/game/limit/AB12CD",
      });
    }
    for (const ended of ALL_ROOMS.filter(r => r.status !== "lobby" && r.status !== "playing")) {
      expect(buildAnnouncement(ended, BASE).components).toEqual([]);
    }
  });

  it("shows status, host and seated count", () => {
    const lobby = JSON.stringify(buildAnnouncement(room("lobby"), BASE));
    expect(lobby).toContain("대기 중 2명");
    expect(lobby).toContain("<@host>");
    expect(lobby).toContain("2/5명");

    const texts = ALL_ROOMS.map(r => JSON.stringify(buildAnnouncement(r, BASE)));
    expect(texts[1]).toContain("진행 중");
    expect(texts[2]).toContain("종료");
    expect(texts[3]).toContain("닫힘");
    expect(texts[5]).toContain("중단됨");
    // 중단 사유(방장이 끝냄 / 아무도 없음)는 서로 다른 문구로 보인다
    expect(texts[5]).toContain("방장");
    expect(texts[6]).not.toContain("방장이");
    expect(texts[5]).not.toEqual(texts[6]);
    // 방장이 대기실에서 끝낸 방은 판을 중단한 것이 아니라 방을 닫은 것이다
    expect(texts[7]).toContain("닫힘");
    expect(texts[7]).toContain("방장이 방을 닫았다냥");
    expect(texts[7]).not.toContain("중단됨");
    expect(texts[7]).not.toContain("판을 끝냈다");
    // 엔진 오류로 끝난 방은 아무도 없었다고 하지 않는다
    expect(texts[8]).toContain("중단됨");
    expect(texts[8]).toContain("오류로 중단됐다냥");
    expect(texts[8]).not.toContain("접속해 있지 않아서");
  });

  it("groups tied ranks on one line", () => {
    const seats = [profile("a", "A"), profile("b", "B"), profile("c", "C"), profile("d", "D")];
    const ranking = [
      { playerId: "a", rank: 1 },
      { playerId: "b", rank: 2 },
      { playerId: "c", rank: 2 },
      { playerId: "d", rank: 4 },
    ];
    expect(formatRanking(ranking, seats)).toBe("1위 A\n2위 B, C\n4위 D");
  });

  it("uses Hit, Stay as the game name", () => {
    for (const r of ALL_ROOMS) {
      const text = JSON.stringify(buildAnnouncement(r, BASE));
      expect(text).toContain("Hit, Stay");
      expect(text).not.toContain("한계선");
      expect(text).not.toContain("데블스");
    }
  });
});

describe("attachAnnouncer", () => {
  let rooms: EventEmitter;
  let edit: ReturnType<typeof vi.fn>;
  let send: ReturnType<typeof vi.fn>;
  let fetchChannel: ReturnType<typeof vi.fn>;

  let savedEnv: Record<string, string | undefined>;
  let fetchMessage: ReturnType<typeof vi.fn>;

  /** 큐에 쌓인 디스코드 호출이 끝날 때까지 기다린다. */
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  beforeEach(() => {
    vi.clearAllMocks();
    savedEnv = Object.fromEntries(URL_ENV_KEYS.map(key => [key, process.env[key]]));
    for (const key of URL_ENV_KEYS) delete process.env[key];
    process.env.TORO_PUBLIC_URL = BASE;
    rooms = new EventEmitter();
    edit = vi.fn().mockResolvedValue(undefined);
    send = vi.fn().mockResolvedValue(undefined);
    fetchMessage = vi.fn().mockResolvedValue({ edit });
    const channel = {
      isTextBased: () => true,
      isSendable: () => true,
      send,
      messages: { fetch: fetchMessage },
    };
    fetchChannel = vi.fn().mockResolvedValue(channel);
    attachAnnouncer(rooms as unknown as RoomManager, { channels: { fetch: fetchChannel } } as never);
  });

  afterEach(() => {
    for (const key of URL_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("edits only when the status or seat count changes", async () => {
    const r = room("lobby", { seats: [profile("host", "민수")] });
    rooms.emit("change", r);
    rooms.emit("change", r);
    await flush();
    expect(edit).toHaveBeenCalledTimes(1);

    r.seats.push(profile("u2", "지영"));
    rooms.emit("change", r);
    await flush();
    expect(edit).toHaveBeenCalledTimes(2);
    expect(fetchChannel).toHaveBeenCalledWith("channel_1");
  });

  it("posts the final ranking with display names when a game finishes", async () => {
    const outcome: RoomOutcome = { kind: "finished", ranking: [{ playerId: "u2", rank: 1 }, { playerId: "host", rank: 2 }] };
    const r = room("finished", { outcome });
    rooms.emit("change", r);
    rooms.emit("end", r, outcome);
    await flush();

    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0][0].components).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].content).toContain("1위 지영\n2위 민수");
  });

  it("does not post a ranking for an aborted game", async () => {
    const outcome: RoomOutcome = { kind: "aborted", reason: "host" };
    rooms.emit("end", room("aborted", { outcome }), outcome);
    await flush();
    expect(edit).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("records Discord failures without throwing", async () => {
    fetchChannel.mockRejectedValue(new Error("Missing Access"));
    const outcome: RoomOutcome = { kind: "finished", ranking: [{ playerId: "host", rank: 1 }] };
    expect(() => rooms.emit("end", room("finished", { outcome }), outcome)).not.toThrow();
    await flush();
    expect(addError).toHaveBeenCalledWith("game_announcer", expect.stringContaining("Missing Access"));
  });

  it("stops editing once the announcement message is gone", async () => {
    fetchMessage.mockRejectedValue(discordError(RESTJSONErrorCodes.UnknownMessage));
    const r = room("lobby", { seats: [] });
    rooms.emit("change", r);
    await flush();
    r.seats.push(profile("u2", "지영"));
    rooms.emit("change", r);
    await flush();

    expect(fetchMessage).toHaveBeenCalledTimes(1);
    expect(addError).toHaveBeenCalledTimes(1);
  });

  it("skips the ranking post once the channel is gone", async () => {
    fetchChannel.mockRejectedValue(discordError(RESTJSONErrorCodes.UnknownChannel));
    const outcome: RoomOutcome = { kind: "finished", ranking: [{ playerId: "host", rank: 1 }] };
    rooms.emit("end", room("finished", { outcome }), outcome);
    await flush();

    expect(fetchChannel).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(addError).toHaveBeenCalledTimes(1);
  });
});
