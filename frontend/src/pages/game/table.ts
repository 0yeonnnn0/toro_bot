// 테이블 화면의 계산: 자리 색·각도, 게이지 색, 단계 제한 시간, 상태 변화로 정하는 움직임.
// 모두 서버가 준 LimitView 에서만 끌어낸다 (없는 값을 지어내지 않는다).
import { BET_MS, HIT_STAY_MS, REVEAL_MS, SHOWDOWN_MS, type LimitView, type SeatView } from './types'

/** 자리 색 (프로필 사진이 없을 때 동그라미 바탕). 자리 순서대로 돌려 쓴다 */
const SEAT_COLORS = ['#a8d672', '#f0a35e', '#c7a2f2', '#7cc6f2', '#e9c98a'] as const

export function seatColor(index: number): string {
  return SEAT_COLORS[((index % SEAT_COLORS.length) + SEAT_COLORS.length) % SEAT_COLORS.length]
}

/** 화면 아래(나)에서 시작해 시계 방향으로 같은 간격 */
const SEAT_ARC_START_DEG = 90
const FULL_TURN_DEG = 360

/** 아래에 둘 자리(index)를 기준으로 index 번 자리의 각도 */
export function seatAngle(index: number, anchor: number, count: number): number {
  const offset = (index - anchor + count) % count
  return SEAT_ARC_START_DEG + (offset * FULL_TURN_DEG) / count
}

/** 이 각도면 판(이름)을 위(바깥)에, 카드를 펠트 쪽(아래)에 둔다 */
const PLATE_TOP_SIN = -0.2

export function plateOnTop(angleDeg: number): boolean {
  return Math.sin((angleDeg * Math.PI) / 180) < PLATE_TOP_SIN
}

/** 내 합이 한계에 가까워질수록 청록 → 호박색 → 주황, 넘으면 경고색 */
export function gaugeColor(sum: number, limit: number): string {
  if (sum > limit) return 'var(--lt-over)'
  const t = Math.max(0, sum / limit)
  const k = t <= 0.5 ? 0 : (t - 0.5) / 0.5
  const w = Math.min(1, k * 1.15)
  return `hsl(${Math.round(160 - 150 * w)} ${Math.round(58 + 34 * w)}% ${Math.round(64 - 4 * w)}%)`
}

/** 게이지에서 한계 오른쪽으로 더 보여 줄 칸 수 */
export const GAUGE_OVER_ROOM = 3

/** 지금 단계의 제한 시간(초). 시간 제한이 없는 단계면 null */
export function phaseSeconds(phase: LimitView['phase']): number | null {
  switch (phase) {
    case 'reveal':
      return REVEAL_MS / 1000
    case 'bet1':
    case 'bet2':
      return BET_MS / 1000
    case 'hitstay':
      return HIT_STAY_MS / 1000
    case 'showdown':
      return SHOWDOWN_MS / 1000
    case 'finished':
      return null
  }
}

/** 남은 비율 0~1 */
export function remainingRatio(seconds: number | null, total: number | null): number {
  if (seconds === null || total === null || total <= 0) return 1
  return Math.min(1, Math.max(0, seconds / total))
}

/** 베팅·히트/스테이처럼 한 사람씩 차례가 있는 단계 */
export function hasTurns(phase: LimitView['phase']): boolean {
  return phase === 'bet1' || phase === 'bet2' || phase === 'hitstay'
}

/** 승부 결과를 보여 주는 단계인가 (승부 화면 또는 끝난 판의 마지막 승부) */
export function shownResult(game: LimitView): LimitView['showdown'] {
  return game.phase === 'showdown' || game.phase === 'finished' ? game.showdown : null
}

/** 승부(카드 비교)로 손패가 모두에게 열린 자리인가 */
export function openedAtShowdown(game: LimitView, seat: SeatView): boolean {
  if (seat.hand === null) return false
  const result = shownResult(game)
  if (result === null || result.reason !== 'showdown' || result.totals === null) return false
  return seat.id in result.totals
}

/** 남에게 안 보이는 카드 장수 = 전체 - 히트 - 공개 1장 (음수가 되지 않게) */
export function hiddenCardCount(seat: SeatView): number {
  return Math.max(0, seat.cardCount - seat.hits.length - (seat.revealed !== null ? 1 : 0))
}

/** 승부 때 팟 숫자: 서버는 나눠 준 뒤 pot 을 0으로 두므로, 받은 칩의 합(= 승부 직전 팟)을 보여 준다 */
export function shownPot(game: LimitView): number {
  const result = shownResult(game)
  if (result === null) return game.pot
  return Object.values(result.payouts).reduce((sum, n) => sum + n, 0)
}

/**
 * 테이블의 움직임. 실제 상태 변화(라운드 전환, 공개, 히트, 승부)가 있을 때만 새로 정하고,
 * 다음 변화가 올 때까지 그대로 둔다. 같은 화면을 다시 받아도 클래스가 그대로라 다시 재생되지 않는다.
 */
export interface TableMotion {
  /** 변화마다 1씩 오른다 (0 = 움직임 없음) */
  id: number
  kind: 'none' | 'deal' | 'reveal' | 'hit' | 'showdown'
  /** reveal: 카드를 뒤집어 공개한 자리 */
  revealed: string[]
  /** hit: 히트 카드를 새로 받은 자리 */
  hitters: string[]
  /** showdown: 승부 직전 자리별 칩. 팟이 도착할 때까지 이긴 사람의 칩을 이 값으로 보여 준다 (화면 표시만 늦춘다) */
  chipsBefore: Record<string, number>
}

export const NO_MOTION: TableMotion = { id: 0, kind: 'none', revealed: [], hitters: [], chipsBefore: {} }

/** 대기실에서 게임 시작으로 넘어온 첫 화면의 움직임: 카드 돌리기와 한계 숫자를 재생한다 */
export const ENTER_DEAL_MOTION: TableMotion = { ...NO_MOTION, id: 1, kind: 'deal' }

/** 이전 화면과 새 화면을 비교해 새 움직임을 정한다. 움직일 변화가 없으면 null (지금 움직임 유지) */
export function detectMotion(prev: LimitView, next: LimitView, lastId: number): TableMotion | null {
  const id = lastId + 1
  const base = { id, revealed: [], hitters: [], chipsBefore: {} }
  const prevResult = shownResult(prev)
  const nextResult = shownResult(next)
  // 승부 결과가 새로 나타났다 (승부 화면 진입, 또는 승부로 판이 바로 끝남)
  if (nextResult !== null && prevResult === null) {
    return { ...base, kind: 'showdown', chipsBefore: Object.fromEntries(prev.seats.map(seat => [seat.id, seat.chips])) }
  }
  if (next.round !== prev.round) return { ...base, kind: 'deal' }
  const before = new Map(prev.seats.map(seat => [seat.id, seat]))
  const revealed = next.seats.filter(seat => seat.revealed !== null && before.get(seat.id)?.revealed === null).map(seat => seat.id)
  if (revealed.length > 0) return { ...base, kind: 'reveal', revealed }
  const hitters = next.seats
    .filter(seat => seat.hits.length > (before.get(seat.id)?.hits.length ?? seat.hits.length))
    .map(seat => seat.id)
  if (hitters.length > 0) return { ...base, kind: 'hit', hitters }
  return null
}

/* ── 승부 연출 시간표 (초) ──
   손패 뒤집기 → (뒤집기가 끝나면) 팟이 이긴 사람에게 날아감 → 도착에 맞춰 승리 빛·꼬리표 pop.
   CSS 는 값을 따로 적지 않고 GameBoard 가 무대에 심는 변수(--lt-pot-d 등)로 이 상수를 그대로 쓴다.
   5인이면 뒤집기 0.58초 → 팟 도착 1.08초 → 끝 1.38초. 공개 카드가 없어 3장을 뒤집어도 1.42초로 1.5초 안쪽 */
/** 카드 한 장이 뒤집히는 길이 */
export const SHOWDOWN_FLIP_S = 0.3
/** 첫 카드가 뒤집히기 시작하는 시점 */
export const SHOWDOWN_FLIP_START_S = 0
/** 자리마다(아래에서 시계 방향 순서) 늦추는 간격 */
export const SHOWDOWN_SEAT_STAGGER_S = 0.06
/** 한 자리 안에서 카드마다 늦추는 간격 */
export const SHOWDOWN_CARD_STAGGER_S = 0.04
/** 팟이 날아가는 길이 */
export const POT_FLY_S = 0.5
/** 꼬리표 pop 길이와, 팟 도착보다 먼저 시작하는 시간 (도착 순간 거의 다 커져 있게) */
export const WIN_POP_S = 0.3
export const WIN_POP_LEAD_S = 0.15
/** 승리 빛 길이와, 팟 도착보다 먼저 시작하는 시간 (빛의 꼭짓점(40%)이 도착 순간에 오게) */
export const WIN_GLOW_S = 0.5
export const WIN_GLOW_LEAD_S = 0.2

/** 승부 때 order 번째 자리의 flipN 번째(1부터) 뒤집히는 카드의 지연 */
export function showdownFlipDelay(order: number, flipN: number): number {
  return SHOWDOWN_FLIP_START_S + order * SHOWDOWN_SEAT_STAGGER_S + (flipN - 1) * SHOWDOWN_CARD_STAGGER_S
}

/** 승부에서 뒤집을 카드 수 (이미 공개한 1장은 빼고, 손패가 열린 자리만) */
export function showdownFlipCount(game: LimitView, seat: SeatView): number {
  if (!openedAtShowdown(game, seat) || seat.hand === null) return 0
  const hasPublic = seat.revealed !== null && seat.hand.includes(seat.revealed)
  return seat.hand.length - (hasPublic ? 1 : 0)
}

export interface ShowdownTimeline {
  /** 팟이 날기 시작하는 시점 = 마지막 카드가 다 뒤집힌 시점 (뒤집을 카드가 없으면 0) */
  potDelay: number
  /** 팟 도착 시점 (이긴 사람의 칩 숫자를 이때 새 값으로 바꾼다) */
  arrival: number
  popDelay: number
  glowDelay: number
  /** 모든 승부 움직임이 끝나는 시점 */
  end: number
}

/**
 * 승부 연출 시간표. 보는 사람 본인 자리는 테이블 위에서 뒤집지 않으므로 뺀다.
 * order 는 SeatTile 과 같게 아래(보는 사람)에서 시계 방향으로 센다.
 */
export function showdownTimeline(game: LimitView, viewerId: string, anchorIndex: number): ShowdownTimeline {
  const count = game.seats.length
  let flipEnd = 0
  game.seats.forEach((seat, i) => {
    if (seat.id === viewerId) return
    const flips = showdownFlipCount(game, seat)
    if (flips === 0) return
    const order = (i - anchorIndex + count) % count
    flipEnd = Math.max(flipEnd, showdownFlipDelay(order, flips) + SHOWDOWN_FLIP_S)
  })
  const arrival = flipEnd + POT_FLY_S
  const popDelay = Math.max(0, arrival - WIN_POP_LEAD_S)
  const glowDelay = Math.max(0, arrival - WIN_GLOW_LEAD_S)
  return { potDelay: flipEnd, arrival, popDelay, glowDelay, end: Math.max(popDelay + WIN_POP_S, glowDelay + WIN_GLOW_S) }
}
