// Hit, Stay 규칙 엔진. 순수 함수로 상태와 행동을 받아 새 상태를 돌려준다 (입력은 바꾸지 않는다).
// 상태는 structuredClone으로 복사하므로 순수 데이터만 넣는다 (함수·Set 금지).
import crypto from "crypto";
import { DECK_COMPOSITION, HAND_SIZE, LIMIT_CONFIG, type Card, type LimitConfig } from "./config";

export type Rng = () => number; // [0, 1)

export type Phase = "reveal" | "bet1" | "hitstay" | "bet2" | "showdown" | "finished";

export interface PlayerState {
  id: string;
  /** 아직 내지 않은 칩 */
  chips: number;
  /** 이번 라운드에 낸 누적 칩 (기본 베팅 포함) */
  contributed: number;
  /** 처음 받은 3장 */
  hand: Card[];
  revealIndex: number | null;
  /** 히트로 받은 카드 (공개) */
  hits: Card[];
  folded: boolean;
  stayed: boolean;
  eliminated: boolean;
  eliminationOrder: number | null;
  forfeited: boolean;
  /** 자기 행동 없이 시간 초과로 대신 처리된 연속 횟수. 본인이 행동하면 0, 라운드가 바뀌어도 유지 */
  timeoutStreak: number;
}

/** hands: 생존자 자리 순서, deck[0] = 다음 히트 카드 */
export interface RoundSetup {
  limit: number;
  hands: Card[][];
  deck: Card[];
}

export type DealFn = (round: number, aliveCount: number, rng: Rng) => RoundSetup;

export interface EngineContext {
  rng: Rng;
  deal: DealFn;
}

export interface ShowdownResult {
  reason: "showdown" | "all_folded";
  winners: string[];
  payouts: Record<string, number>;
  /** all_folded면 null */
  totals: Record<string, number> | null;
  busted: string[];
}

export interface RankEntry {
  playerId: string;
  rank: number;
}

export type LogKind =
  | "reveal"
  | "check"
  | "call"
  | "raise"
  | "fold"
  | "hit"
  | "stay"
  | "forfeit"
  | "timeout"
  | "win"
  | "eliminated";

export interface LogEntry {
  round: number;
  playerId: string | null;
  kind: LogKind;
  /** raise = 이번 라운드 누적 총액, call = 이번에 추가로 낸 칩, win = 받은 칩 */
  amount?: number;
  card?: Card;
  /** forfeit에만: 연속 시간 초과로 엔진이 대신 기권시켰으면 true (본인의 기권에는 없다) */
  auto?: boolean;
}

export interface GameState {
  config: LimitConfig;
  round: number;
  /** 이번 라운드에 실제로 낸 기본 베팅 */
  ante: number;
  limit: number;
  deck: Card[];
  /** 자리 순서 */
  players: PlayerState[];
  /** 선, players 인덱스 */
  dealer: number;
  phase: Phase;
  /** players 인덱스, reveal/showdown/finished에서는 null */
  turn: number | null;
  /** reveal: 아직 안 고른 id / 베팅: 아직 응답해야 하는 id */
  pending: string[];
  /** 이번 라운드 최고 누적 베팅 */
  highest: number;
  pot: number;
  showdown: ShowdownResult | null;
  ranking: RankEntry[] | null;
  nextEliminationOrder: number;
  /** createGame에서 0, applyAction이 성공할 때마다 +1. 방 타이머가 마감이 낡았는지 가리는 데 쓴다 */
  version: number;
  /** 최근 config.logLimit개 */
  log: LogEntry[];
}

export type Action =
  | { type: "reveal"; playerId: string; cardIndex: number }
  | { type: "call"; playerId: string }
  | { type: "raise"; playerId: string; total: number }
  | { type: "fold"; playerId: string }
  | { type: "hit"; playerId: string }
  | { type: "stay"; playerId: string }
  | { type: "forfeit"; playerId: string }
  | { type: "timeout" }
  | { type: "advance" };

export type EngineErrorCode =
  | "unknown_player"
  | "wrong_phase"
  | "not_your_turn"
  | "invalid_amount"
  | "invalid_card"
  | "already_acted"
  | "game_over";

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode) {
    super(code);
    this.name = "EngineError";
    this.code = code;
  }
}

export interface LegalActions {
  reveal: boolean;
  call: boolean;
  callAmount: number;
  raise: { min: number; max: number } | null;
  fold: boolean;
  hit: boolean;
  stay: boolean;
}

/** crypto 기반 기본 rng의 분모 */
const RNG_RESOLUTION = 2 ** 31;

/** 35장을 Fisher–Yates로 섞는다. */
export function shuffledDeck(rng: Rng): Card[] {
  const deck: Card[] = [];
  for (const [card, count] of DECK_COMPOSITION) {
    for (let i = 0; i < count; i++) deck.push(card);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** min..max 정수를 균등하게 뽑는다. */
function randomInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

/**
 * 새 덱을 섞고 생존자에게 3장씩 나눈다. 한계는 limitMin..limitMax 균등.
 * 한계 범위는 기본으로 LIMIT_CONFIG를 쓴다 (DealFn 모양을 지키려고 범위는 생략 가능한 인자로 둔다).
 */
export function defaultDeal(
  _round: number,
  aliveCount: number,
  rng: Rng,
  limitMin: number = LIMIT_CONFIG.limitMin,
  limitMax: number = LIMIT_CONFIG.limitMax,
): RoundSetup {
  const limit = randomInt(rng, limitMin, limitMax);
  const deck = shuffledDeck(rng);
  const hands: Card[][] = [];
  for (let i = 0; i < aliveCount; i++) hands.push(deck.splice(0, HAND_SIZE));
  return { limit, hands, deck };
}

/** 실제 게임에서 쓰는 컨텍스트. rng 기본값은 crypto.randomInt 기반, 한계 범위는 config의 limitMin..limitMax. */
export function defaultContext(
  rng: Rng = () => crypto.randomInt(0, RNG_RESOLUTION) / RNG_RESOLUTION,
  config: LimitConfig = LIMIT_CONFIG,
): EngineContext {
  return {
    rng,
    deal: (round, aliveCount, dealRng) => defaultDeal(round, aliveCount, dealRng, config.limitMin, config.limitMax),
  };
}

/** 라운드별 기본 베팅. anteStepRounds 라운드가 끝날 때마다 anteIncrement씩 오른다. */
export function anteForRound(round: number, config: LimitConfig): number {
  return config.anteBase + Math.floor((round - 1) / config.anteStepRounds) * config.anteIncrement;
}

/**
 * 1라운드 시작 상태(reveal)를 만든다. dealer를 주지 않으면 ctx.rng로 무작위.
 * 인원·중복 id·chips 길이·dealer 범위가 맞지 않으면 일반 Error를 던진다 (호출 코드의 잘못이지 플레이어 행동이 아니다).
 */
export function createGame(
  playerIds: string[],
  config: LimitConfig,
  ctx: EngineContext,
  options?: { chips?: number[]; dealer?: number },
): GameState {
  if (playerIds.length < config.minPlayers || playerIds.length > config.maxPlayers) {
    throw new Error(`인원은 ${config.minPlayers}~${config.maxPlayers}명이어야 한다 (받은 값 ${playerIds.length})`);
  }
  if (new Set(playerIds).size !== playerIds.length) throw new Error("플레이어 id가 중복된다");
  if (options?.chips !== undefined && options.chips.length !== playerIds.length) {
    throw new Error("chips 길이가 인원과 다르다");
  }
  if (options?.chips?.some(c => !Number.isInteger(c) || c <= 0)) {
    throw new Error(`chips는 모두 양의 정수여야 한다 (받은 값 ${options.chips.join(", ")})`);
  }
  if (
    options?.dealer !== undefined &&
    (!Number.isInteger(options.dealer) || options.dealer < 0 || options.dealer >= playerIds.length)
  ) {
    throw new Error(`dealer가 범위를 벗어났다 (받은 값 ${options.dealer})`);
  }
  const players: PlayerState[] = playerIds.map((id, i) => ({
    id,
    chips: options?.chips?.[i] ?? config.startingChips,
    contributed: 0,
    hand: [],
    revealIndex: null,
    hits: [],
    folded: false,
    stayed: false,
    eliminated: false,
    eliminationOrder: null,
    forfeited: false,
    timeoutStreak: 0,
  }));
  const dealer = options?.dealer ?? Math.floor(ctx.rng() * players.length);
  const state: GameState = {
    config,
    round: 0,
    ante: 0,
    limit: 0,
    deck: [],
    players,
    dealer,
    phase: "reveal",
    turn: null,
    pending: [],
    highest: 0,
    pot: 0,
    showdown: null,
    ranking: null,
    nextEliminationOrder: 1,
    version: 0,
    log: [],
  };
  startRound(state, 1, ctx);
  return state;
}

/**
 * state를 직접 고쳐 새 라운드를 시작한다 (기본 베팅, 새 딜, reveal 단계).
 * 생존자 중 가장 적은 칩이 기본 베팅보다 적으면 모두 그만큼만 낸다.
 */
function startRound(state: GameState, round: number, ctx: EngineContext): void {
  const alive = state.players.filter(p => !p.eliminated);
  const setup = ctx.deal(round, alive.length, ctx.rng);
  const ante = Math.min(anteForRound(round, state.config), ...alive.map(p => p.chips));

  for (const player of state.players) {
    player.contributed = 0;
    player.hand = [];
    player.revealIndex = null;
    player.hits = [];
    player.folded = false;
    player.stayed = false;
  }
  alive.forEach((player, i) => {
    player.chips -= ante;
    player.contributed = ante;
    player.hand = setup.hands[i];
  });

  state.round = round;
  state.ante = ante;
  state.limit = setup.limit;
  state.deck = setup.deck;
  state.phase = "reveal";
  state.turn = null;
  state.pending = alive.map(p => p.id);
  state.highest = ante;
  state.pot = ante * alive.length;
  state.showdown = null;
}

/** 로그를 남기고 최근 logLimit개만 유지한다. */
function pushLog(state: GameState, entry: Omit<LogEntry, "round">): void {
  state.log.push({ round: state.round, ...entry });
  if (state.log.length > state.config.logLimit) state.log.splice(0, state.log.length - state.config.logLimit);
}

function findPlayerIndex(state: GameState, playerId: string): number {
  const index = state.players.findIndex(p => p.id === playerId);
  if (index < 0) throw new EngineError("unknown_player");
  return index;
}

/** 이번 단계에서 베팅할 수 있는 사람: 포기·탈락하지 않았고 남은 칩이 있다. */
function canBet(player: PlayerState): boolean {
  return !player.folded && !player.eliminated && player.chips > 0;
}

/** 선부터 자리 순서로 players 인덱스를 돌려준다. */
function seatsFromDealer(state: GameState): number[] {
  const count = state.players.length;
  return Array.from({ length: count }, (_, i) => (state.dealer + i) % count);
}

/** 아직 이번 라운드에 남아 있는 사람: 포기·탈락하지 않았다. */
function inHand(player: PlayerState): boolean {
  return !player.folded && !player.eliminated;
}

/** pending[0]을 차례로 둔다. pending은 항상 행동할 순서대로 유지한다. */
function syncTurn(state: GameState): void {
  const nextId = state.pending[0];
  state.turn = nextId === undefined ? null : findPlayerIndex(state, nextId);
}

/**
 * 베팅 단계를 시작한다. 차례는 선부터 자리 순서.
 * 남은 사람이 모두 최고액에 맞춰져 있고 상한에 이미 닿아 더 올릴 수 없으면 단계를 건너뛴다 (설계 4장 5번 ★).
 */
function startBetting(state: GameState, phase: "bet1" | "bet2"): void {
  const order = seatsFromDealer(state).filter(i => canBet(state.players[i]));
  state.phase = phase;
  state.pending = order.map(i => state.players[i].id);
  syncTurn(state);

  const allMatched = state.players.filter(inHand).every(p => p.contributed === state.highest);
  if (state.pending.length === 0 || (allMatched && bettingCap(state) <= state.highest)) endBetting(state);
}

/** 베팅 단계를 끝낸다. bet1 → 히트/스테이, bet2 → 승부. */
function endBetting(state: GameState): void {
  state.pending = [];
  state.turn = null;
  if (state.phase === "bet1") {
    startHitStay(state);
    return;
  }
  settleRound(state);
}

/** 히트/스테이 차례가 올 수 있는 사람: 포기·탈락하지 않았고 스테이하지 않았다. */
function canHit(player: PlayerState): boolean {
  return inHand(player) && !player.stayed;
}

/**
 * 히트/스테이 단계를 시작한다. 차례는 선부터 자리 순서로 포기하지 않았고 스테이하지 않은 첫 사람.
 * 덱이 비었거나 차례를 받을 사람이 없으면 곧바로 2차 베팅으로 간다.
 */
function startHitStay(state: GameState): void {
  const first = seatsFromDealer(state).find(i => canHit(state.players[i]));
  state.phase = "hitstay";
  state.pending = [];
  state.turn = first ?? null;
  if (first === undefined || state.deck.length === 0) endHitStay(state);
}

/** 히트/스테이를 끝내고 2차 베팅으로 간다. */
function endHitStay(state: GameState): void {
  state.turn = null;
  startBetting(state, "bet2");
}

/** from 다음 자리부터 한 바퀴(자기 자신 포함) 돌며 히트/스테이 차례를 받을 첫 사람. 없으면 null. */
function nextHitStayTurn(state: GameState, from: number): number | null {
  const count = state.players.length;
  for (let step = 1; step <= count; step++) {
    const index = (from + step) % count;
    if (canHit(state.players[index])) return index;
  }
  return null;
}

/** 히트/스테이 행동의 공통 검사: 히트/스테이 단계이고 그 사람 차례여야 한다. */
function hitStayPlayer(state: GameState, playerId: string): number {
  const index = findPlayerIndex(state, playerId);
  if (state.phase !== "hitstay") throw new EngineError("wrong_phase");
  if (state.turn !== index) throw new EngineError("not_your_turn");
  return index;
}

/** 히트: 덱 맨 위 카드를 공개로 받는다. 한계를 넘어도 계속 받을 수 있다 (설계 4장 6번 ★). 덱이 비면 단계 종료. */
function applyHit(state: GameState, playerId: string): void {
  const index = hitStayPlayer(state, playerId);
  const card = state.deck.shift();
  // hitstay 단계는 덱이 남아 있을 때만 유지되므로 여기 오면 상태가 깨진 것이다
  if (card === undefined) throw new Error("히트/스테이 단계인데 덱이 비어 있다");
  state.players[index].hits.push(card);
  pushLog(state, { playerId, kind: "hit", card });

  const next = nextHitStayTurn(state, index);
  if (state.deck.length === 0 || next === null) {
    endHitStay(state);
    return;
  }
  state.turn = next;
}

/** 스테이: 이번 라운드에는 더 차례가 오지 않는다. 모두 스테이하면 단계 종료. */
function applyStay(state: GameState, playerId: string): void {
  const index = hitStayPlayer(state, playerId);
  state.players[index].stayed = true;
  pushLog(state, { playerId, kind: "stay" });

  const next = nextHitStayTurn(state, index);
  if (next === null) {
    endHitStay(state);
    return;
  }
  state.turn = next;
}

/**
 * 라운드를 정산한다. 포기하지 않은 사람이 1명이면 카드 공개 없이 팟을 준다 (all_folded).
 * 여럿이면 카드를 비교하는 승부.
 */
function settleRound(state: GameState): void {
  const remaining = state.players.filter(inHand);
  if (remaining.length === 1) {
    awardAllFolded(state, remaining[0]);
    return;
  }
  settleShowdown(state, remaining);
}

/**
 * 카드 비교 승부 (설계 4장 8번). 한계를 넘으면 최하위, 넘지 않은 사람 중 합이 크고 카드가 많은 사람이 이긴다.
 * 전원 초과면 남은 전원이 공동 승리. 공동이면 팟을 똑같이 나누고 남는 칩은 선부터 자리 순서로 1칩씩.
 * winners·busted는 자리 순서. 지급한 칩은 팟에서 빠진다.
 */
function settleShowdown(state: GameState, remaining: PlayerState[]): void {
  const totals: Record<string, number> = {};
  for (const player of remaining) totals[player.id] = handTotal(player);
  const busted = remaining.filter(p => totals[p.id] > state.limit);
  const safe = remaining.filter(p => totals[p.id] <= state.limit);

  let winners = remaining;
  if (safe.length > 0) {
    const bestTotal = Math.max(...safe.map(p => totals[p.id]));
    const top = safe.filter(p => totals[p.id] === bestTotal);
    const bestCards = Math.max(...top.map(p => p.hand.length + p.hits.length));
    winners = top.filter(p => p.hand.length + p.hits.length === bestCards);
  }

  const share = Math.floor(state.pot / winners.length);
  let remainder = state.pot % winners.length;
  const payouts: Record<string, number> = {};
  for (const index of seatsFromDealer(state)) {
    const player = state.players[index];
    if (!winners.includes(player)) continue;
    const amount = share + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    payouts[player.id] = amount;
  }
  for (const player of winners) {
    player.chips += payouts[player.id];
    pushLog(state, { playerId: player.id, kind: "win", amount: payouts[player.id] });
  }

  state.pot = 0;
  state.phase = "showdown";
  state.turn = null;
  state.pending = [];
  state.showdown = {
    reason: "showdown",
    winners: winners.map(p => p.id),
    payouts,
    totals,
    busted: busted.map(p => p.id),
  };
}

/** from 다음 자리부터 첫 생존자. */
function nextAliveSeat(state: GameState, from: number): number {
  const count = state.players.length;
  for (let step = 1; step <= count; step++) {
    const index = (from + step) % count;
    if (!state.players[index].eliminated) return index;
  }
  return from;
}

/**
 * 순위: 생존자가 1위, 탈락자는 늦게 탈락한(eliminationOrder가 큰) 순. 같은 값은 같은 순위 (1, 2, 2, 4 방식).
 * 같은 순위끼리는 자리 순서.
 */
function computeRanking(state: GameState): RankEntry[] {
  const score = (p: PlayerState): number => (p.eliminated ? (p.eliminationOrder ?? 0) : state.nextEliminationOrder);
  const entries = state.players.map(p => ({
    playerId: p.id,
    rank: 1 + state.players.filter(q => score(q) > score(p)).length,
  }));
  return entries.sort((a, b) => a.rank - b.rank);
}

/** 판을 끝낸다. 마지막 승부 결과(showdown)는 결과 화면용으로 남겨 둔다. */
function finishGame(state: GameState): void {
  state.phase = "finished";
  state.turn = null;
  state.pending = [];
  state.ranking = computeRanking(state);
}

/**
 * 승부 화면 이후 진행. 칩 0인 생존자를 한꺼번에 탈락시키고(같은 eliminationOrder),
 * 생존자가 1명 이하면 판을 끝내고, 아니면 이전 선 다음 자리의 첫 생존자를 선으로 다음 라운드를 시작한다.
 */
function applyAdvance(state: GameState, ctx: EngineContext): void {
  if (state.phase !== "showdown") throw new EngineError("wrong_phase");

  eliminateBroke(state);
  if (state.players.filter(p => !p.eliminated).length <= 1) {
    finishGame(state);
    return;
  }
  state.dealer = nextAliveSeat(state, state.dealer);
  startRound(state, state.round + 1, ctx);
}

/** 칩 0인 생존자를 한꺼번에 탈락시킨다 (같은 eliminationOrder, 설계 4장 "라운드 정산 후 칩이 0개면 탈락"). */
function eliminateBroke(state: GameState): void {
  const broke = state.players.filter(p => !p.eliminated && p.chips === 0);
  for (const player of broke) {
    player.eliminated = true;
    player.eliminationOrder = state.nextEliminationOrder;
    pushLog(state, { playerId: player.id, kind: "eliminated" });
  }
  if (broke.length > 0) state.nextEliminationOrder += 1;
}

/** 혼자 남은 사람에게 팟을 주고 승부 단계로 간다. 지급한 칩은 팟에서 빠진다. */
function awardAllFolded(state: GameState, winner: PlayerState): void {
  const amount = state.pot;
  winner.chips += amount;
  state.pot = 0;
  state.phase = "showdown";
  state.turn = null;
  state.pending = [];
  state.showdown = { reason: "all_folded", winners: [winner.id], payouts: { [winner.id]: amount }, totals: null, busted: [] };
  pushLog(state, { playerId: winner.id, kind: "win", amount });
}

/** 베팅 행동의 공통 검사: 베팅 단계이고 그 사람 차례여야 한다. */
function bettingPlayer(state: GameState, playerId: string): PlayerState {
  const index = findPlayerIndex(state, playerId);
  if (state.phase !== "bet1" && state.phase !== "bet2") throw new EngineError("wrong_phase");
  if (state.turn !== index) throw new EngineError("not_your_turn");
  return state.players[index];
}

/** 응답을 마친 사람을 pending에서 빼고 다음 차례로 넘긴다. 비면 단계 종료. */
function finishBettingTurn(state: GameState, playerId: string): void {
  state.pending = state.pending.filter(id => id !== playerId);
  syncTurn(state);
  if (state.pending.length === 0) endBetting(state);
}

/** 콜: 최고액까지 맞춘다. 더 낼 것이 없으면 체크. */
function applyCall(state: GameState, playerId: string): void {
  const player = bettingPlayer(state, playerId);
  const amount = state.highest - player.contributed;
  if (amount > 0) {
    player.chips -= amount;
    player.contributed += amount;
    state.pot += amount;
    pushLog(state, { playerId, kind: "call", amount });
  } else {
    pushLog(state, { playerId, kind: "check" });
  }
  finishBettingTurn(state, playerId);
}

/** 레이즈: total은 이번 라운드 누적 총액. highest + 1 이상 상한 이하의 정수. */
function applyRaise(state: GameState, playerId: string, total: number): void {
  const player = bettingPlayer(state, playerId);
  if (!Number.isInteger(total) || total < state.highest + 1 || total > bettingCap(state)) {
    throw new EngineError("invalid_amount");
  }
  const amount = total - player.contributed;
  player.chips -= amount;
  player.contributed = total;
  state.pot += amount;
  state.highest = total;
  pushLog(state, { playerId, kind: "raise", amount: total });

  // 레이즈한 사람 다음 자리부터, 행동할 수 있는 나머지 전원이 다시 응답해야 한다
  const count = state.players.length;
  const raiser = findPlayerIndex(state, playerId);
  const order = Array.from({ length: count - 1 }, (_, i) => (raiser + 1 + i) % count);
  state.pending = order.filter(i => canBet(state.players[i])).map(i => state.players[i].id);
  syncTurn(state);
  if (state.pending.length === 0) endBetting(state);
}

/** 포기: 낸 칩은 팟에 남는다. 한 명만 남으면 즉시 정산. */
function applyFold(state: GameState, playerId: string): void {
  const player = bettingPlayer(state, playerId);
  player.folded = true;
  pushLog(state, { playerId, kind: "fold" });
  if (state.players.filter(inHand).length === 1) {
    state.pending = [];
    state.turn = null;
    settleRound(state);
    return;
  }
  finishBettingTurn(state, playerId);
}

function applyReveal(state: GameState, playerId: string, cardIndex: number): void {
  const player = state.players[findPlayerIndex(state, playerId)];
  if (state.phase !== "reveal") throw new EngineError("wrong_phase");
  if (player.eliminated) throw new EngineError("not_your_turn");
  if (!state.pending.includes(playerId)) throw new EngineError("already_acted");
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.hand.length) {
    throw new EngineError("invalid_card");
  }

  player.revealIndex = cardIndex;
  state.pending = state.pending.filter(id => id !== playerId);
  if (state.pending.length === 0) completeReveal(state);
}

/**
 * 모두 고른 뒤: 고른 카드를 한꺼번에 공개하고 1차 베팅을 시작한다.
 * 고른 카드는 이때 처음 로그에 남긴다 (먼저 남기면 다른 사람에게 새어 나간다).
 */
function completeReveal(state: GameState): void {
  for (const p of state.players) {
    if (p.revealIndex !== null) pushLog(state, { playerId: p.id, kind: "reveal", card: p.hand[p.revealIndex] });
  }
  startBetting(state, "bet1");
}

/**
 * 기권 처리: 이번 라운드 포기, 남은 칩은 없어지고, 그 시점에 탈락한다.
 * eliminationOrder를 주지 않으면 자기만의 새 번호를 받는다. 주면 그 번호를 함께 쓴다 (같은 시간 초과의 일괄 자동 기권).
 * auto: 연속 시간 초과로 엔진이 대신 기권시킨 경우 로그에 표시한다.
 */
function markForfeited(state: GameState, player: PlayerState, auto = false, eliminationOrder?: number): void {
  player.folded = true;
  player.chips = 0;
  player.forfeited = true;
  player.eliminated = true;
  if (eliminationOrder === undefined) {
    player.eliminationOrder = state.nextEliminationOrder;
    state.nextEliminationOrder += 1;
  } else {
    player.eliminationOrder = eliminationOrder;
  }
  pushLog(state, { playerId: player.id, kind: "forfeit", ...(auto ? { auto: true } : {}) });
}

/**
 * 승부 화면에서의 기권. 팟은 이미 지급됐고 칩 0인 사람은 이번 정산으로 이미 탈락이 정해졌으므로
 * 그들을 먼저 한꺼번에 탈락시킨 뒤 기권을 적용한다 (기권한 사람은 그들보다 늦게 탈락한 것으로 본다).
 * 정산으로 이미 혼자 남은 사람이 기권하면 판은 정산에서 끝난 것이므로 기권을 적용하지 않고 그 사람을 1위로 끝낸다.
 * 칩 0인 사람이 기권하면 그 정산 탈락자들과 같은 순위로 탈락하고 기권 표시만 남긴다.
 */
function forfeitAtShowdown(state: GameState, player: PlayerState): void {
  eliminateBroke(state);
  const survivors = state.players.filter(p => !p.eliminated);
  if (survivors.length === 1 && survivors[0] === player) {
    finishGame(state);
    return;
  }
  if (player.eliminated) {
    player.forfeited = true;
    pushLog(state, { playerId: player.id, kind: "forfeit" });
  } else {
    markForfeited(state, player);
  }
  if (state.players.filter(p => !p.eliminated).length <= 1) finishGame(state);
}

/**
 * 기권 (설계 5장 "게임 중 나가기"). finished 외 모든 단계에서, 차례와 상관없이 할 수 있다.
 * 생존자가 1명이 되면 팟을 그 사람에게 주고 판을 끝낸다. 승부 화면은 forfeitAtShowdown.
 */
function applyForfeit(state: GameState, playerId: string): void {
  const index = findPlayerIndex(state, playerId);
  const player = state.players[index];
  if (player.eliminated) throw new EngineError("already_acted");
  if (state.phase === "showdown") {
    forfeitAtShowdown(state, player);
    return;
  }
  forfeitInRound(state, index, false);
}

/**
 * 승부 화면이 아닌 단계(reveal·베팅·히트/스테이)에서의 기권. 본인의 기권과 연속 시간 초과 자동 기권이 함께 쓴다.
 * 차례였으면 다음 사람으로 넘기고, 공개를 기다리던 마지막 사람이면 공개를 마치고,
 * 이번 라운드에 1명만 남으면 정산, 생존자가 1명이면 팟을 주고 판을 끝낸다.
 */
function forfeitInRound(state: GameState, index: number, auto: boolean, eliminationOrder?: number): void {
  const player = state.players[index];
  const playerId = player.id;
  const wasTurn = state.turn === index;
  markForfeited(state, player, auto, eliminationOrder);
  // 공개 전에 고른 카드는 아직 아무에게도 보이지 않았으므로 지운다 (공개 로그·화면에 새어 나가지 않게)
  if (state.phase === "reveal") player.revealIndex = null;

  const survivors = state.players.filter(p => !p.eliminated);
  const roundEnds = survivors.length === 1 || state.players.filter(inHand).length === 1;
  // 공개를 마치지 못하고 라운드가 끝나면 남은 사람들이 고른 카드(시간 초과로 대신 받은 0번 포함)도 공개된 적이 없다.
  // 정산·종료 뒤 뷰가 reveal 단계가 아니라서 그대로 보여 주지 않도록 모두 지운다
  if (roundEnds && state.phase === "reveal") clearRevealChoices(state);
  if (survivors.length === 1) {
    awardAllFolded(state, survivors[0]);
    finishGame(state);
    return;
  }
  if (state.players.filter(inHand).length === 1) {
    state.pending = [];
    state.turn = null;
    settleRound(state);
    return;
  }

  if (state.phase === "reveal") {
    state.pending = state.pending.filter(id => id !== playerId);
    if (state.pending.length === 0) completeReveal(state);
    return;
  }
  if (state.phase === "bet1" || state.phase === "bet2") {
    // 차례가 아니었으면 pending에서 빠질 뿐 차례는 그대로다
    finishBettingTurn(state, playerId);
    return;
  }
  // hitstay: 차례였으면 다음 사람으로
  if (!wasTurn) return;
  const next = nextHitStayTurn(state, index);
  if (next === null) {
    endHitStay(state);
    return;
  }
  state.turn = next;
}

/** 아직 공개하지 않은 고른 카드를 모두 지운다. 공개 전에 라운드가 끝날 때만 쓴다. */
function clearRevealChoices(state: GameState): void {
  for (const p of state.players) p.revealIndex = null;
}

/** 시간 초과로 대신 처리되는 사람의 연속 횟수를 올리고, 자동 기권할 차례인지 돌려준다. */
function countTimeout(state: GameState, player: PlayerState): boolean {
  player.timeoutStreak += 1;
  pushLog(state, { playerId: player.id, kind: "timeout" });
  return player.timeoutStreak >= state.config.autoForfeitTimeouts;
}

/**
 * 시간 초과 (설계 5장 "시간 제한"). 로그는 timeout을 먼저 남기고, 이어서 대신 처리한 행동의 로그가 붙는다.
 * reveal: 아직 안 고른 전원이 0번 카드. 베팅: 낼 것이 없으면 체크, 있으면 포기. hitstay: 스테이.
 * 대신 처리되는 사람의 연속 시간 초과가 config.autoForfeitTimeouts에 닿으면 기본 처리 대신 기권한다.
 */
function applyTimeout(state: GameState): void {
  if (state.phase === "reveal") {
    // 같은 시간 초과로 자동 기권한 사람들은 동시에 탈락한 것으로 보고 탈락 순서를 하나만 쓴다 (같은 순위)
    let batchOrder: number | undefined;
    for (const id of [...state.pending]) {
      const index = findPlayerIndex(state, id);
      if (countTimeout(state, state.players[index])) {
        if (batchOrder === undefined) {
          batchOrder = state.nextEliminationOrder;
          state.nextEliminationOrder += 1;
        }
        // 마지막으로 기다리던 사람이면 이 안에서 공개를 마치고, 생존자가 1명이면 판이 끝난다
        forfeitInRound(state, index, true, batchOrder);
        if (state.phase !== "reveal") return;
        continue;
      }
      state.players[index].revealIndex = 0;
      state.pending = state.pending.filter(pendingId => pendingId !== id);
    }
    if (state.phase === "reveal" && state.pending.length === 0) completeReveal(state);
    return;
  }
  if (state.phase !== "bet1" && state.phase !== "bet2" && state.phase !== "hitstay") {
    throw new EngineError("wrong_phase");
  }
  // 베팅·히트/스테이 단계에는 항상 차례가 있다. 없으면 상태가 깨진 것이다
  if (state.turn === null) throw new Error(`${state.phase} 단계인데 차례가 없다`);
  const player = state.players[state.turn];
  if (countTimeout(state, player)) {
    forfeitInRound(state, state.turn, true);
    return;
  }
  if (state.phase === "hitstay") {
    applyStay(state, player.id);
    return;
  }
  if (state.highest > player.contributed) {
    applyFold(state, player.id);
    return;
  }
  applyCall(state, player.id);
}

/** 행동을 적용한 새 상태를 돌려준다. 입력 상태는 바꾸지 않는다. 규칙 위반은 EngineError. */
export function applyAction(state: GameState, action: Action, ctx: EngineContext): GameState {
  if (state.phase === "finished") throw new EngineError("game_over");
  const next = structuredClone(state);
  // 행동이 실패하면 next는 버려지므로 version은 성공한 행동에만 오른다
  next.version += 1;
  applyToState(next, action, ctx);
  // 본인이 직접 한 행동은 연속 시간 초과를 끊는다 (시간 초과가 대신 부르는 내부 처리는 여기를 거치지 않는다)
  if (action.type !== "timeout" && action.type !== "advance" && action.type !== "forfeit") {
    next.players[findPlayerIndex(next, action.playerId)].timeoutStreak = 0;
  }
  return next;
}

/** 행동 종류별 처리로 보낸다. next를 직접 고친다. */
function applyToState(next: GameState, action: Action, ctx: EngineContext): void {
  switch (action.type) {
    case "reveal":
      applyReveal(next, action.playerId, action.cardIndex);
      return;
    case "call":
      applyCall(next, action.playerId);
      return;
    case "raise":
      applyRaise(next, action.playerId, action.total);
      return;
    case "fold":
      applyFold(next, action.playerId);
      return;
    case "hit":
      applyHit(next, action.playerId);
      return;
    case "stay":
      applyStay(next, action.playerId);
      return;
    case "forfeit":
      applyForfeit(next, action.playerId);
      return;
    case "timeout":
      applyTimeout(next);
      return;
    case "advance":
      applyAdvance(next, ctx);
      return;
  }
}

/**
 * 이번 라운드 누적 베팅 상한: 포기하지 않은 생존자 중 (낸 칩 + 남은 칩)의 최솟값.
 * 그런 사람이 없으면 (기권으로 끝난 판 등) Infinity 대신 최고액을 돌려준다 (화면·JSON에 그대로 실린다).
 */
export function bettingCap(state: GameState): number {
  const stacks = state.players.filter(p => !p.folded && !p.eliminated).map(p => p.contributed + p.chips);
  if (stacks.length === 0) return state.highest;
  return Math.min(...stacks);
}

const NO_ACTIONS: LegalActions = {
  reveal: false,
  call: false,
  callAmount: 0,
  raise: null,
  fold: false,
  hit: false,
  stay: false,
};

/** 지금 그 사람이 할 수 있는 행동. 모르는 사람이나 끝난 게임은 아무것도 할 수 없다. */
export function legalActions(state: GameState, playerId: string): LegalActions {
  const index = state.players.findIndex(p => p.id === playerId);
  if (index < 0 || state.phase === "finished") return { ...NO_ACTIONS };
  const player = state.players[index];

  if (state.phase === "reveal") return { ...NO_ACTIONS, reveal: state.pending.includes(playerId) };

  const onTurn = state.turn === index;
  if ((state.phase === "bet1" || state.phase === "bet2") && onTurn) {
    const cap = bettingCap(state);
    return {
      ...NO_ACTIONS,
      call: true,
      callAmount: Math.max(0, state.highest - player.contributed),
      raise: state.highest + 1 > cap ? null : { min: state.highest + 1, max: cap },
      fold: true,
    };
  }
  if (state.phase === "hitstay" && onTurn) return { ...NO_ACTIONS, hit: true, stay: true };
  return { ...NO_ACTIONS };
}

/** 처음 받은 3장과 히트 카드의 합. */
export function handTotal(player: PlayerState): number {
  return [...player.hand, ...player.hits].reduce<number>((sum, card) => sum + card, 0);
}
