// 보는 사람 기준의 방 상태. 브라우저로 나가는 방 정보는 이 뷰뿐이다.
import { toView, type LimitView } from "./limit/view";
import type { MemberProfile } from "./membership";
import type { Room, RoomOutcome, RoomStatus } from "./rooms";

export interface RoomView {
  code: string;
  status: RoomStatus;
  hostId: string;
  seats: MemberProfile[];
  deadline: number | null;
  outcome: RoomOutcome | null;
  me: { userId: string; isHost: boolean; seated: boolean };
  game: LimitView | null;
}

/** 앉은 사람에게만 자기 패가 들어간다. 관전자(방장 포함)는 toView(…, null)로 가린다. */
export function toRoomView(room: Room, viewerId: string): RoomView {
  const seated = room.seats.some(seat => seat.userId === viewerId);
  return {
    code: room.code,
    status: room.status,
    hostId: room.hostId,
    seats: room.seats.map(seat => ({ ...seat })),
    deadline: room.deadline,
    outcome: structuredClone(room.outcome),
    me: { userId: viewerId, isHost: room.hostId === viewerId, seated },
    game: room.game ? toView(room.game, seated ? viewerId : null) : null,
  };
}
