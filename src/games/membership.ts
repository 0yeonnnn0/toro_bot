// 게임 방에 들어오려는 사람이 방을 만든 디스코드 서버의 멤버인지 봇이 직접 확인한다.
import type { Client } from "discord.js";

/** 프로필 사진 크기(px) */
const AVATAR_SIZE = 128;

export interface MemberProfile {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
}

/** 서버 멤버면 프로필, 아니면(또는 확인 실패) null. */
export type MemberLookup = (guildId: string, userId: string) => Promise<MemberProfile | null>;

/**
 * 봇이 들어가 있는 서버에서 멤버를 찾는다.
 * 봇이 그 서버에 없거나, 멤버가 아니거나, 디스코드 호출이 실패하면 모두 null (들여보내지 않는다).
 */
export function createDiscordMemberLookup(client: Client): MemberLookup {
  return async (guildId, userId) => {
    try {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return null;
      const member = await guild.members.fetch(userId);
      return {
        userId: member.id,
        displayName: member.displayName,
        avatarUrl: member.displayAvatarURL({ size: AVATAR_SIZE }),
      };
    } catch {
      return null;
    }
  };
}
