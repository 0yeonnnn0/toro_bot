// 게임 중·끝난 뒤의 카드 테이블 화면: 펠트(모서리 px 고정의 둥근 사각형) 테두리의 자리, 가운데 덱·팟·한계 게이지·단계(또는 승부 결과),
// 최근 행동(넓은 화면은 오른쪽 목록, 휴대폰은 접는 한 줄), 아래 행동 영역(내 카드와 버튼, 끝난 판은 결과).
// 이 컴포넌트들은 LimitTable 의 .lt-game 격자에 바로 놓인다.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import ActionDock from './ActionDock'
import { PHASE_LABELS, logLine, outcomeMessage } from './labels'
import { CardBack, ChevronIcon } from './parts'
import SeatTile from './SeatTile'
import {
  ENTER_DEAL_MOTION,
  GAUGE_OVER_ROOM,
  NO_MOTION,
  POT_FLY_S,
  SHOWDOWN_FLIP_S,
  WIN_GLOW_S,
  WIN_POP_S,
  detectMotion,
  gaugeColor,
  phaseSeconds,
  plateOnTop,
  remainingRatio,
  seatAngle,
  seatColor,
  showdownTimeline,
  shownPot,
  shownResult,
  type TableMotion,
} from './table'
import type { LimitView, MemberProfile, RankEntry, RoomView } from './types'

/** 최근 행동에서 보여 줄 줄 수 (넓은 화면 목록, 휴대폰 펼친 목록) */
const LOG_LINES = 14
/** 팟 칩 더미의 칩 수 상한과 칩 하나가 뜻하는 칩 수 */
const POT_DISCS_MAX = 6
const CHIPS_PER_DISC = 2
const POT_DISC_STEP_PX = 5
/** 남은 합이 한계의 이 비율 이상이면 "한계까지" 글자를 게이지 색으로 */
const WARM_RATIO = 0.75
/** 5인 이상이면 남의 자리 카드를 한 단계 줄인다 */
const CROWDED_SEATS = 5

/* ── 펠트와 자리 배치 ── */
/** 이 너비보다 좁은 무대(휴대폰 세로·가로)는 펠트를 무대에 더 꽉 채우고 모서리를 작게 */
const NARROW_STAGE_PX = 600
/** 펠트(둥근 사각형) 반폭·반높이가 무대 폭·높이에서 차지하는 비율 (좁은 무대 / 넓은 무대).
 *  비율을 고정하지 않고 무대 모양을 따른다. 나머지는 자리와 가운데가 들어갈 여백 */
const FELT_FILL_X_NARROW = 0.4
const FELT_FILL_X_WIDE = 0.37
const FELT_FILL_Y_NARROW = 0.38
const FELT_FILL_Y_WIDE = 0.36
/** 펠트 모서리 둥글기(px 고정). %로 두면 늘어난 쪽으로 타원 모서리가 되어 찌그러져 보이므로 px 로 둔다.
 *  레퍼런스(14px)보다 조금 크게 해 카드 테이블처럼 보이게 */
const FELT_RADIUS_NARROW_PX = 24
const FELT_RADIUS_WIDE_PX = 36
/** 펠트 안쪽 장식선이 가장자리에서 들어오는 거리(px). 둥글기는 (바깥 둥글기 − 이 값)이라 테두리와 평행하다 */
const FELT_INNER_INSET_NARROW_PX = 12
const FELT_INNER_INSET_WIDE_PX = 16
/** 자리 중심을 펠트 테두리에서 바깥으로 내놓는 거리(px). 놋쇠 레일 위에 자리가 걸쳐 앉는다 */
const SEAT_RIM_OUTSET_PX = 6
/** 위쪽 자리(이름판이 위에 있는 자리)가 2개 이상이면 위 변 곧은 구간 반폭의 이 비율을 양 끝으로 같은 간격으로 늘어놓는다.
 *  다만 양 끝 자리는 가운데(덱·팟·게이지) 기둥을 비켜 설 만큼은 바깥으로 둔다 (키 낮은 화면에서 가운데가 눌리지 않게) */
const TOP_ROW_SPREAD = 0.7
/** 자리(상태 꼬리표 포함)와 무대 가장자리 사이 최소 여백 */
const EDGE_PAD_PX = 10
/** 상태 꼬리표가 판 바깥으로 나오는 비율 (limit.css .lt-tags 의 translate ±80% 와 같게) */
const TAG_OUTSET = 0.8
/** 자리와 가운데(게이지) 사이 최소 간격 */
const CENTER_GAP_PX = 6
/** 자리끼리 최소 간격 */
const SEAT_GAP_PX = 4
/** 자리를 비켜 놓아도 가운데와 겹치면 가운데를 이 비율까지 줄인다 */
const CENTER_MIN_SCALE = 0.7
/** 자리(카드 줄 포함)끼리, 또는 자리와 가운데가 겹치면 차례로 시도하는 카드 크기.
 *  scale 은 CSS 가 정한 자리 카드 너비(--lt-cw)에 곱하는 배율, tight 는 앞면 카드를 더 겹치게 하는지.
 *  첫 단계는 CSS 그대로라 겹치지 않는 화면은 지금과 같다. 모든 자리에 같은 배율을 써서 자리마다 카드 크기가 들쭉날쭉하지 않게.
 *  카드 높이는 CSS 가 너비의 1.4배로 정하므로 5:7 비율은 그대로다 */
const CARD_STEPS: readonly { scale: number; tight: boolean }[] = [
  { scale: 1, tight: false },
  { scale: 1, tight: true },
  { scale: 0.88, tight: true },
  { scale: 0.78, tight: true },
  { scale: 0.68, tight: true },
  { scale: 0.6, tight: true },
  { scale: 0.52, tight: true },
]
/** 카드를 줄여도 이보다 작게는 하지 않는다 (카드 숫자가 읽히게) */
const CARD_MIN_PX = 20
/** 자리 카드 줄(합 동그라미 포함)은 펠트 안쪽에 둔다: 펠트 가장자리에서 이만큼 들인 사각형 안 */
const ROW_FELT_INSET_PX = 6
/** 들인 사각형의 꼭짓점이 펠트 둥근 모서리 안에 들도록 모서리 반지름의 이 비율 이상 들인다 (1 − 1/√2) */
const ROW_CORNER_INSET = 1 - Math.SQRT1_2
/** 자리 위치는 정수 px 로 반올림하고 카드 줄 너비(offsetWidth)도 정수로 읽으므로, 계산할 때는 펠트 안쪽 사각형을 이만큼 더 들여 반올림으로 선을 넘지 않게 */
const ROW_ROUND_SLACK_PX = 2
/** 겹침(자리끼리·가운데)은 카드 줄이 펠트 밖으로 나간 것보다 언제나 나쁘게 친다 (겹침 1px² 가 펠트 밖 넓이 어느 것보다 크게) */
const OVERLAP_WEIGHT = 1e6

interface Box {
  el: HTMLElement
  /** 꼬리표까지 포함한 그림 영역 (자리 요소보다 위·왼쪽으로 padTop·padLeft 만큼 넓다) */
  x: number
  y: number
  w: number
  h: number
  padTop: number
  padLeft: number
  sin: number
  me: boolean
  /** 카드 줄(합 동그라미 포함)의 그림 영역 안 위치와 크기. 테이블 위에 카드가 없는 자리는 null */
  row: Rect | null
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function overlaps(a: Rect, b: Rect, gap: number) {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap
}

/** 두 사각형이 겹친 넓이 (안 겹치면 0) */
function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/** 펠트 크기와 모서리. 무대 공간 비율로 정하고, 모서리 둥글기·장식선 간격은 px 상수 */
function feltRect(W: number, H: number): { hx: number; hy: number; radius: number; inset: number } {
  const narrow = W < NARROW_STAGE_PX
  const hx = W * (narrow ? FELT_FILL_X_NARROW : FELT_FILL_X_WIDE)
  const hy = H * (narrow ? FELT_FILL_Y_NARROW : FELT_FILL_Y_WIDE)
  // 아주 작은 무대에서도 모서리가 변보다 커지지 않게
  const radius = Math.min(narrow ? FELT_RADIUS_NARROW_PX : FELT_RADIUS_WIDE_PX, hx, hy)
  const inset = Math.min(narrow ? FELT_INNER_INSET_NARROW_PX : FELT_INNER_INSET_WIDE_PX, radius)
  return { hx, hy, radius, inset }
}

/**
 * angle 방향의 자리가 앉을 둥근 사각형(반폭 hx, 반높이 hy, 모서리 r) 테두리 위의 점 (가운데 기준 좌표).
 * 방향을 펠트 모양만큼 늘려(cos·hx, sin·hy) 쏜 반직선과 테두리의 교점이다. 그래서 넓은 테이블에서도
 * 옆자리가 아래 모서리로 몰리지 않고, 위쪽 자리들은 위 변을 따라 고르게 벌어진다 (정사각형에 가까우면 각도 그대로).
 * 곧은 변이면 변과의 교점, 모서리 구간이면 모서리 원과의 교점.
 */
function rimPoint(angle: number, hx: number, hy: number, r: number): { x: number; y: number } {
  const dx = Math.cos(angle) * hx
  const dy = Math.sin(angle) * hy
  const len = Math.hypot(dx, dy)
  const ac = Math.abs(dx) / len
  const as = Math.abs(dy) / len
  // 1사분면에서 풀고 부호를 되돌린다
  let t = Math.min(ac > 0 ? hx / ac : Infinity, as > 0 ? hy / as : Infinity)
  const kx = hx - r
  const ky = hy - r
  if (t * ac > kx && t * as > ky) {
    // 모서리 원(중심 kx,ky 반지름 r)과의 먼 교점: t² − 2t(d·k) + |k|² − r² = 0
    const dk = ac * kx + as * ky
    t = dk + Math.sqrt(Math.max(0, dk * dk - (kx * kx + ky * ky) + r * r))
  }
  return { x: Math.sign(dx) * t * ac, y: Math.sign(dy) * t * as }
}

/** 자리 배치 한 번의 결과 (아직 화면에 쓰지 않은 값) */
interface SeatPlan {
  boxes: Box[]
  /** 가운데를 줄였으면 그 배율과 세로 중심, 안 줄였으면 null */
  center: { scale: number; top: number } | null
  /** 자리끼리, 자리와 (줄인) 가운데가 겹친 넓이와 무대 밖으로 나간 넓이의 합. 0 이면 겹침 없음 */
  conflict: number
  /** 카드 줄이 펠트 안쪽 사각형 밖으로 나간 넓이의 합. 0 이면 모든 카드 줄이 펠트 안 */
  outside: number
}

/** 자리 배치 방식. rim: 레일 위 그대로(카드 줄이 펠트 밖으로 나갈 수 있다), felt: 카드 줄을 펠트 안으로 당긴다,
 *  felt-stay: felt 와 같되 가운데를 비킬 때 제자리에 남는 것도 고려한다 (자리 모양에 따라 둘 중 나은 쪽을 쓴다) */
type SeatMode = 'rim' | 'felt' | 'felt-stay'

/** 배치를 고르는 점수: 겹침이 적은 쪽이 먼저, 같으면 카드 줄이 펠트 밖으로 덜 나간 쪽 */
function planScore(plan: SeatPlan): number {
  return plan.conflict * OVERLAP_WEIGHT + plan.outside
}

/**
 * 나는 항상 아래, 나머지는 자리 순서대로 시계 방향 같은 간격의 각도로 정하고,
 * 그 방향이 펠트(둥근 사각형) 테두리와 만나는 점(레일 위)에 자리를 놓는다 (rimPoint).
 * 위쪽 자리들은 위 변을 따라 왼쪽부터 같은 간격으로 놓는다 (3인이면 좌상·우상, 5인이면 좌·좌상·우상·우가 된다).
 * 좁은 화면에서 자리가 가운데(덱·팟·게이지)나 다른 자리와 겹치면 위아래(그다음 옆)로 비켜 놓는다.
 * mode 가 felt·felt-stay 면 카드 줄(합 동그라미 포함)이 펠트 안쪽 사각형 안에 들도록 자리를 당긴다 (이름판은 레일 위나 펠트 위).
 * 자리 크기는 지금 그려진 카드 크기로 잰다 (layoutStage 가 카드 크기를 바꿔 가며 여러 번 부른다).
 */
function planSeats(
  seats: HTMLElement[],
  W: number,
  H: number,
  felt: { hx: number; hy: number; radius: number },
  cw: number,
  ch: number,
  mode: SeatMode,
): SeatPlan {
  const rowsInFelt = mode !== 'rim'
  const keepPlace = mode === 'felt-stay'
  const { hx, hy, radius } = felt
  const centerBox = { x: W / 2 - cw / 2, y: H / 2 - ch / 2, w: cw, h: ch }
  // 카드 줄이 들어가야 할 펠트 안쪽 사각형
  const rowInset = Math.max(ROW_FELT_INSET_PX, Math.ceil(radius * ROW_CORNER_INSET)) + ROW_ROUND_SLACK_PX
  const inner: Rect = { x: W / 2 - hx + rowInset, y: H / 2 - hy + rowInset, w: (hx - rowInset) * 2, h: (hy - rowInset) * 2 }
  // 무대 가장자리 안으로. rowsInFelt 면 카드 줄이 펠트 안쪽에 들도록 더 좁힌다 (카드 줄이 펠트보다 크면 무대만)
  const clampAxis = (v: number, size: number, stage: number, rowAt: number | undefined, rowSize: number | undefined, lo: number, span: number) => {
    let min = EDGE_PAD_PX
    let max = stage - size - EDGE_PAD_PX
    if (rowsInFelt && rowAt !== undefined && rowSize !== undefined && rowSize <= span) {
      min = Math.max(min, lo - rowAt)
      max = Math.min(max, lo + span - rowSize - rowAt)
      if (min > max) {
        min = lo - rowAt
        max = lo + span - rowSize - rowAt
      }
    }
    return Math.min(Math.max(v, min), max)
  }
  const clampX = (b: Box) => clampAxis(b.x, b.w, W, b.row?.x, b.row?.w, inner.x, inner.w)
  const clampY = (b: Box) => clampAxis(b.y, b.h, H, b.row?.y, b.row?.h, inner.y, inner.h)

  // 위쪽 자리: 각도 순서(시계 방향 = 왼쪽부터)
  const topRow = seats
    .filter(el => plateOnTop(Number(el.dataset.angle)))
    .sort((p, q) => Number(p.dataset.angle) - Number(q.dataset.angle))
  const topOuter = Math.max(
    TOP_ROW_SPREAD * (hx - radius),
    ...topRow.map(el => cw / 2 + CENTER_GAP_PX + el.offsetWidth / 2),
  )
  const topX = (el: HTMLElement) => {
    const i = topRow.indexOf(el)
    const k = topRow.length
    return k <= 1 ? 0 : topOuter * ((2 * i) / (k - 1) - 1)
  }

  const boxes: Box[] = []
  seats.forEach(el => {
    const a = (Number(el.dataset.angle) * Math.PI) / 180
    // 판 바깥으로 나오는 상태 꼬리표도 겹침·가장자리 계산에 넣는다.
    // 움직임(transform) 중에도 흔들리지 않게 화면 좌표가 아닌 배치 크기(offset)로 잰다
    let padTop = 0
    let padBottom = 0
    let padSide = 0
    const tags = el.querySelector<HTMLElement>('.lt-tags')
    const plate = el.querySelector<HTMLElement>('.lt-plate')
    if (tags && plate) {
      const outset = tags.offsetHeight * TAG_OUTSET
      const plateAtTop = plate.offsetTop < 1
      const tagsOnTop = el.classList.contains('tags-top')
      if (tagsOnTop && plateAtTop) padTop = outset
      if (!tagsOnTop && !plateAtTop) padBottom = outset
      padSide = Math.max(0, (tags.offsetWidth - el.offsetWidth) / 2)
    }
    // 승부 때 카드 아래로 나오는 패 합 동그라미도 넣는다 (가운데·다른 자리와 겹치지 않게)
    const total = el.querySelector<HTMLElement>('.lt-total')
    const cards = total?.offsetParent
    if (total && cards instanceof HTMLElement) {
      const totalTop = cards.offsetTop + total.offsetTop
      padTop = Math.max(padTop, -totalTop)
      padBottom = Math.max(padBottom, totalTop + total.offsetHeight - el.offsetHeight)
    }
    const padLeft = padSide
    const w = el.offsetWidth + padSide * 2
    // 카드 줄: 자리 요소 기준 위치(offset)에 그림 영역의 여백을 더한다. 합 동그라미는 줄 아래로 나온 만큼 포함
    const cardsEl = el.querySelector<HTMLElement>('.lt-cards')
    let row: Rect | null = null
    if (cardsEl) {
      const rowTop = total ? Math.min(0, total.offsetTop) : 0
      const rowBottom = total ? Math.max(cardsEl.offsetHeight, total.offsetTop + total.offsetHeight) : cardsEl.offsetHeight
      row = { x: padLeft + cardsEl.offsetLeft, y: padTop + cardsEl.offsetTop + rowTop, w: cardsEl.offsetWidth, h: rowBottom - rowTop }
    }
    // 레일 위의 점: 펠트를 SEAT_RIM_OUTSET_PX 만큼 키운 둥근 사각형(모서리도 같이 커져 평행)과의 교점.
    // 위쪽 자리는 위 변의 곧은 구간 위
    const rim = topRow.includes(el)
      ? { x: topX(el), y: -(hy + SEAT_RIM_OUTSET_PX) }
      : rimPoint(a, hx + SEAT_RIM_OUTSET_PX, hy + SEAT_RIM_OUTSET_PX, radius + SEAT_RIM_OUTSET_PX)
    const h = el.offsetHeight + padTop + padBottom
    const box: Box = {
      el,
      w,
      h,
      padTop,
      padLeft,
      x: W / 2 + rim.x - el.offsetWidth / 2 - padLeft,
      y: H / 2 + rim.y - el.offsetHeight / 2 - padTop,
      sin: Math.sin(a),
      me: el.classList.contains('is-me'),
      row,
    }
    box.x = clampX(box)
    box.y = clampY(box)
    boxes.push(box)
  })

  // 가운데와 겹치면: 위쪽 자리는 위로, 아래쪽 자리는 아래로 (안 되면 반대쪽)
  for (const box of boxes) {
    if (!overlaps(box, centerBox, CENTER_GAP_PX)) continue
    const upY = centerBox.y - CENTER_GAP_PX - box.h
    const downY = centerBox.y + centerBox.h + CENTER_GAP_PX
    const upOk = upY >= EDGE_PAD_PX
    const downOk = downY + box.h <= H - EDGE_PAD_PX
    const preferUp = box.sin < 0
    if (rowsInFelt) {
      // 카드 줄을 펠트 안에 두는 배치: 위·아래(keepPlace 면 제자리도) 후보를 모두 카드 줄이 펠트 안에 들도록 맞춘 뒤 가운데와 가장 덜 겹치는 곳으로.
      // 같으면 (제자리 →) 각도 쪽(위쪽 자리는 위) → 반대쪽 순서. 옆자리는 각도 sin 이 0 근처라 부호만으로 고르면 좌우가 엇갈린다.
      // 어디든 겹치면 가운데를 가장 작게 줄였을 때 덜 겹치는 곳으로 (남는 겹침은 가운데를 줄여 푼다)
      const stay = clampY(box)
      const up = clampY({ ...box, y: upY })
      const down = clampY({ ...box, y: downY })
      const options = keepPlace ? (preferUp ? [stay, up, down] : [stay, down, up]) : preferUp ? [up, down] : [down, up]
      const hit = (y: number, target: Rect) => overlapArea({ ...box, y }, target)
      const s = CENTER_MIN_SCALE
      const small = { x: W / 2 - (cw * s) / 2, y: H / 2 - (ch * s) / 2, w: cw * s, h: ch * s }
      const pick = (target: Rect) => options.reduce((a, b) => (hit(b, target) < hit(a, target) ? b : a))
      const full = pick(centerBox)
      box.y = hit(full, centerBox) > 0 ? pick(small) : full
      continue
    }
    if (preferUp ? upOk : !downOk && upOk) box.y = upY
    else if (downOk) box.y = downY
    else box.y = preferUp ? EDGE_PAD_PX : H - box.h - EDGE_PAD_PX
  }

  // 자리끼리 겹치면: 내 자리가 아닌 쪽을 바깥 옆으로, 그래도 겹치면 위아래로
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        if (!overlaps(a, b, SEAT_GAP_PX)) continue
        const mover = a.me ? b : b.me ? a : a.sin < b.sin ? a : b
        const other = mover === a ? b : a
        const moverCx = mover.x + mover.w / 2
        const otherCx = other.x + other.w / 2
        mover.x = moverCx < otherCx ? other.x - SEAT_GAP_PX - mover.w : other.x + other.w + SEAT_GAP_PX
        mover.x = clampX(mover)
        if (!overlaps(mover, other, SEAT_GAP_PX)) continue
        mover.y = mover.y < other.y ? other.y - SEAT_GAP_PX - mover.h : other.y + other.h + SEAT_GAP_PX
        mover.y = clampY(mover)
      }
    }
  }

  // 그래도 가운데와 겹치면(키 작은 화면 + 5인 + 경고 줄 등): 위아래 자리 사이의 빈 띠에 맞춰 가운데를 줄인다
  let center: SeatPlan['center'] = null
  let shownCenter: Rect = centerBox
  if (ch > 0 && boxes.some(box => overlaps(box, centerBox, 0))) {
    const inColumn = boxes.filter(box => box.x < centerBox.x + centerBox.w && centerBox.x < box.x + box.w)
    const above = inColumn.filter(box => box.y + box.h / 2 < H / 2)
    const below = inColumn.filter(box => box.y + box.h / 2 >= H / 2)
    const top = above.length > 0 ? Math.max(...above.map(box => box.y + box.h)) : EDGE_PAD_PX
    const bottom = below.length > 0 ? Math.min(...below.map(box => box.y)) : H - EDGE_PAD_PX
    const scale = Math.max(CENTER_MIN_SCALE, Math.min(1, (bottom - top - CENTER_GAP_PX * 2) / ch))
    center = { scale, top: (top + bottom) / 2 }
    shownCenter = { x: W / 2 - (cw * scale) / 2, y: center.top - (ch * scale) / 2, w: cw * scale, h: ch * scale }
  }

  // 남은 겹침: 자리끼리, 자리와 (줄인) 가운데, 무대 밖으로 나간 부분
  let conflict = 0
  boxes.forEach((box, i) => {
    conflict += overlapArea(box, shownCenter)
    for (let j = i + 1; j < boxes.length; j++) conflict += overlapArea(box, boxes[j])
    const outX = Math.max(0, EDGE_PAD_PX - box.x) + Math.max(0, box.x + box.w - (W - EDGE_PAD_PX))
    const outY = Math.max(0, EDGE_PAD_PX - box.y) + Math.max(0, box.y + box.h - (H - EDGE_PAD_PX))
    conflict += outX * box.h + outY * box.w
  })
  // 카드 줄이 펠트 안쪽 사각형 밖으로 나간 넓이
  let outside = 0
  for (const box of boxes) {
    if (!box.row) continue
    const r = { x: box.x + box.row.x, y: box.y + box.row.y, w: box.row.w, h: box.row.h }
    outside += r.w * r.h - overlapArea(r, inner)
  }
  return { boxes, center, conflict, outside }
}

/** 자리 카드 크기 단계를 그린다: CSS 가 정한 너비(natural)에 배율을 곱해 자리에 바로 심고, 앞면 겹침을 늘릴지 표시한다 */
function applyCardStep(seats: HTMLElement[], natural: number[], step: (typeof CARD_STEPS)[number]) {
  seats.forEach((el, i) => {
    if (step.scale >= 1) el.style.removeProperty('--lt-cw')
    else el.style.setProperty('--lt-cw', `${cardWidth(natural[i], step.scale).toFixed(1)}px`)
    // React 가 className 을 다시 쓰면 지워지므로 클래스가 아닌 data 속성으로 둔다
    if (step.tight) el.dataset.tight = ''
    else delete el.dataset.tight
  })
}

function cardWidth(natural: number, scale: number): number {
  return Math.min(natural, Math.max(CARD_MIN_PX, natural * scale))
}

/**
 * 펠트를 무대에 맞추고 자리를 놓는다 (planSeats). 카드 크기마다 먼저 레일 위 그대로 놓아 보고, 카드 줄이 다른 자리·가운데와
 * 겹치거나 펠트 밖으로 나가면 카드 줄을 펠트 안으로 당겨 다시 놓는다. 그래도 안 되면 카드를 더 겹치고,
 * 모든 자리의 카드를 같은 배율로 줄여 가며 되풀이한다. 끝까지 안 되면 겹침이 가장 적은(같으면 펠트 밖이 가장 적은) 배치를 쓴다.
 */
function layoutStage(stage: HTMLElement) {
  const W = stage.clientWidth
  const H = stage.clientHeight
  if (W === 0 || H === 0) return
  const { hx, hy, radius, inset } = feltRect(W, H)
  const felt = stage.querySelector<HTMLElement>('.lt-felt')
  if (felt) {
    Object.assign(felt.style, { width: `${hx * 2}px`, height: `${hy * 2}px`, left: `${W / 2 - hx}px`, top: `${H / 2 - hy}px` })
    felt.style.setProperty('--lt-felt-radius', `${radius}px`)
    felt.style.setProperty('--lt-felt-inset', `${inset}px`)
  }

  const center = stage.querySelector<HTMLElement>('.lt-center')
  // 지난번 줄임을 지우고 원래 크기로 잰다
  if (center) {
    center.style.top = ''
    center.style.transform = ''
  }
  const cw = center?.offsetWidth ?? 0
  const ch = center?.offsetHeight ?? 0

  const seats = [...stage.querySelectorAll<HTMLElement>('.lt-seat')]
  // 지난번 카드 크기를 지우고 CSS 가 정한 너비를 읽는다
  applyCardStep(seats, [], CARD_STEPS[0])
  const natural = seats.map(el => parseFloat(getComputedStyle(el).getPropertyValue('--lt-cw')) || 0)
  const shape = { hx, hy, radius }
  // 한 카드 크기에서: 먼저 지금까지의 배치(레일 위 그대로), 겹치거나 카드 줄이 펠트 밖이면 카드 줄을 펠트 안으로 당긴 배치
  const tryStep = (s: number): { plan: SeatPlan; step: number; mode: SeatMode } => {
    let found = { plan: planSeats(seats, W, H, shape, cw, ch, 'rim'), step: s, mode: 'rim' as SeatMode }
    for (const mode of ['felt', 'felt-stay'] as const) {
      if (planScore(found.plan) === 0) break
      const plan = planSeats(seats, W, H, shape, cw, ch, mode)
      if (planScore(plan) < planScore(found.plan)) found = { plan, step: s, mode }
    }
    return found
  }
  let best = tryStep(0)
  let drawn = 0
  let lastKey = ''
  for (let s = 1; s < CARD_STEPS.length && planScore(best.plan) > 0; s++) {
    const step = CARD_STEPS[s]
    // 모든 자리가 이미 가장 작은 크기라 앞 단계와 같으면 건너뛴다
    const key = `${step.tight}:${natural.map(n => cardWidth(n, step.scale).toFixed(1)).join(',')}`
    if (key === lastKey) continue
    lastKey = key
    applyCardStep(seats, natural, step)
    drawn = s
    const tried = tryStep(s)
    if (planScore(tried.plan) < planScore(best.plan)) best = tried
  }
  // 점수가 가장 좋은 단계가 마지막으로 그린 단계가 아니면 그 단계로 되돌려 다시 잰다 (같은 크기라 같은 결과)
  if (best.step !== drawn) {
    applyCardStep(seats, natural, CARD_STEPS[best.step])
    best = { ...best, plan: planSeats(seats, W, H, shape, cw, ch, best.mode) }
  }
  const { boxes, center: shrunk } = best.plan

  for (const box of boxes) {
    box.el.style.left = `${Math.round(box.x + box.padLeft)}px`
    box.el.style.top = `${Math.round(box.y + box.padTop)}px`
  }

  let centerScale = 1
  if (center && shrunk) {
    centerScale = shrunk.scale
    center.style.top = `${Math.round(shrunk.top)}px`
    center.style.transform = `translate(-50%, -50%) scale(${shrunk.scale.toFixed(3)})`
  }

  // 승부: 팟이 이긴 사람에게 날아가는 거리. 이 승부(data-flight)에서 처음 한 번은 반드시 재고,
  // 그 뒤로는 날기 시작하기 전까지만 다시 잰다 (움직이는 팟의 화면 좌표로 다시 재면 1초마다 오는 갱신 때마다 목표가 바뀌어 팟이 튄다).
  // 모두 포기한 승부는 지연 0 이라 그려지자마자 날기 시작하므로 "처음 한 번"이 없으면 목표 없이 제자리로 난다
  const pot = stage.querySelector<HTMLElement>('.lt-pot[data-target]')
  const stack = pot?.querySelector<HTMLElement>('.lt-pot-stack')
  const target = pot ? stage.querySelector<HTMLElement>(`[data-seat="${pot.dataset.target}"] .lt-av-wrap`) : null
  if (pot && stack && target && (pot.dataset.measured !== pot.dataset.flight || !potFlightStarted(pot))) {
    const pr = stack.getBoundingClientRect()
    const tr = target.getBoundingClientRect()
    // 팟은 줄인 가운데 안에서 움직이므로, 화면 거리를 줄인 배율로 나눠야 이긴 사람 자리에 닿는다
    const dx = (tr.left + tr.width / 2 - (pr.left + pr.width / 2)) / centerScale
    const dy = (tr.top + tr.height / 2 - (pr.top + pr.height / 2)) / centerScale
    pot.style.setProperty('--lt-tx', `${Math.round(dx)}px`)
    pot.style.setProperty('--lt-ty', `${Math.round(dy)}px`)
    pot.dataset.measured = pot.dataset.flight
  }
}

/** 팟 날기 움직임이 지연을 지나 이미 움직이기 시작했는가 (지연 중에는 팟이 제자리라 그대로 잴 수 있다) */
function potFlightStarted(pot: HTMLElement): boolean {
  return pot.getAnimations().some(animation => {
    const timing = animation.effect?.getComputedTiming()
    if (!timing || timing.localTime === null || timing.localTime === undefined) return false
    return Number(timing.localTime) > Number(timing.delay ?? 0)
  })
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/** 움직임 줄이기 설정 (CSS 의 prefers-reduced-motion 과 같은 조건) */
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION_QUERY).matches)
}

/**
 * 실제 상태 변화가 있을 때만 새 움직임을 정한다 (게임 version 이 바뀔 때만 비교).
 * 첫 화면은 움직임 없이 그린다 (새로고침으로 진행 중인 판에 들어온 경우). 다만 대기실에서 게임이 시작되어
 * 이 화면이 처음 그려지는 경우(enteredFromLobby)는 카드 돌리기·한계 숫자를 재생한다
 */
function useTableMotion(game: LimitView, enteredFromLobby: boolean): TableMotion {
  const [track, setTrack] = useState<{ game: LimitView; motion: TableMotion }>(() => ({
    game,
    motion: enteredFromLobby ? ENTER_DEAL_MOTION : NO_MOTION,
  }))
  if (track.game.version !== game.version) {
    const motion = detectMotion(track.game, game, track.motion.id) ?? track.motion
    setTrack({ game, motion })
    return motion
  }
  return track.motion
}

/* ── 가운데 ── */

function Gauge({ sum, limit, motion }: { sum: number | null; limit: number; motion: TableMotion }) {
  const value = sum ?? 0
  const lo = Math.min(0, value)
  const hi = Math.max(limit + GAUGE_OVER_ROOM, value + 1)
  const pos = (v: number) => ((v - lo) / (hi - lo)) * 100
  const color = sum === null ? 'var(--lt-muted)' : gaugeColor(sum, limit)
  const over = sum !== null && sum > limit
  const ticks: number[] = []
  for (let v = lo + 1; v < hi; v++) ticks.push(v)
  const from = Math.min(pos(0), pos(value))
  const width = Math.abs(pos(value) - pos(0))
  const gap = sum === null ? null : over ? `한계보다 ${sum - limit} 많아요` : sum === limit ? '한계에 딱 맞았어요' : `한계까지 ${limit - sum}`
  const warm = sum !== null && sum / limit >= WARM_RATIO
  const meterProps =
    sum === null
      ? { role: 'img', 'aria-label': `한계 ${limit}` }
      : { role: 'meter', 'aria-valuemin': lo, 'aria-valuemax': hi, 'aria-valuenow': sum, 'aria-label': `내 합 ${sum}, 한계 ${limit}` }
  return (
    <div className={cn('lt-gauge', sum === null && 'is-watch')} style={{ '--lt-gauge': color } as CSSProperties} {...meterProps}>
      <div className="lt-limit-mark" style={{ left: `${pos(limit)}%` }} aria-hidden="true">
        <span className="lt-limit-word">한계</span>
        <span key={motion.kind === 'deal' ? motion.id : 'limit'} className={cn('lt-limit-num', motion.kind === 'deal' && 'anim-limit')}>
          {limit}
        </span>
      </div>
      <div className="lt-track" aria-hidden="true">
        <div className="lt-track-over" style={{ left: `${pos(limit)}%` }} />
        {ticks.map(v => (
          <i key={v} className="lt-tick" style={{ left: `${pos(v)}%` }} />
        ))}
        {sum !== null && <div className={cn('lt-fill', over && 'is-over')} style={{ left: `${from}%`, width: `${width}%` }} />}
        <div className="lt-limit-line" style={{ left: `${pos(limit)}%` }} />
        {sum !== null && (
          <span className="lt-sum-mark" style={{ left: `${pos(value)}%` }}>
            {sum}
          </span>
        )}
      </div>
      {sum !== null && (
        <div className={cn('lt-sum-text', warm && 'is-warm')} aria-hidden="true">
          <b>내 합 {sum}</b>
          <span className="lt-gap">{gap}</span>
        </div>
      )}
    </div>
  )
}

/** 가운데 단계 줄: 지금 단계와 누구 차례인지 (색이 아니라 글자로) */
function phaseTurn(game: LimitView, myId: string, nameOf: (id: string) => string): string | null {
  if (game.phase === 'reveal') {
    const alive = game.seats.filter(seat => !seat.eliminated).length
    const chosen = game.seats.filter(seat => seat.chosen).length
    return `${chosen}/${alive}명 고름`
  }
  if (game.turnId !== null) return game.turnId === myId ? '내 차례' : `${nameOf(game.turnId)} 님 차례`
  return null
}

function ResultLines({ game, nameOf }: { game: LimitView; nameOf: (id: string) => string }) {
  const result = shownResult(game)
  if (result === null) return null
  const names = result.winners.map(nameOf).join(', ')
  if (result.reason === 'all_folded') {
    return (
      <>
        <p className="lt-result-line" aria-live="polite">
          {result.winners.length > 0 ? `${names} 님만 남았어요` : '모두 포기했어요'}
        </p>
        {result.winners.length > 0 && <p className="lt-result-sub">카드 공개 없이 팟 {shownPot(game)}칩</p>}
      </>
    )
  }
  const totals = result.totals ?? {}
  const draw = result.winners.length > 1
  const allBusted = result.winners.length > 0 && result.winners.every(id => result.busted.includes(id))
  const top = result.winners[0]
  const bustedText = result.busted
    .filter(id => !result.winners.includes(id))
    .map(id => `${nameOf(id)} 님 한계 초과 (합 ${totals[id]})`)
    .join(', ')
  return (
    <>
      <p className="lt-result-line" aria-live="polite">
        {allBusted ? (
          '모두 한계를 넘어 무승부'
        ) : (
          <>
            {names} 님 {draw ? '무승부' : '승리'}
            {top !== undefined && totals[top] !== undefined && (
              <>
                {' '}
                · 합 <span className="lt-num-font">{totals[top]}</span>
              </>
            )}
          </>
        )}
      </p>
      {bustedText && <p className="lt-result-sub">{bustedText}</p>}
    </>
  )
}

interface CenterProps {
  room: RoomView
  game: LimitView
  seconds: number | null
  motion: TableMotion
  nameOf: (id: string) => string
}

function Center({ room, game, seconds, motion, nameOf }: CenterProps) {
  const result = shownResult(game)
  const playing = room.status === 'playing'
  const me = game.me
  const mySeat = me ? game.seats.find(seat => seat.id === me.id) : undefined
  // 관전자·탈락자는 내 합이 없다
  const sum = me && mySeat && !mySeat.eliminated && me.hand.length > 0 ? me.total : null
  const pot = shownPot(game)
  const discs = Math.min(POT_DISCS_MAX, Math.max(1, Math.ceil(pot / CHIPS_PER_DISC)))
  const winner = result?.winners[0]
  const flying = result !== null && motion.kind === 'showdown' && winner !== undefined
  const turn = phaseTurn(game, room.me.userId, nameOf)
  const betting = game.phase === 'bet1' || game.phase === 'bet2'
  const showdownTotal = phaseSeconds('showdown')
  const nextRatio = remainingRatio(seconds, showdownTotal)

  return (
    <div className="lt-center">
      <div className="lt-center-row">
        {/* 승부 결과가 나오면 덱은 자리만 남기고 숨긴다 (없애면 팟이 덱 자리만큼 옆으로 튄다) */}
        <div
          className={cn('lt-deck', result !== null && 'is-gone')}
          role={result === null ? 'img' : undefined}
          aria-label={result === null ? `남은 카드 ${game.deckCount}장` : undefined}
          aria-hidden={result === null ? undefined : true}
        >
          <div className="lt-deck-pile">
            <CardBack />
            <CardBack />
            <CardBack />
          </div>
          <span aria-hidden="true">{game.deckCount}장</span>
        </div>
        <div
          className={cn('lt-pot', flying && 'anim-fly', result !== null && !flying && 'is-paid')}
          data-target={flying ? winner : undefined}
          data-flight={flying ? motion.id : undefined}
          role="img"
          aria-label={`팟 ${pot}칩`}
        >
          <div className="lt-pot-stack" aria-hidden="true">
            {Array.from({ length: discs }, (_, i) => (
              <i key={i} className="lt-chip-disc" style={{ bottom: `${i * POT_DISC_STEP_PX}px` }} />
            ))}
          </div>
          <span className="lt-pot-num" aria-hidden="true">
            {pot}
          </span>
          <span className="lt-pot-label" aria-hidden="true">
            팟
          </span>
        </div>
      </div>
      {/* 끝난 판은 게이지(한계·내 합)를 숨긴다: 결과 줄과 순위가 남은 판의 정보이고, 가운데가 낮아져 팟·자리와 겹치지 않는다 */}
      {playing && <Gauge sum={sum} limit={game.limit} motion={motion} />}
      {result !== null ? (
        <>
          <ResultLines game={game} nameOf={nameOf} />
          {playing && game.phase === 'showdown' && seconds !== null && (
            <div
              className="lt-next"
              role="progressbar"
              aria-label="다음 라운드까지"
              aria-valuemin={0}
              aria-valuemax={showdownTotal ?? undefined}
              aria-valuenow={seconds}
              aria-valuetext={`다음 라운드까지 ${seconds}초`}
            >
              <span className="lt-next-bar" style={{ '--lt-p': nextRatio } as CSSProperties}>
                <i />
              </span>
              <span className="lt-next-text" aria-hidden="true">
                다음 라운드까지 {seconds}초
              </span>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="lt-phase" aria-live="polite">
            <b>{playing ? PHASE_LABELS[game.phase] : '게임 끝'}</b>
            {playing && turn ? ` · ${turn}` : ''}
          </p>
          {playing && betting && (
            <p className="lt-phase-sub">
              최고 베팅 {game.highest}칩 · 상한 {game.cap}칩
            </p>
          )}
        </>
      )}
    </div>
  )
}

/* ── 최근 행동 ── */

function LogItems({ game, nameOf }: { game: LimitView; nameOf: (id: string) => string }) {
  const recent = game.log.slice(-LOG_LINES).reverse()
  if (recent.length === 0) return <li className="lt-log-empty">아직 기록이 없어요.</li>
  return (
    <>
      {recent.map((entry, i) => {
        const prev = recent[i - 1]
        return (
          <li key={`${game.version}-${i}`} className={cn(prev && prev.round !== entry.round && 'is-new-round')}>
            <span className="lt-log-r">{entry.round}R</span>
            <span>{logLine(entry, nameOf)}</span>
          </li>
        )
      })}
    </>
  )
}

function DesktopLog({ game, nameOf }: { game: LimitView; nameOf: (id: string) => string }) {
  return (
    <aside className="lt-log-d" aria-labelledby="lt-log-title">
      <h2 id="lt-log-title" className="lt-log-title">
        최근 행동
      </h2>
      <ol className="lt-log-list">
        <LogItems game={game} nameOf={nameOf} />
      </ol>
    </aside>
  )
}

/** 휴대폰: 최근 행동 한 줄. 펼치면 테이블 위로 덮는 목록 */
function MobileLog({ game, nameOf }: { game: LimitView; nameOf: (id: string) => string }) {
  const latest = game.log.at(-1)
  return (
    <details className="lt-log-m">
      <summary>
        <span className="lt-sr-only">최근 행동: </span>
        {latest ? <span className="lt-log-r">{latest.round}R</span> : null}
        <span className="lt-latest">{latest ? logLine(latest, nameOf) : '아직 기록이 없어요.'}</span>
        <ChevronIcon />
      </summary>
      <ol className="lt-log-list">
        <LogItems game={game} nameOf={nameOf} />
      </ol>
    </details>
  )
}

/* ── 끝난 판 ── */

function FinalPanel({ room, game, nameOf }: { room: RoomView; game: LimitView; nameOf: (id: string) => string }) {
  const ranking: RankEntry[] | null = room.outcome?.kind === 'finished' ? room.outcome.ranking : game.ranking
  const sorted = ranking ? [...ranking].sort((a, b) => a.rank - b.rank) : null
  return (
    <div className="lt-dock-inner is-final">
      <p className="lt-final-msg" role="status">
        {outcomeMessage(room.outcome, true)}
      </p>
      {room.status === 'finished' && sorted && (
        <section className="lt-ranking" aria-labelledby="lt-ranking-title">
          <h2 id="lt-ranking-title" className="lt-ranking-title">
            최종 순위
          </h2>
          <ol className="lt-rank-list">
            {sorted.map(entry => {
              const seat = game.seats.find(s => s.id === entry.playerId)
              return (
                <li key={entry.playerId} className={cn('lt-rank-item', entry.rank === 1 && 'is-first')}>
                  <span className="lt-rank">{entry.rank}위</span>
                  <span className="lt-rank-name">{nameOf(entry.playerId)}</span>
                  {seat && !seat.eliminated && <span className="lt-rank-chips">칩 {seat.chips}</span>}
                  {seat?.forfeited && <span className="lt-tag is-over">기권</span>}
                </li>
              )
            })}
          </ol>
        </section>
      )}
    </div>
  )
}

/* ── 화면 ── */

interface GameScreenProps {
  room: RoomView
  game: LimitView
  /** 이 화면이 대기실에서 게임이 시작되면서 처음 그려졌는가 (첫 라운드 카드 돌리기를 재생한다) */
  enteredFromLobby: boolean
  busy: boolean
  seconds: number | null
  profileOf: (id: string) => MemberProfile | undefined
  nameOf: (id: string) => string
  onAction: (action: string, body?: object) => void
}

export default function GameScreen({ room, game, enteredFromLobby, busy, seconds, profileOf, nameOf, onAction }: GameScreenProps) {
  const stageRef = useRef<HTMLElement>(null)
  const motion = useTableMotion(game, enteredFromLobby)
  const reducedMotion = usePrefersReducedMotion()
  const playing = room.status === 'playing'
  const viewerId = room.me.userId
  const me = game.me
  const mySeat = me ? game.seats.find(seat => seat.id === me.id) : undefined
  const anchorIndex = Math.max(0, game.seats.findIndex(seat => seat.id === viewerId))
  const ratio = remainingRatio(seconds, phaseSeconds(game.phase))
  const count = game.seats.length
  const result = shownResult(game)
  // 진행 중인 판을 자리 없이(관전) 또는 탈락한 채로 보는 중
  const watching = playing && !(me && mySeat && !mySeat.eliminated)

  // 승부 연출 시간표: CSS 움직임(지연·길이)과 칩 숫자 바꾸는 시점이 같은 값을 쓴다
  const timeline = showdownTimeline(game, viewerId, anchorIndex)
  const timelineStyle = {
    '--lt-flip-dur': `${SHOWDOWN_FLIP_S}s`,
    '--lt-pot-d': `${timeline.potDelay.toFixed(2)}s`,
    '--lt-pot-dur': `${POT_FLY_S}s`,
    '--lt-pop-d': `${timeline.popDelay.toFixed(2)}s`,
    '--lt-pop-dur': `${WIN_POP_S}s`,
    '--lt-glow-d': `${timeline.glowDelay.toFixed(2)}s`,
    '--lt-glow-dur': `${WIN_GLOW_S}s`,
  } as CSSProperties

  // 칩 숫자: 승부 연출 중에는 이긴 사람의 칩을 직전 값으로 두었다가 팟이 도착하면 새 값으로 (서버 상태는 그대로, 표시만).
  // 움직임 줄이기 설정이면 바로 새 값. 새로고침으로 승부 중에 들어오면 움직임이 없으므로(NO_MOTION) 역시 바로 새 값
  const [releasedId, setReleasedId] = useState(0)
  const arrivalMs = Math.round(timeline.arrival * 1000)
  const holding = motion.kind === 'showdown' && !reducedMotion && releasedId !== motion.id
  useEffect(() => {
    if (motion.kind !== 'showdown' || reducedMotion) return
    const timer = setTimeout(() => setReleasedId(motion.id), arrivalMs)
    return () => clearTimeout(timer)
    // 같은 승부 안에서 다시 그려져도(1초마다 갱신) 의존값이 그대로라 타이머를 새로 걸지 않는다
  }, [motion.id, motion.kind, reducedMotion, arrivalMs])
  const heldChipsOf = (seatId: string): number | null => {
    if (!holding || !result?.winners.includes(seatId)) return null
    return motion.chipsBefore[seatId] ?? null
  }

  const relayout = useCallback(() => {
    if (stageRef.current) layoutStage(stageRef.current)
  }, [])

  // 그릴 때마다 자리 크기가 바뀔 수 있으므로(카드 추가, 글꼴) 매번 다시 놓는다. 자리 5개라 가볍다
  useLayoutEffect(() => {
    relayout()
  })

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const observer = new ResizeObserver(relayout)
    observer.observe(stage)
    let alive = true
    void document.fonts?.ready.then(() => {
      if (alive) relayout()
    })
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [relayout])

  return (
    <>
      <MobileLog game={game} nameOf={nameOf} />
      <section
        ref={stageRef}
        className={cn('lt-stage', count >= CROWDED_SEATS && 'is-crowded')}
        style={timelineStyle}
        aria-label="테이블"
      >
        <div className="lt-felt" aria-hidden="true" />
        <Center room={room} game={game} seconds={playing ? seconds : null} motion={motion} nameOf={nameOf} />
        {game.seats.map((seat, i) => {
          const angle = seatAngle(i, anchorIndex, count)
          return (
            <SeatTile
              key={seat.id}
              seat={seat}
              profile={profileOf(seat.id)}
              color={seatColor(i)}
              game={game}
              isMe={seat.id === viewerId}
              isHost={seat.id === room.hostId}
              showCards={!playing || seat.id !== viewerId}
              live={playing}
              angle={angle}
              order={(i - anchorIndex + count) % count}
              motion={motion}
              seconds={playing ? seconds : null}
              ratio={ratio}
              deadline={room.deadline}
              heldChips={heldChipsOf(seat.id)}
            />
          )
        })}
      </section>
      <DesktopLog game={game} nameOf={nameOf} />
      {/* 관전자·탈락자는 행동 칸이 안내 한 줄뿐이다 (휴대폰 가로에서는 넓은 오른쪽 칸 대신 최근 행동 줄 옆에 작게 둔다) */}
      <section className={cn('lt-dock', watching && 'is-watching')} aria-label="내 카드와 행동">
        {!playing ? (
          <FinalPanel room={room} game={game} nameOf={nameOf} />
        ) : me && mySeat && !mySeat.eliminated ? (
          <ActionDock game={game} me={me} mySeat={mySeat} busy={busy} seconds={seconds} motion={motion} nameOf={nameOf} onAction={onAction} />
        ) : (
          <div className="lt-dock-inner is-watch">
            <p className="lt-hint">
              {mySeat?.eliminated
                ? mySeat.forfeited
                  ? '기권해서 탈락했어요. 끝날 때까지 관전할 수 있어요.'
                  : '칩을 모두 잃어 탈락했어요. 끝날 때까지 관전할 수 있어요.'
                : '관전 중이에요. 다른 사람의 비공개 카드는 보이지 않아요.'}
            </p>
          </div>
        )}
      </section>
    </>
  )
}
