// 화면 아래 행동 영역: 내 카드(크게)와 행동 버튼. 버튼은 서버가 준 me.legal 기준으로만 활성화한다.
// 레이즈 금액 고르기는 넓은 화면에선 버튼 자리에, 휴대폰에선 아래에서 올라오는 시트로 보인다.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { cardText } from './labels'
import { PlayingCard } from './parts'
import { shownResult, type TableMotion } from './table'
import { AUTO_FORFEIT_TIMEOUTS, type LimitView, type SeatView } from './types'

type Me = NonNullable<LimitView['me']>

/** 새 라운드에 내 카드가 한 장씩 오는 간격(초) */
const DEAL_STAGGER_S = 0.09

interface RaiseControlProps {
  min: number
  max: number
  contributed: number
  busy: boolean
  onSubmit: (total: number) => void
  onCancel: () => void
}

/** 레이즈 금액 고르기. 숫자는 "이번 라운드에 낼 누적 총액"이다 (서버 raise.total 과 같은 뜻). */
function RaiseControl({ min, max, contributed, busy, onSubmit, onCancel }: RaiseControlProps) {
  const [value, setValue] = useState(min)
  const rangeRef = useRef<HTMLInputElement>(null)
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)))
  const half = clamp((min + max) / 2)

  useEffect(() => {
    // 휴대폰에서 키보드가 올라오지 않도록 숫자 칸이 아닌 슬라이더에 초점을 둔다
    rangeRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <>
      {/* 휴대폰 시트의 뒤 배경 (누르면 닫힘). 넓은 화면에서는 보이지 않는다 */}
      <div className="lt-sheet-backdrop" aria-hidden="true" onClick={onCancel} />
      <form
        className="lt-raise"
        aria-label="레이즈 금액 고르기"
        onSubmit={event => {
          event.preventDefault()
          onSubmit(value)
        }}
      >
        <span className="lt-sheet-grip" aria-hidden="true" />
        <div className="lt-raise-head">
          <label htmlFor="lt-raise-range">이번 라운드 총</label>
          <output htmlFor="lt-raise-range" aria-live="polite">
            {value}칩
          </output>
        </div>
        <input
          ref={rangeRef}
          id="lt-raise-range"
          type="range"
          min={min}
          max={max}
          step={1}
          value={value}
          onChange={event => setValue(clamp(Number(event.target.value)))}
          aria-label="레이즈 총액 슬라이더"
          aria-describedby="lt-raise-help"
          disabled={min === max}
        />
        <div className="lt-quick">
          <button type="button" aria-label="1칩 줄이기" disabled={value <= min} onClick={() => setValue(clamp(value - 1))}>
            −
          </button>
          <button type="button" onClick={() => setValue(min)}>
            최소 {min}
          </button>
          <button type="button" onClick={() => setValue(half)}>
            절반
          </button>
          <button type="button" onClick={() => setValue(max)}>
            최대 {max}
          </button>
          <button type="button" aria-label="1칩 늘리기" disabled={value >= max} onClick={() => setValue(clamp(value + 1))}>
            +
          </button>
        </div>
        <p id="lt-raise-help" className="lt-raise-help">
          지금까지 낸 {contributed}칩에 {value - contributed}칩을 더 내요. 가능한 총액 {min}~{max}칩
        </p>
        <div className="lt-buttons is-two">
          <button type="button" className="lt-btn is-fold" onClick={onCancel}>
            취소
          </button>
          <button type="submit" className="lt-btn is-primary" disabled={busy}>
            레이즈 (총 {value}칩)
          </button>
        </div>
      </form>
    </>
  )
}

interface ActionDockProps {
  game: LimitView
  me: Me
  mySeat: SeatView | undefined
  busy: boolean
  seconds: number | null
  motion: TableMotion
  nameOf: (id: string) => string
  onAction: (action: string, body?: object) => void
}

function dealStyle(i: number): CSSProperties {
  return { '--lt-d': `${(0.15 + i * DEAL_STAGGER_S).toFixed(2)}s` } as CSSProperties
}

/** 승부 화면에서 아래에 보이는 한 줄 안내 */
function showdownHint(game: LimitView, nameOf: (id: string) => string): string {
  const result = shownResult(game)
  if (result === null) return '승부 결과를 확인하세요. 잠시 뒤 다음 라운드가 시작돼요.'
  const pot = Object.values(result.payouts).reduce((sum, n) => sum + n, 0)
  const names = result.winners.map(nameOf).join(', ')
  if (result.winners.length === 0) return '모두 포기했어요. 잠시 뒤 다음 라운드가 시작돼요.'
  if (result.reason === 'all_folded') return `${names} 님만 남아 카드 공개 없이 팟 ${pot}칩을 가져가요. 곧 다음 라운드가 시작돼요.`
  if (result.winners.length > 1) return `${names} 님이 팟 ${pot}칩을 나눠 가져가요. 곧 다음 라운드가 시작돼요.`
  return `${names} 님이 팟 ${pot}칩을 가져가요. 곧 다음 라운드가 시작돼요.`
}

export default function ActionDock({ game, me, mySeat, busy, seconds, motion, nameOf, onAction }: ActionDockProps) {
  // 레이즈 창을 연 차례. 차례가 바뀌면(최소·최대가 달라지면) 저절로 닫힌다
  const [raiseOpenFor, setRaiseOpenFor] = useState<string | null>(null)
  const raiseButtonRef = useRef<HTMLButtonElement>(null)
  const closeRaise = () => {
    setRaiseOpenFor(null)
    // 레이즈 창을 닫으면 초점을 [레이즈] 버튼으로 돌려준다
    requestAnimationFrame(() => raiseButtonRef.current?.focus({ preventScroll: true }))
  }
  const { legal } = me
  const raiseKey = legal.raise ? `${game.round}-${game.phase}-${legal.raise.min}-${legal.raise.max}` : null
  const raiseOpen = raiseKey !== null && raiseOpenFor === raiseKey
  const myTurn = game.turnId === me.id
  const betting = game.phase === 'bet1' || game.phase === 'bet2'
  const reveal = game.phase === 'reveal'
  const contributed = mySeat?.contributed ?? 0
  const turnName = game.turnId === null ? null : nameOf(game.turnId)
  const streak = mySeat?.timeoutStreak ?? 0
  const hits = mySeat?.hits ?? []
  const chosen = me.chosenIndex
  const dealing = motion.kind === 'deal'
  const hitting = motion.kind === 'hit' && motion.hitters.includes(me.id)

  // 내 카드: 카드 고르기 단계에서는 카드가 곧 버튼이다
  const hand = (
    <div
      className={cn('lt-hand', reveal && 'is-picking')}
      aria-label="내 카드"
      role="group"
      // 카드가 많아지면(히트) 화면 폭에 맞춰 카드를 줄인다 (가로 넘침 방지)
      style={{ '--lt-n': me.hand.length + hits.length } as CSSProperties}
    >
      {me.hand.map((card, i) => {
        if (reveal) {
          return (
            <div key={`h${i}`} className="lt-hand-slot">
              <button
                type="button"
                className={cn('lt-pick', chosen === i && 'is-chosen')}
                disabled={!legal.reveal || chosen !== null || busy}
                aria-pressed={chosen === i}
                onClick={() => onAction('reveal', { cardIndex: i })}
              >
                <span className={cn('lt-hand-tag', chosen === i && 'is-public')}>{chosen === i ? '고른 카드' : `${i + 1}번째 공개`}</span>
                <PlayingCard
                  card={card}
                  tone={chosen === i ? 'revealed' : 'plain'}
                  className={cn(dealing && 'anim-deal')}
                  style={dealStyle(i)}
                />
              </button>
            </div>
          )
        }
        const isPublic = chosen === i
        return (
          <div key={`h${i}`} className="lt-hand-slot">
            <span className={cn('lt-hand-tag', isPublic && 'is-public')} aria-hidden="true">
              {isPublic ? '공개' : ''}
            </span>
            <PlayingCard
              card={card}
              tone={isPublic ? 'revealed' : 'plain'}
              label={isPublic ? '공개한 내 카드' : '내 카드'}
              className={cn(dealing && 'anim-deal')}
              style={dealStyle(i)}
            />
          </div>
        )
      })}
      {hits.map((card, i) => (
        <div key={`t${i}`} className="lt-hand-slot">
          <span className="lt-hand-tag is-hit" aria-hidden="true">
            히트
          </span>
          <PlayingCard card={card} tone="hit" className={cn(hitting && i === hits.length - 1 && 'anim-deal')} style={dealStyle(0)} />
        </div>
      ))}
    </div>
  )

  // 한 번만 더 시간 초과되면 자동 기권되는 상태면 강하게 알린다
  const streakWarning =
    streak >= AUTO_FORFEIT_TIMEOUTS - 1 ? (
      <p className="lt-warning" role="alert">
        <span className="lt-warn-long">
          시간 초과 {streak}/{AUTO_FORFEIT_TIMEOUTS}번째예요. 한 번 더 시간 초과되면 자동 기권돼요.
        </span>
        {/* 휴대폰에서는 한 줄로 (읽기 프로그램은 위의 긴 문장을 읽는다) */}
        <span className="lt-warn-short" aria-hidden="true">
          시간 초과 {streak}/{AUTO_FORFEIT_TIMEOUTS} · 한 번 더 넘기면 자동 기권돼요
        </span>
      </p>
    ) : null

  const timeText = (show: boolean) =>
    show && seconds !== null ? <span className={cn('lt-hint-time', seconds <= 10 && 'is-urgent')}>{seconds}초</span> : null

  let hint: ReactNode = null
  let buttons: ReactNode = null

  if (reveal) {
    const aliveCount = game.seats.filter(seat => !seat.eliminated).length
    const chosenCount = game.seats.filter(seat => seat.chosen).length
    hint = (
      <>
        <span aria-live="polite">
          {chosen === null
            ? '공개할 카드 1장을 골라요. 모두 고르면 한꺼번에 공개돼요.'
            : `${chosen + 1}번째 카드(${cardText(me.hand[chosen])})를 골랐어요. 다른 사람을 기다리는 중 (${chosenCount}/${aliveCount}명 고름)`}
        </span>
        {timeText(chosen === null && legal.reveal)}
      </>
    )
  } else {
    let text: string | null = null
    if (mySeat?.folded && game.phase !== 'showdown') text = '이번 라운드는 포기했어요. 다음 라운드를 기다려요.'
    else if (betting && !myTurn && turnName) text = `${turnName} 님이 베팅하는 중이에요.`
    else if (betting && myTurn && legal.raise === null) text = '베팅 상한에 닿아 더 올릴 수 없어요.'
    else if (game.phase === 'hitstay' && mySeat?.stayed) text = '스테이했어요. 다른 사람을 기다려요.'
    else if (game.phase === 'hitstay' && !myTurn && turnName) text = `${turnName} 님이 히트/스테이를 고르는 중이에요.`
    else if (game.phase === 'hitstay' && myTurn) text = '히트하면 카드 1장을 더 받아요 (모두에게 공개). 한계를 넘으면 그 라운드 최하위예요.'
    else if (game.phase === 'showdown') text = showdownHint(game, nameOf)
    hint = (
      <>
        {myTurn && <b>내 차례예요. </b>}
        {text}
        {timeText(myTurn)}
      </>
    )
  }

  if (betting) {
    buttons = (
      <div className="lt-buttons">
        <button type="button" className="lt-btn is-fold" disabled={!legal.fold || busy} onClick={() => onAction('fold')}>
          포기
        </button>
        <button
          ref={raiseButtonRef}
          type="button"
          className="lt-btn"
          disabled={legal.raise === null || busy}
          onClick={() => setRaiseOpenFor(raiseKey)}
          aria-expanded={raiseOpen}
        >
          레이즈
          {legal.raise && (
            <small>
              {legal.raise.min}~{legal.raise.max}칩
            </small>
          )}
        </button>
        <button type="button" className="lt-btn is-primary" disabled={!legal.call || busy} onClick={() => onAction('call')}>
          {!legal.call ? '콜' : legal.callAmount > 0 ? `콜 ${legal.callAmount}칩` : '체크'}
        </button>
      </div>
    )
  } else if (game.phase === 'hitstay') {
    buttons = (
      <div className="lt-buttons is-two">
        <button type="button" className="lt-btn" disabled={!legal.stay || busy} onClick={() => onAction('stay')}>
          스테이
        </button>
        <button type="button" className="lt-btn is-hit" disabled={!legal.hit || busy} onClick={() => onAction('hit')}>
          히트
          <small>덱 {game.deckCount}장</small>
        </button>
      </div>
    )
  }

  return (
    <div className="lt-dock-inner">
      {hand}
      <div className={cn('lt-act', raiseOpen && 'is-raising')}>
        {streakWarning}
        <p className="lt-hint">{hint}</p>
        {buttons}
        {betting && raiseOpen && legal.raise && (
          <RaiseControl
            key={raiseKey}
            min={legal.raise.min}
            max={legal.raise.max}
            contributed={contributed}
            busy={busy}
            onSubmit={total => {
              setRaiseOpenFor(null)
              onAction('raise', { total })
            }}
            onCancel={closeRaise}
          />
        )}
      </div>
    </div>
  )
}
