import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/state", () => ({ addError: vi.fn() }));

import { ChannelType, MessageFlags, PermissionFlagsBits } from "discord.js";
import { addError } from "../../shared/state";
import { RoomManager, type Room } from "../../games/rooms";
import { handleGameCommand } from "./game";

const BASE = "https://bot.example.com";
/** publicBaseUrl()이 읽는 환경 변수 */
const URL_ENV_KEYS = ["TORO_PUBLIC_URL", "PUBLIC_BASE_URL", "DASHBOARD_PUBLIC_URL"] as const;

function command(overrides: Record<string, unknown> = {}) {
  return {
    guildId: "guild_1",
    channelId: "channel_1",
    channel: { type: ChannelType.GuildText },
    user: { id: "host" },
    appPermissions: { has: vi.fn().mockReturnValue(true) },
    client: { channels: { fetch: vi.fn().mockResolvedValue(null) } },
    options: { getString: vi.fn().mockReturnValue("limit") },
    reply: vi.fn().mockResolvedValue({ resource: { message: { id: "message_1" } } }),
    ...overrides,
  };
}

describe("/게임", () => {
  let rooms: RoomManager;
  let savedEnv: Record<string, string | undefined>;

  /** 이 채널에 진행 중인 방이 없으면 true (확인용으로 만든 방은 바로 끝낸다). */
  const channelIsFree = (): boolean => {
    const { room, created } = rooms.create("guild_1", "channel_1", "checker");
    if (created) rooms.end(room.code, "checker");
    return created;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    savedEnv = Object.fromEntries(URL_ENV_KEYS.map(key => [key, process.env[key]]));
    for (const key of URL_ENV_KEYS) delete process.env[key];
    process.env.TORO_PUBLIC_URL = BASE;
    rooms = new RoomManager();
  });

  afterEach(() => {
    rooms.dispose();
    for (const key of URL_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("opens a room and posts its announcement in the channel", async () => {
    const interaction = command();

    await handleGameCommand(interaction as never, rooms);

    const reply = interaction.reply.mock.calls[0][0];
    expect(reply.flags).toBeUndefined();
    expect(reply.embeds).toHaveLength(1);
    const room = rooms.create("guild_1", "channel_1", "someone").room;
    expect(room.hostId).toBe("host");
    expect(room.announcementMessageId).toBe("message_1");
    expect(JSON.stringify(reply.components)).toContain(`${BASE}/game/limit/${room.code}`);
  });

  it("re-renders the announcement with seats taken while it was being posted", async () => {
    const changes: Array<{ id: string | null; seats: number }> = [];
    rooms.on("change", (room: Room) => changes.push({ id: room.announcementMessageId, seats: room.seats.length }));
    const interaction = command();
    interaction.reply.mockImplementation(async () => {
      const { room } = rooms.create("guild_1", "channel_1", "someone");
      rooms.join(room.code, { userId: "u2", displayName: "지영", avatarUrl: null });
      return { resource: { message: { id: "message_1" } } };
    });

    await handleGameCommand(interaction as never, rooms);

    expect(changes.at(-1)).toEqual({ id: "message_1", seats: 1 });
  });

  it("points to the existing room privately", async () => {
    const { room } = rooms.create("guild_1", "channel_1", "first");
    const interaction = command();

    await handleGameCommand(interaction as never, rooms);

    expect(interaction.reply).toHaveBeenCalledWith({
      content: expect.stringMatching(new RegExp(`Hit, Stay.*${BASE}/game/limit/${room.code}`)),
      flags: MessageFlags.Ephemeral,
    });
    expect(rooms.get(room.code)?.hostId).toBe("first");
  });

  it("asks for the public URL setting before opening a room", async () => {
    for (const value of [undefined, "bot.example.com", "ftp://bot.example.com"]) {
      if (value === undefined) delete process.env.TORO_PUBLIC_URL;
      else process.env.TORO_PUBLIC_URL = value;
      const interaction = command();

      await handleGameCommand(interaction as never, rooms);

      expect(interaction.reply).toHaveBeenCalledWith({
        content: expect.stringContaining("TORO_PUBLIC_URL"),
        flags: MessageFlags.Ephemeral,
      });
      expect(channelIsFree()).toBe(true);
    }
  });

  it("refuses when TORO cannot write in the channel", async () => {
    const interaction = command({ appPermissions: { has: vi.fn().mockReturnValue(false) } });

    await handleGameCommand(interaction as never, rooms);

    expect(interaction.reply).toHaveBeenCalledWith({
      content: expect.stringContaining("권한이 없다냥"),
      flags: MessageFlags.Ephemeral,
    });
    expect(channelIsFree()).toBe(true);
  });

  it("checks the thread send permission inside threads", async () => {
    const has = vi.fn().mockReturnValue(true);
    const interaction = command({ channel: { type: ChannelType.PublicThread }, appPermissions: { has } });

    await handleGameCommand(interaction as never, rooms);

    const required: bigint[] = has.mock.calls[0][0];
    expect(required).toContain(PermissionFlagsBits.SendMessagesInThreads);
    expect(required).not.toContain(PermissionFlagsBits.SendMessages);
  });

  it("ends the room when the announcement cannot be posted", async () => {
    const interaction = command();
    interaction.reply.mockRejectedValue(new Error("Missing Access"));

    await expect(handleGameCommand(interaction as never, rooms)).rejects.toThrow("Missing Access");

    expect(addError).toHaveBeenCalledWith("game_announcer", expect.stringContaining("Missing Access"));
    expect(channelIsFree()).toBe(true);
  });

  it("refuses outside a guild text channel", async () => {
    for (const overrides of [{ guildId: null }, { channel: { type: ChannelType.GuildVoice } }]) {
      const interaction = command(overrides);

      await handleGameCommand(interaction as never, rooms);

      expect(interaction.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    }
    expect(channelIsFree()).toBe(true);
  });
});
