// 디스코드 채널의 Hit, Stay 게임방 안내 메시지. 방 상태가 바뀌면 안내를 고치고, 판이 끝나면 순위를 올린다.
// 디스코드 호출 실패는 오류 기록만 남기고 게임 진행(RoomManager)에는 절대 번지지 않게 한다.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  DiscordAPIError,
  EmbedBuilder,
  RESTJSONErrorCodes,
  escapeMarkdown,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIEmbed,
  type Client,
  type Message,
} from "discord.js";
import { publicBaseUrl } from "../dashboard/discord-oauth";
import { addError } from "../shared/state";
import { LIMIT_CONFIG } from "./limit/config";
import type { RankEntry } from "./limit/engine";
import type { MemberProfile } from "./membership";
import type { Room, RoomManager, RoomOutcome } from "./rooms";

/** 화면·메시지에 쓰는 게임 이름 */
const GAME_TITLE = "Hit, Stay";
/** 오류 기록 종류 */
const ERROR_TYPE = "game_announcer";
/** 대기·진행 중 안내 색 */
const COLOR_OPEN = 0x5865f2;
/** 끝난 방 안내 색 */
const COLOR_ENDED = 0x4f545c;

export interface Announcement {
  embeds: APIEmbed[];
  components: APIActionRowComponent<APIButtonComponent>[];
}

/** 방 화면 주소. base는 끝의 `/`가 없는 공개 주소. */
export function roomUrl(code: string, base: string): string {
  return `${base}/game/limit/${code}`;
}

function isOpen(room: Room): boolean {
  return room.status === "lobby" || room.status === "playing";
}

/** 방장이 게임을 시작하기 전(대기실)에 방을 끝냈는가. 판을 중단한 것이 아니라 방을 닫은 것으로 보인다. */
function hostClosedLobby(room: Room): boolean {
  return room.outcome?.kind === "aborted" && room.outcome.reason === "host" && room.game === null;
}

/** 상태 한 줄 (대기 중 N명 / 진행 중 / 종료 / 닫힘 / 중단됨). */
function statusLabel(room: Room): string {
  switch (room.status) {
    case "lobby":
      return `대기 중 ${room.seats.length}명`;
    case "playing":
      return "진행 중";
    case "finished":
      return "종료";
    case "closed":
      return "닫힘";
    case "aborted":
      return hostClosedLobby(room) ? "닫힘" : "중단됨";
  }
}

/** 상태 아래에 붙는 짧은 안내. */
function statusNote(room: Room): string {
  const outcome: RoomOutcome | null = room.outcome;
  switch (room.status) {
    case "lobby":
      return `링크를 열면 바로 참가된다냥. ${LIMIT_CONFIG.minPlayers}~${LIMIT_CONFIG.maxPlayers}명이 모이고 모두 준비하면 방장이 시작할 수 있어. 자리가 다 차면 관전해줘.`;
    case "playing":
      return "판이 진행 중이다냥. 링크로 들어오면 관전할 수 있어.";
    case "finished":
      return "판이 끝났다냥. 순위는 아래에 올릴게.";
    case "closed":
      return outcome?.kind === "closed" && outcome.reason === "host_left"
        ? "방장이 나가고 남은 참가자가 없어서 방을 닫았다냥."
        : "아무도 없어서 방을 닫았다냥.";
    case "aborted":
      if (hostClosedLobby(room)) return "방장이 방을 닫았다냥.";
      if (outcome?.kind === "aborted" && outcome.reason === "host") return "방장이 판을 끝냈다냥. 순위는 없어.";
      if (outcome?.kind === "aborted" && outcome.reason === "error") return "오류로 중단됐다냥. 순위는 없어.";
      return "아무도 접속해 있지 않아서 판을 중단했다냥. 순위는 없어.";
  }
}

/** 안내 메시지 본문과 버튼. [참가하기] 링크 버튼은 대기·진행 중일 때만 붙는다. */
export function buildAnnouncement(room: Room, base: string): Announcement {
  const open = isOpen(room);
  const embed = new EmbedBuilder()
    .setTitle(GAME_TITLE)
    .setColor(open ? COLOR_OPEN : COLOR_ENDED)
    .setDescription(`**${statusLabel(room)}**\n${statusNote(room)}`)
    .addFields(
      { name: "방장", value: `<@${room.hostId}>`, inline: true },
      { name: "참가자", value: `${room.seats.length}/${LIMIT_CONFIG.maxPlayers}명`, inline: true },
      { name: "방 코드", value: room.code, inline: true },
    );

  if (!open) return { embeds: [embed.toJSON()], components: [] };

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel("참가하기")
      .setStyle(ButtonStyle.Link)
      .setURL(roomUrl(room.code, base)),
  );
  return { embeds: [embed.toJSON()], components: [row.toJSON()] };
}

/** 순위를 줄마다 "N위 이름"으로. 같은 순위는 한 줄에 쉼표로 묶는다. 자리에 없는 id는 멘션으로 쓴다. */
export function formatRanking(ranking: RankEntry[], seats: MemberProfile[]): string {
  const nameOf = (playerId: string): string => {
    const seat = seats.find(s => s.userId === playerId);
    return seat ? escapeMarkdown(seat.displayName) : `<@${playerId}>`;
  };
  const groups = new Map<number, string[]>();
  for (const entry of [...ranking].sort((a, b) => a.rank - b.rank)) {
    const names = groups.get(entry.rank) ?? [];
    names.push(nameOf(entry.playerId));
    groups.set(entry.rank, names);
  }
  return [...groups].map(([rank, names]) => `${rank}위 ${names.join(", ")}`).join("\n");
}

/** 디스코드 API 오류 코드. 디스코드 오류가 아니면 null. */
function discordErrorCode(error: unknown): number | string | null {
  return error instanceof DiscordAPIError ? error.code : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 방 안내를 다시 그릴지 가르는 값. 상태·인원(과 방장)이 같으면 디스코드를 다시 부르지 않는다. */
function renderKey(room: Room): string {
  return `${room.status}:${room.seats.length}:${room.hostId}`;
}

/**
 * RoomManager 이벤트를 디스코드 안내 메시지에 잇는다. 프로세스에서 한 번만 부른다.
 * - "change": 대기·진행 중인 방의 상태나 인원이 바뀌었을 때만 안내를 고친다.
 * - "end": 최종 안내로 고치고, 끝까지 간 판이면 채널에 순위를 올린다.
 * 방마다 디스코드 호출을 차례로 줄 세워, 늦게 끝난 예전 수정이 최신 안내를 덮지 않게 한다.
 */
export function attachAnnouncer(rooms: RoomManager, client: Client): void {
  const lastKey = new Map<string, string>();
  const queues = new Map<string, Promise<void>>();
  /** 안내 메시지가 지워져 더 고칠 수 없는 방 */
  const deadMessages = new Set<string>();
  /** 채널이 없어져 아무것도 올릴 수 없는 방 */
  const deadChannels = new Set<string>();

  /**
   * 방마다 작업을 차례로 실행한다. 실패는 기록만 하고 다음 작업을 막지 않는다.
   * 메시지·채널이 없어진 실패는 한 번만 기록하고 그 방의 이후 호출을 멈춘다.
   */
  const enqueue = (code: string, task: () => Promise<void>): void => {
    const previous = queues.get(code) ?? Promise.resolve();
    const next = previous
      .then(task)
      .catch(error => {
        const errorCode = discordErrorCode(error);
        if (errorCode === RESTJSONErrorCodes.UnknownChannel) {
          deadChannels.add(code);
          deadMessages.add(code);
        } else if (errorCode === RESTJSONErrorCodes.UnknownMessage) {
          deadMessages.add(code);
        }
        addError(ERROR_TYPE, `방 ${code}: ${errorMessage(error)}`);
      });
    queues.set(code, next);
    void next.then(() => {
      if (queues.get(code) === next) queues.delete(code);
    });
  };

  const fetchChannel = async (room: Room) => {
    const channel = await client.channels.fetch(room.channelId);
    if (!channel || !channel.isTextBased() || !channel.isSendable() || !("messages" in channel)) {
      throw new Error(`채널 ${room.channelId}에 메시지를 쓸 수 없다`);
    }
    return channel;
  };

  /** 지금 방 상태로 안내를 고친다. 큐에서 실행되는 시점의 상태를 그리므로 마지막 수정이 최신 상태다. */
  const editAnnouncement = async (room: Room): Promise<void> => {
    const messageId = room.announcementMessageId;
    if (!messageId || deadMessages.has(room.code)) return;
    const channel = await fetchChannel(room);
    const message: Message = await channel.messages.fetch(messageId);
    await message.edit({ ...buildAnnouncement(room, publicBaseUrl()), allowedMentions: { parse: [] } });
  };

  rooms.on("change", (room: Room) => {
    try {
      // 끝난 방은 뒤따르는 "end"에서 한 번에 처리한다
      if (!isOpen(room) || !room.announcementMessageId || deadMessages.has(room.code)) return;
      const key = renderKey(room);
      if (lastKey.get(room.code) === key) return;
      lastKey.set(room.code, key);
      enqueue(room.code, () => editAnnouncement(room));
    } catch (error) {
      addError(ERROR_TYPE, `방 ${room.code}: ${errorMessage(error)}`);
    }
  });

  rooms.on("end", (room: Room, outcome: RoomOutcome) => {
    try {
      lastKey.delete(room.code);
      enqueue(room.code, () => editAnnouncement(room));
      if (outcome.kind === "finished") {
        const ranking = formatRanking(outcome.ranking, room.seats);
        enqueue(room.code, async () => {
          if (deadChannels.has(room.code)) return;
          const channel = await fetchChannel(room);
          await channel.send({
            content: `**${GAME_TITLE}** 판이 끝났다냥! 최종 순위야.\n${ranking}`,
            allowedMentions: { parse: [] },
          });
        });
      }
      // 끝난 방의 기록은 마지막 작업 뒤에 지운다 (같은 코드의 새 방이 생겨도 섞이지 않게)
      enqueue(room.code, async () => {
        deadMessages.delete(room.code);
        deadChannels.delete(room.code);
      });
    } catch (error) {
      addError(ERROR_TYPE, `방 ${room.code}: ${errorMessage(error)}`);
    }
  });
}
