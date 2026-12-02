import { Client, GatewayIntentBits, ChatInputCommandInteraction, ActivityType, MessageFlags, type InteractionReplyOptions } from "discord.js";
import { state, addEvent, addError } from "../shared/state";
import { registerCommands, handleInteraction, handleAutocomplete, handleMusicButton } from "./commands";
import { stop as musicStop, setActivityCallback } from "./music";
import { setupMessageHandler } from "./message-handler";
import { handleContestButton } from "../contest/interaction";
import { startContestNotifier } from "../contest/notifier";
import { createDiscordMemberLookup } from "../games/membership";
import { limitRooms, setMemberLookup } from "../games/registry";
import { attachAnnouncer } from "../games/announcer";

export const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

// ── Events ──
client.once("ready", async () => {
  console.log(`봇 로그인 완료: ${client.user!.tag}`);
  addEvent("bot_ready", `${client.user!.tag} — ${client.guilds.cache.size}개 서버`);

  // 게임 방 입장 시 방을 만든 서버의 멤버인지 봇이 직접 확인한다
  setMemberLookup(createDiscordMemberLookup(client));
  // 방 상태가 바뀌면 채널 안내 메시지를 고치고, 판이 끝나면 순위를 올린다 (ready는 once라 한 번만 붙는다)
  attachAnnouncer(limitRooms, client);

  // 음악 재생 상태 → Discord activity 연결
  setActivityCallback((title) => {
    if (title) client.user?.setActivity(title, { type: ActivityType.Listening });
    else client.user?.setActivity(undefined as any);
  });

  // 슬래시 커맨드 등록
  await registerCommands(
    client.user!.id,
    process.env.DISCORD_TOKEN || "",
    [...client.guilds.cache.keys()],
  );
  startContestNotifier(client);
});

// 슬래시 커맨드 핸들러
client.on("interactionCreate", async (interaction) => {
  if (interaction.isAutocomplete()) {
    await handleAutocomplete(interaction);
    return;
  }
  if (interaction.isChatInputCommand()) {
    try {
      await handleInteraction(interaction as ChatInputCommandInteraction);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      addError("command_interaction", message);
      const response: InteractionReplyOptions = { content: "명령 처리에 실패했다냥. 잠시 후 다시 시도해줘.", flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => undefined);
      else await interaction.reply(response).catch(() => undefined);
    }
    return;
  }
  if (interaction.isButton()) {
    try {
      if (await handleContestButton(interaction)) return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      addError("contest_interaction", message);
      const response: InteractionReplyOptions = { content: "공모전 상태 저장에 실패했다냥. 잠시 후 다시 눌러줘.", flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => undefined);
      else await interaction.reply(response).catch(() => undefined);
      return;
    }
    if (interaction.customId.startsWith("music_")) {
      await handleMusicButton(interaction);
      return;
    }
  }
});

client.on("guildCreate", async (guild) => {
  addEvent("guild_join", `${guild.name} (${guild.memberCount}명)`);
  if (client.user) {
    await registerCommands(client.user.id, process.env.DISCORD_TOKEN || "", [guild.id]);
  }
});

// ── 음성 채널: 유저 전부 나가면 봇도 퇴장 ──
client.on("voiceStateUpdate", (oldState, newState) => {
  // 유저가 채널에서 나갔을 때만 체크
  if (!oldState.channel || oldState.channelId === newState.channelId) return;
  const channel = oldState.channel;
  // 봇 제외하고 남은 멤버가 0명이면 퇴장
  const members = channel.members.filter(m => !m.user.bot);
  if (members.size === 0 && channel.guild) {
    musicStop(channel.guild.id);
  }
});

client.on("guildDelete", (guild) => addEvent("guild_leave", guild.name));
client.on("error", (err) => addError("discord", err.message));
client.on("warn", (msg) => addEvent("discord_warn", msg));

// 메시지 핸들러 등록
setupMessageHandler(client);

export async function start(): Promise<void> {
  addEvent("bot_start", "봇 프로세스 시작");
  await client.login(process.env.DISCORD_TOKEN);
}
