// 프로세스에 하나뿐인 게임 방 관리자와 멤버 확인 함수. 봇 클라이언트 연결은 bot/client.ts의 ready에서 한다.
import type { MemberLookup } from "./membership";
import { RoomManager } from "./rooms";

export const limitRooms = new RoomManager();
// 실시간 갱신 연결마다 "change"·"end" 리스너가 붙으므로 기본 상한(10) 경고를 끈다
limitRooms.setMaxListeners(0);

let memberLookup: MemberLookup | null = null;

/** 봇이 준비되면 실제 디스코드 멤버 확인 함수를 넣는다. */
export function setMemberLookup(lookup: MemberLookup): void {
  memberLookup = lookup;
}

/** 설정 전이거나 확인이 실패하면 항상 null (들여보내지 않는다). */
export const lookupMember: MemberLookup = async (guildId, userId) => {
  if (!memberLookup) return null;
  try {
    return await memberLookup(guildId, userId);
  } catch {
    return null;
  }
};
