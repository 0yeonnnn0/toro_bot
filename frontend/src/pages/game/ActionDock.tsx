// 화면 아래 고정 영역: 내 카드(합)와 행동 버튼. 버튼은 서버가 준 me.legal 기준으로만 활성화한다.
import { useState } from 'react'
import { Timer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { cardText } from './labels'
import { PlayingCard } from './parts'
import { AUTO_FORFEIT_TIMEOUTS, type LimitView, type SeatView } from './types'

/** 이 초 이하로 남으면 남은 시간을 빨갛게 (글자도 함께 보인다) */
const URGENT_SECONDS = 5

type Me = NonNullable<LimitView['me']>

export function TimeLeft({ seconds, label = '남은 시간' }: { seconds: number | null; label?: string }) {
  if (seconds === null) return null
  return (
    <span className={cn('lt-timer', seconds <= URGENT_SECONDS && 'is-urgent')}>
      <Timer size={14} aria-hidden="true" />
      {label} {seconds}초
    </span>
  )
}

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
  const [draft, setDraft] = useState(String(min))
  const value = Number(draft)
  const valid = draft.trim() !== '' && Number.isInteger(value) && value >= min && value <= max
  const shown = valid ? value : min

  return (
    <form
      className="lt-raise"
      onSubmit={event => {
        event.preventDefault()
        if (valid) onSubmit(value)
      }}
    >
      <label htmlFor="lt-raise-number">이번 라운드 총 {shown}칩까지 올리기</label>
      <div className="lt-raise-inputs">
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          value={shown}
          onChange={event => setDraft(event.target.value)}
          aria-label="레이즈 총액 슬라이더"
          disabled={min === max}
        />
        <input
          id="lt-raise-number"
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={draft}
          onChange={event => setDraft(event.target.value)}
          aria-describedby="lt-raise-help"
        />
      </div>
      <p id="lt-raise-help" className="lt-hint">
        {valid
          ? `지금까지 낸 ${contributed}칩에 ${value - contributed}칩을 더 내요. `
          : `${min}~${max} 사이의 정수를 넣어 주세요. `}
        가능한 총액 {min}~{max}칩
      </p>
      <div className="lt-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          취소
        </button>
        <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
          {valid ? `레이즈 (총 ${value}칩)` : '레이즈'}
        </button>
      </div>
    </form>
  )
}

interface ActionDockProps {
  game: LimitView
  me: Me
  mySeat: SeatView | undefined
  busy: boolean
  seconds: number | null
  nameOf: (id: string) => string
  onAction: (action: string, body?: object) => void
}

export default function ActionDock({ game, me, mySeat, busy, seconds, nameOf, onAction }: ActionDockProps) {
  // 레이즈 창을 연 차례. 차례가 바뀌면(최소·최대가 달라지면) 저절로 닫힌다
  const [raiseOpenFor, setRaiseOpenFor] = useState<string | null>(null)
  const { legal } = me
  const raiseKey = legal.raise ? `${game.round}-${game.phase}-${legal.raise.min}-${legal.raise.max}` : null
  const raiseOpen = raiseKey !== null && raiseOpenFor === raiseKey
  const myTurn = game.turnId === me.id
  const betting = game.phase === 'bet1' || game.phase === 'bet2'
  const contributed = mySeat?.contributed ?? 0
  const over = me.total > game.limit
  const turnName = game.turnId === null ? null : nameOf(game.turnId)
  const streak = mySeat?.timeoutStreak ?? 0
  // 한 번만 더 시간 초과되면 자동 기권되는 상태면 강하게 알린다
  const streakWarning =
    streak >= AUTO_FORFEIT_TIMEOUTS - 1 ? (
      <p className="lt-warning" role="alert">
        시간 초과 {streak}/{AUTO_FORFEIT_TIMEOUTS}번째예요. 한 번 더 시간 초과되면 자동 기권돼요.
      </p>
    ) : null

  const myCards = (
    <div className="lt-cards" aria-label="내 카드">
      {me.hand.map((card, i) => (
        <PlayingCard
          key={`h${i}`}
          card={card}
          size="md"
          tone={game.phase !== 'reveal' && me.chosenIndex === i ? 'revealed' : 'plain'}
        />
      ))}
      {(mySeat?.hits ?? []).map((card, i) => (
        <PlayingCard key={`t${i}`} card={card} size="md" tone="hit" />
      ))}
    </div>
  )

  const summary = (
    <div className="lt-dock-row">
      <span className="lt-hint">
        내 칩 {mySeat?.chips ?? 0} · 이번 라운드 낸 칩 {contributed}
      </span>
      {myTurn || (game.phase === 'reveal' && legal.reveal) ? <TimeLeft seconds={seconds} /> : null}
    </div>
  )

  // 공개할 카드 고르기: 내 3장이 곧 버튼이다
  if (game.phase === 'reveal') {
    const chosen = me.chosenIndex
    const aliveCount = game.seats.filter(seat => !seat.eliminated).length
    const chosenCount = game.seats.filter(seat => seat.chosen).length
    return (
      <>
        {streakWarning}
        <p className="lt-hint" aria-live="polite">
          {chosen === null
            ? '공개할 카드 1장을 골라요. 모두 고르면 한꺼번에 공개돼요.'
            : `${chosen + 1}번째 카드(${cardText(me.hand[chosen])})를 골랐어요. 다른 사람을 기다리는 중 (${chosenCount}/${aliveCount}명 고름)`}
        </p>
        <div className="lt-pick-row">
          {me.hand.map((card, i) => (
            <button
              key={i}
              type="button"
              className={cn('lt-pick', chosen === i && 'is-chosen')}
              disabled={!legal.reveal || chosen !== null || busy}
              aria-pressed={chosen === i}
              onClick={() => onAction('reveal', { cardIndex: i })}
            >
              <PlayingCard card={card} size="lg" tone={chosen === i ? 'revealed' : 'plain'} />
              {chosen === i ? '고른 카드' : `${i + 1}번째 공개`}
            </button>
          ))}
        </div>
        <div className="lt-dock-row">
          <span className="lt-my-total">합 {me.total}</span>
          {chosen === null && legal.reveal ? <TimeLeft seconds={seconds} /> : null}
        </div>
      </>
    )
  }

  let hint: string | null = null
  if (mySeat?.folded) hint = '이번 라운드는 포기했어요. 다음 라운드를 기다려요.'
  else if (betting && !myTurn && turnName) hint = `${turnName} 님이 베팅하는 중이에요.`
  else if (betting && myTurn && legal.raise === null) hint = '베팅 상한에 닿아 더 올릴 수 없어요.'
  else if (game.phase === 'hitstay' && mySeat?.stayed) hint = '스테이했어요. 다른 사람을 기다려요.'
  else if (game.phase === 'hitstay' && !myTurn && turnName) hint = `${turnName} 님이 히트/스테이를 고르는 중이에요.`
  else if (game.phase === 'hitstay' && myTurn) hint = '히트하면 카드 1장을 더 받아요 (모두에게 공개). 한계를 넘으면 그 라운드 최하위예요.'
  else if (game.phase === 'showdown') hint = '승부 결과를 확인하세요. 잠시 뒤 다음 라운드가 시작돼요.'

  return (
    <>
      <div className="lt-dock-row">
        {myCards}
        <span className={cn('lt-my-total', over && 'is-over')}>
          합 {me.total}
          {over ? ' · 한계 초과' : ''}
        </span>
      </div>
      {summary}
      {streakWarning}
      {myTurn && <p className="lt-status">내 차례예요</p>}
      {hint && <p className="lt-hint">{hint}</p>}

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
          onCancel={() => setRaiseOpenFor(null)}
        />
      )}

      {betting && !raiseOpen && (
        <div className="lt-actions">
          <button type="button" className="btn btn-primary" disabled={!legal.call || busy} onClick={() => onAction('call')}>
            {!legal.call ? '콜' : legal.callAmount > 0 ? `콜 ${legal.callAmount}칩` : '체크'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={legal.raise === null || busy}
            onClick={() => setRaiseOpenFor(raiseKey)}
          >
            레이즈
          </button>
          <button type="button" className="btn btn-ghost" disabled={!legal.fold || busy} onClick={() => onAction('fold')}>
            포기
          </button>
        </div>
      )}

      {game.phase === 'hitstay' && (
        <div className="lt-actions">
          <button type="button" className="btn btn-primary" disabled={!legal.hit || busy} onClick={() => onAction('hit')}>
            히트
          </button>
          <button type="button" className="btn btn-ghost" disabled={!legal.stay || busy} onClick={() => onAction('stay')}>
            스테이
          </button>
        </div>
      )}
    </>
  )
}
