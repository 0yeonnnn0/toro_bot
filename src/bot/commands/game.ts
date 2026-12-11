// /게임 — 채널에 게임 방을 만들고 안내 메시지를 올린다. 이미 열린 방이 있으면 그 방 링크를 나만 보기로 알려 준다.
import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
} from "discord.js";
import { publicBaseUrl } from "../../dashboard/discord-oauth";
import { addError } from "../../shared/state";
import { buildAnnouncement, roomUrl } from "../../games/announcer";
import { limitRooms } from "../../games/registry";
import type { RoomManager } from "../../games/rooms";

/** 게임 방을 만들 수 있는 채널 종류: 서버 텍스트 채널·공지 채널과 그 스레드 */
const ALLOWED_CHANNEL_TYPES: ReadonlySet<ChannelType> = new Set([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]);

/** 스레드 종류 (메시지 쓰기 권한이 SendMessagesInThreads로 따로 있다) */
const THREAD_CHANNEL_TYPES: ReadonlySet<ChannelType> = new Set([
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]);

/** 안내 메시지를 올리고 고치는 데 필요한 봇 권한 (채널·스레드 공통) */
const REQUIRED_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.EmbedLinks,
];

const PUBLIC_URL_MISSING = "TORO_PUBLIC_URL 설정이 필요하다냥.";

/** http(s) 절대 주소일 때만 참가 링크로 쓸 수 있다. */
function isUsableBaseUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** 봇이 이 채널에서 안내 메시지를 쓰고 고칠 수 있는지. */
function hasRequiredPermissions(interaction: ChatInputCommandInteraction, channelType: ChannelType): boolean {
  const send = THREAD_CHANNEL_TYPES.has(channelType)
    ? PermissionFlagsBits.SendMessagesInThreads
    : PermissionFlagsBits.SendMessages;
  return Boolean(interaction.appPermissions?.has([...REQUIRED_PERMISSIONS, send]));
}

/** 상호작용에 채널이 캐시돼 있지 않으면 한 번 조회한다. 실패하면 null. */
async function resolveChannelType(interaction: ChatInputCommandInteraction): Promise<ChannelType | null> {
  if (interaction.channel) return interaction.channel.type;
  if (!interaction.channelId) return null;
  const channel = await interaction.client.channels.fetch(interaction.channelId).catch(() => null);
  return channel?.type ?? null;
}

export async function handleGameCommand(
  interaction: ChatInputCommandInteraction,
  rooms: RoomManager = limitRooms,
): Promise<void> {
  const kind = interaction.options.getString("종류", true);
  if (kind !== "limit") {
    await interaction.reply({ content: "아직 모르는 게임이다냥.", flags: MessageFlags.Ephemeral });
    return;
  }

  const guildId = interaction.guildId;
  const channelId = interaction.channelId;
  const channelType = guildId && channelId ? await resolveChannelType(interaction) : null;
  if (!guildId || !channelId || channelType === null || !ALLOWED_CHANNEL_TYPES.has(channelType)) {
    await interaction.reply({ content: "게임은 서버 텍스트 채널이나 스레드에서 열어줘냥.", flags: MessageFlags.Ephemeral });
    return;
  }

  const base = publicBaseUrl();
  if (!isUsableBaseUrl(base)) {
    await interaction.reply({ content: PUBLIC_URL_MISSING, flags: MessageFlags.Ephemeral });
    return;
  }

  if (!hasRequiredPermissions(interaction, channelType)) {
    await interaction.reply({ content: "이 채널에서는 TORO가 메시지를 쓸 권한이 없다냥.", flags: MessageFlags.Ephemeral });
    return;
  }

  const { room, created } = rooms.create(guildId, channelId, interaction.user.id);
  if (!created) {
    await interaction.reply({
      content: `이 채널에는 이미 열린 Hit, Stay 게임방이 있어냥. 여기로 들어와줘: ${roomUrl(room.code, base)}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let messageId: string | undefined;
  try {
    const response = await interaction.reply({
      ...buildAnnouncement(room, base),
      allowedMentions: { parse: [] },
      withResponse: true,
    });
    messageId = response.resource?.message?.id;
  } catch (error) {
    // 안내를 못 올렸으면 아무도 링크를 모르므로 방을 바로 끝내 채널을 5분 동안 막지 않는다
    try {
      rooms.end(room.code, interaction.user.id);
    } catch {
      // 이미 끝난 방이면 그대로 둔다
    }
    const message = error instanceof Error ? error.message : String(error);
    addError("game_announcer", `방 ${room.code}: 안내 메시지 게시 실패: ${message}`);
    throw error;
  }
  if (!messageId) {
    // 안내는 올라갔지만 메시지 id를 몰라 이후 상태 갱신을 못 한다. 게임 자체는 링크로 그대로 할 수 있다.
    addError("game_announcer", `방 ${room.code}: 안내 메시지 id를 받지 못했다`);
    return;
  }
  // 응답을 기다리는 사이 누가 참가했을 수 있으므로, setAnnouncement가 "change"를 내 안내를 지금 상태로 다시 그리게 한다
  rooms.setAnnouncement(room.code, messageId);
}
