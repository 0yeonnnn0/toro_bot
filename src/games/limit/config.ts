// Hit, Stay 게임의 조정 가능한 숫자는 모두 여기에 둔다. 엔진·방 코드에 숫자를 직접 쓰지 않는다.

export type Card = -1 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface LimitConfig {
  startingChips: number;
  minPlayers: number;
  maxPlayers: number;
  anteBase: number;
  anteStepRounds: number;
  anteIncrement: number;
  limitMin: number;
  limitMax: number;
  revealMs: number;
  betMs: number;
  hitStayMs: number;
  showdownMs: number;
  emptyRoomMs: number;
  /** 상태 조회(GET, SSE가 안 될 때 2초 간격 조회)를 한 뒤 이 시간 동안은 접속 중으로 친다 */
  presenceTouchMs: number;
  sweepIntervalMs: number;
  /** 끝난 방의 결과 화면을 보여 줄 시간 */
  endedRoomTtlMs: number;
  logLimit: number;
  /** 같은 사람이 자기 행동 없이 시간 초과로 처리된 횟수가 이만큼 연속이면 자동 기권 */
  autoForfeitTimeouts: number;
}

export const LIMIT_CONFIG: LimitConfig = {
  startingChips: 30,
  minPlayers: 2,
  maxPlayers: 5,
  anteBase: 1,
  anteStepRounds: 10,
  anteIncrement: 1,
  limitMin: 5,
  limitMax: 12,
  revealMs: 20_000,
  betMs: 45_000,
  hitStayMs: 45_000,
  showdownMs: 6_000,
  emptyRoomMs: 300_000,
  presenceTouchMs: 10_000,
  sweepIntervalMs: 15_000,
  endedRoomTtlMs: 600_000,
  logLimit: 50,
  autoForfeitTimeouts: 3,
};

/** 덱 구성: [카드, 장수]. 합계 35장. */
export const DECK_COMPOSITION: ReadonlyArray<readonly [Card, number]> = [
  [7, 1],
  [6, 2],
  [5, 3],
  [4, 4],
  [3, 5],
  [2, 6],
  [1, 7],
  [-1, 7],
];

/** 한 사람이 처음 받는 카드 수 (규칙 고정값) */
export const HAND_SIZE = 3;
