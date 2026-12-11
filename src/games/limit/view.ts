// 보는 사람별로 가린 Hit, Stay 상태. 브라우저로 나가는 것은 이 뷰뿐이다.
// 덱 순서와 다른 사람의 비공개 카드는 어떤 경우에도 넣지 않는다 (설계 2장 반목표).
import type { Card } from "./config";
import {
  bettingCap,
  handTotal,
  legalActions,
  type GameState,
  type LegalActions,
  type LogEntry,
  type Phase,
  type PlayerState,
  type RankEntry,
  type ShowdownResult,
} from "./engine";

export interface SeatView {
  id: string;
  chips: number;
  contributed: number;
  folded: boolean;
  stayed: boolean;
  eliminated: boolean;
  forfeited: boolean;
  /** 자기 행동 없이 시간 초과로 처리된 연속 횟수 (공개 정보, config.autoForfeitTimeouts에 닿으면 자동 기권) */
  timeoutStreak: number;
  /** reveal 단계에서 골랐는지 */
  chosen: boolean;
  /** reveal 단계가 끝난 뒤에만 값 */
  revealed: Card | null;
  hits: Card[];
  /** 처음 3장 + hits.length (자리를 비운 탈락자는 0) */
  cardCount: number;
  /** 본인이거나, 승부(reason "showdown")에 참여한 사람(showdown.totals에 있는 사람)만 */
  hand: Card[] | null;
}

export interface LimitView {
  phase: Phase;
  round: number;
  ante: number;
  limit: number;
  pot: number;
  deckCount: number;
  highest: number;
  cap: number;
  dealerId: string;
  turnId: string | null;
  /** 엔진 version 그대로. 화면은 이보다 작은 번호의 갱신을 버린다 */
  version: number;
  seats: SeatView[];
  /** 관전자는 null, 탈락자는 hand []. chosenIndex는 본인이 reveal에서 고른 카드 위치 (안 골랐으면 null) */
  me: { id: string; hand: Card[]; total: number; legal: LegalActions; chosenIndex: number | null } | null;
  showdown: ShowdownResult | null;
  ranking: RankEntry[] | null;
  log: LogEntry[];
}

/** 탈락자에게 주는 빈 행동 목록 */
const NO_LEGAL_ACTIONS: LegalActions = {
  reveal: false,
  call: false,
  callAmount: 0,
  raise: null,
  fold: false,
  hit: false,
  stay: false,
};

/**
 * 승부로 손패가 모두에게 열린 사람인가.
 * 카드 비교 승부(reason "showdown")에 참여한 사람(totals에 있는 사람)만. 끝난 판은 남겨 둔 마지막 승부로 판단한다.
 * totals에는 승부 시점에 남아 있던 사람만 들어가고 그 손패는 이미 모두에게 열렸으므로,
 * 그 뒤 승부 화면에서 기권해도 계속 연다 (포기한 사람은 totals에 없다).
 */
function isOpenedAtShowdown(state: GameState, player: PlayerState): boolean {
  if (state.phase !== "showdown" && state.phase !== "finished") return false;
  const result = state.showdown;
  if (result === null || result.reason !== "showdown" || result.totals === null) return false;
  return player.id in result.totals;
}

/** 한 자리를 보는 사람 기준으로 가린다. */
function toSeatView(state: GameState, player: PlayerState, viewerId: string | null): SeatView {
  const opened = isOpenedAtShowdown(state, player);
  const ownCards = player.id === viewerId && !player.eliminated;
  // 탈락자는 (승부로 열린 경우가 아니면) 테이블에 카드가 없는 것으로 그린다
  const atTable = !player.eliminated || opened;
  const inReveal = state.phase === "reveal";
  const revealed =
    atTable && !inReveal && player.revealIndex !== null ? (player.hand[player.revealIndex] ?? null) : null;

  return {
    id: player.id,
    chips: player.chips,
    contributed: player.contributed,
    folded: player.folded,
    stayed: player.stayed,
    eliminated: player.eliminated,
    forfeited: player.forfeited,
    timeoutStreak: player.timeoutStreak,
    chosen: inReveal && !player.eliminated && !state.pending.includes(player.id),
    revealed,
    hits: atTable ? [...player.hits] : [],
    cardCount: atTable ? player.hand.length + player.hits.length : 0,
    hand: ownCards || opened ? [...player.hand] : null,
  };
}

/** 보는 사람 본인의 정보. 관전자(판에 없는 사람 포함)는 null. */
function toMeView(state: GameState, viewerId: string | null): LimitView["me"] {
  if (viewerId === null) return null;
  const player = state.players.find(p => p.id === viewerId);
  if (player === undefined) return null;
  if (player.eliminated) {
    return { id: player.id, hand: [], total: 0, legal: { ...NO_LEGAL_ACTIONS }, chosenIndex: null };
  }
  return {
    id: player.id,
    hand: [...player.hand],
    total: handTotal(player),
    legal: legalActions(state, player.id),
    // 본인에게만 보낸다. 다른 자리의 고른 위치는 어디에도 넣지 않는다
    chosenIndex: player.revealIndex,
  };
}

/** 보는 사람(viewerId, 관전자는 null)에게 보낼 가려진 상태. 덱은 장수만 보낸다. */
export function toView(state: GameState, viewerId: string | null): LimitView {
  return {
    phase: state.phase,
    round: state.round,
    ante: state.ante,
    limit: state.limit,
    pot: state.pot,
    deckCount: state.deck.length,
    highest: state.highest,
    cap: bettingCap(state),
    dealerId: state.players[state.dealer].id,
    turnId: state.turn === null ? null : state.players[state.turn].id,
    version: state.version,
    seats: state.players.map(p => toSeatView(state, p, viewerId)),
    me: toMeView(state, viewerId),
    showdown: structuredClone(state.showdown),
    ranking: structuredClone(state.ranking),
    // 로그는 공개된 사실만 담는다 (reveal 카드는 전원이 고른 뒤에만 남는다)
    log: structuredClone(state.log),
  };
}
