// Hit, Stay 화면이 받는 서버 타입을 그대로 옮긴 것.
// 서버 타입(src/games/room-view.ts, src/games/limit/view.ts, src/games/limit/engine.ts,
// src/games/limit/config.ts, src/games/rooms.ts, src/games/membership.ts)을 바꾸면 여기도 같이 바꾼다.

/** src/games/limit/config.ts */
/** 연속 시간 초과가 이 횟수가 되면 자동 기권. 서버 LIMIT_CONFIG.autoForfeitTimeouts 와 같게 둔다 (안내 문구용) */
export const AUTO_FORFEIT_TIMEOUTS = 3
/** 처음 받는 칩. 서버 LIMIT_CONFIG.startingChips 와 같게 둔다 (안내 문구용) */
export const STARTING_CHIPS = 30
/** 한계 숫자의 범위. 서버 LIMIT_CONFIG.limitMin / limitMax 와 같게 둔다 (안내 문구용) */
export const LIMIT_MIN = 5
export const LIMIT_MAX = 12
/** 아무도 없는 방을 끝내기까지의 시간(ms). 서버 LIMIT_CONFIG.emptyRoomMs 와 같게 둔다 (안내 문구용) */
export const EMPTY_ROOM_MS = 300_000
/** 단계별 제한 시간(ms). 서버 LIMIT_CONFIG.revealMs / betMs / hitStayMs / showdownMs 와 같게 둔다 (남은 시간 링·막대의 비율용) */
export const REVEAL_MS = 20_000
export const BET_MS = 45_000
export const HIT_STAY_MS = 45_000
export const SHOWDOWN_MS = 6_000

export type Card = -1 | 1 | 2 | 3 | 4 | 5 | 6 | 7

/** src/games/limit/engine.ts */
export type Phase = 'reveal' | 'bet1' | 'hitstay' | 'bet2' | 'showdown' | 'finished'

export interface ShowdownResult {
  reason: 'showdown' | 'all_folded'
  winners: string[]
  payouts: Record<string, number>
  /** all_folded면 null */
  totals: Record<string, number> | null
  busted: string[]
}

export interface RankEntry {
  playerId: string
  rank: number
}

export type LogKind =
  | 'reveal'
  | 'check'
  | 'call'
  | 'raise'
  | 'fold'
  | 'hit'
  | 'stay'
  | 'forfeit'
  | 'timeout'
  | 'win'
  | 'eliminated'

export interface LogEntry {
  round: number
  playerId: string | null
  kind: LogKind
  /** raise = 이번 라운드 누적 총액, call = 이번에 추가로 낸 칩, win = 받은 칩 */
  amount?: number
  card?: Card
  /** forfeit 기록에만: 연속 시간 초과로 자동 기권했으면 true */
  auto?: boolean
}

export interface LegalActions {
  reveal: boolean
  call: boolean
  callAmount: number
  raise: { min: number; max: number } | null
  fold: boolean
  hit: boolean
  stay: boolean
}

/** src/games/limit/view.ts */
export interface SeatView {
  id: string
  chips: number
  contributed: number
  folded: boolean
  stayed: boolean
  eliminated: boolean
  forfeited: boolean
  /** 연속 시간 초과 횟수 (직접 행동하면 0으로 돌아간다) */
  timeoutStreak: number
  /** reveal 단계에서 골랐는지 */
  chosen: boolean
  /** reveal 단계가 끝난 뒤에만 값 */
  revealed: Card | null
  hits: Card[]
  /** 처음 3장 + hits.length (자리를 비운 탈락자는 0) */
  cardCount: number
  /** 본인이거나, 승부(reason "showdown")에 참여한 사람(showdown.totals에 있는 사람)만 */
  hand: Card[] | null
}

export interface LimitView {
  phase: Phase
  round: number
  ante: number
  limit: number
  pot: number
  deckCount: number
  highest: number
  cap: number
  dealerId: string
  turnId: string | null
  /** 엔진 version 그대로. 화면은 이보다 작은 번호의 갱신을 버린다 */
  version: number
  seats: SeatView[]
  /** 관전자는 null, 탈락자는 hand []. chosenIndex는 본인이 reveal에서 고른 카드 위치 (안 골랐으면 null) */
  me: { id: string; hand: Card[]; total: number; legal: LegalActions; chosenIndex: number | null } | null
  showdown: ShowdownResult | null
  ranking: RankEntry[] | null
  log: LogEntry[]
}

/** src/games/membership.ts */
export interface MemberProfile {
  userId: string
  displayName: string
  avatarUrl: string | null
}

/** src/games/rooms.ts */
/** 자리 하나: 프로필 + 대기실 준비 여부 (방장은 준비하지 않으므로 늘 false) */
export interface RoomSeat extends MemberProfile {
  ready: boolean
}

export type RoomStatus = 'lobby' | 'playing' | 'finished' | 'aborted' | 'closed'

export type RoomOutcome =
  | { kind: 'finished'; ranking: RankEntry[] }
  | { kind: 'aborted'; reason: 'host' | 'abandoned' | 'error' }
  | { kind: 'closed'; reason: 'abandoned' | 'host_left' }

/** src/games/room-view.ts */
export interface RoomView {
  code: string
  status: RoomStatus
  hostId: string
  seats: RoomSeat[]
  deadline: number | null
  outcome: RoomOutcome | null
  me: { userId: string; isHost: boolean; seated: boolean }
  game: LimitView | null
}
