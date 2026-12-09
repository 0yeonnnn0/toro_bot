// 테이블 둘레의 자리 하나: 카드(뒷면·공개·히트, 승부 때는 손패 전체)와 이름판(프로필·칩·이번 라운드 칩·상태).
// 자리의 실제 위치(left/top)는 GameBoard 의 배치 계산이 정한다.
import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { Avatar, CardBack, CrownIcon, PlayingCard } from './parts'
import {
  SHOWDOWN_FLIP_S,
  hasTurns,
  hiddenCardCount,
  openedAtShowdown,
  plateOnTop,
  showdownFlipDelay,
  shownResult,
  type TableMotion,
} from './table'
import { AUTO_FORFEIT_TIMEOUTS, type LimitView, type MemberProfile, type SeatView } from './types'

/** 이 초 이하로 남으면 남은 시간 링을 경고색으로 (숫자도 함께 보인다) */
const URGENT_SECONDS = 10
/** 공개 카드가 차례로 뒤집히는 간격(초) */
const REVEAL_STAGGER_S = 0.18
const REVEAL_DELAY_S = 0.2
/** 새 라운드에 뒷면 카드가 돌려지는 간격(초) */
const DEAL_STAGGER_S = 0.08
/** 카드가 이 장수 이상이면 좁은 화면에서 카드를 한 단계 줄인다 (두 자리가 나란히 들어가게) */
const MANY_CARDS = 5

interface SeatTileProps {
  seat: SeatView
  profile: MemberProfile | undefined
  color: string
  game: LimitView
  isMe: boolean
  isHost: boolean
  /** 테이블 위에 이 자리의 카드를 그릴지 (보는 사람 본인의 카드는 아래에 크게 있으므로 그리지 않는다) */
  showCards: boolean
  /** 판이 진행 중인지 (끝난 판에는 "고르는 중"·"스테이" 같은 진행 상태와 이번 라운드 칩을 붙이지 않는다) */
  live: boolean
  angle: number
  /** 아래(나)에서 시계 방향으로 몇 번째 자리인지 (움직임 순서용) */
  order: number
  motion: TableMotion
  seconds: number | null
  /** 남은 시간 비율 0~1 */
  ratio: number
  /** 지금 단계·차례의 서버 마감 시각. 마감이 바뀌면 링을 새로 그려 이전 차례의 남은 비율에서 차오르지 않게 한다 */
  deadline: number | null
  /** 승부 연출 중(팟이 도착하기 전) 보여 줄 직전 칩. null 이면 서버 값 그대로 */
  heldChips: number | null
}

type TagTone = 'win' | 'over' | 'warn' | 'wait' | 'ok'

interface Tag {
  text: string
  tone: TagTone
  pop?: boolean
}

function seatTags(game: LimitView, seat: SeatView, live: boolean, motion: TableMotion): Tag[] {
  const tags: Tag[] = []
  const result = shownResult(game)
  const won = result?.winners.includes(seat.id) ?? false
  if (result && won) {
    const draw = result.winners.length > 1
    const payout = result.payouts[seat.id]
    tags.push({
      text: `${draw ? '무승부' : '승리'}${payout !== undefined ? ` +${payout}` : ''}`,
      tone: 'win',
      pop: motion.kind === 'showdown',
    })
  } else if (seat.forfeited) tags.push({ text: '기권', tone: 'over' })
  else if (seat.eliminated) tags.push({ text: '탈락', tone: 'over' })
  // 한계 초과는 카드 위 도장 대신 꼬리표로 판 바깥 모서리에 붙인다 (5장이어도 카드 숫자를 가리지 않게)
  else if (result?.busted.includes(seat.id)) tags.push({ text: '한계 초과', tone: 'over', pop: motion.kind === 'showdown' })
  else if (seat.folded) tags.push({ text: '포기', tone: 'wait' })
  else if (live && game.phase === 'reveal') tags.push(seat.chosen ? { text: '골랐음', tone: 'ok' } : { text: '고르는 중', tone: 'wait' })
  else if (live && seat.stayed && game.phase !== 'showdown') tags.push({ text: '스테이', tone: 'wait' })
  // 시간 초과 경고는 진행 중인 판에서만 (끝난 판에는 의미가 없다)
  if (live && !seat.eliminated && seat.timeoutStreak >= 1) {
    tags.push({ text: `시간 초과 ${seat.timeoutStreak}/${AUTO_FORFEIT_TIMEOUTS}`, tone: 'warn' })
  }
  return tags
}

function delay(seconds: number): CSSProperties {
  return { '--lt-d': `${seconds.toFixed(2)}s` } as CSSProperties
}

/** 승부 손패 뒤집기: 지연과 길이 모두 table.ts 의 승부 시간표 상수에서 */
function showdownFlipStyle(order: number, flipN: number): CSSProperties {
  return { ...delay(showdownFlipDelay(order, flipN)), '--lt-flip-dur': `${SHOWDOWN_FLIP_S}s` } as CSSProperties
}

interface SeatCardsProps {
  game: LimitView
  seat: SeatView
  order: number
  motion: TableMotion
  /** 보는 사람 본인의 자리 (끝난 판에서만 테이블 위에 카드를 그린다) */
  own: boolean
}

function SeatCards({ game, seat, order, motion, own }: SeatCardsProps) {
  const result = shownResult(game)
  // 승부: 손패 전체를 연다. 이미 공개했던 1장은 그대로, 나머지는 차례로 뒤집는다.
  // 끝난 판의 내 자리는 서버가 준 내 손패를 그대로 연다
  const ownHand = own && seat.hand !== null && seat.hand.length > 0
  if ((openedAtShowdown(game, seat) || ownHand) && seat.hand !== null) {
    const flipping = motion.kind === 'showdown' && !own
    const publicIndex = seat.revealed === null ? -1 : seat.hand.indexOf(seat.revealed)
    const total = result?.totals?.[seat.id]
    const won = result?.winners.includes(seat.id) ?? false
    const busted = result?.busted.includes(seat.id) ?? false
    return (
      <div className="lt-cards">
        {seat.hand.map((card, i) => {
          if (i === publicIndex) return <PlayingCard key={`o${i}`} card={card} tone="revealed" />
          // 뒤집히는 카드 중 몇 번째인지 (이미 공개한 1장은 건너뛴다)
          const flipN = i + 1 - (publicIndex >= 0 && publicIndex < i ? 1 : 0)
          return (
            <PlayingCard
              key={`o${i}`}
              card={card}
              className={cn('is-open', flipping && 'anim-flip')}
              style={flipping ? showdownFlipStyle(order, flipN) : undefined}
            />
          )
        })}
        {seat.hits.map((card, i) => (
          <PlayingCard key={`h${i}`} card={card} tone="hit" />
        ))}
        {total !== undefined && (
          <span className={cn('lt-total', won && 'is-win', busted && 'is-over')} role="img" aria-label={`합 ${total}`}>
            {total}
          </span>
        )}
      </div>
    )
  }
  if (seat.cardCount <= 0) return null
  const hidden = hiddenCardCount(seat)
  const dealing = motion.kind === 'deal'
  const flipReveal = motion.kind === 'reveal' && motion.revealed.includes(seat.id)
  const flipHit = motion.kind === 'hit' && motion.hitters.includes(seat.id)
  return (
    <div className="lt-cards">
      {Array.from({ length: hidden }, (_, i) => (
        <CardBack key={`b${i}`} className={cn(dealing && 'anim-deal-s')} style={delay(order * DEAL_STAGGER_S * 3 + i * DEAL_STAGGER_S)} />
      ))}
      {seat.revealed !== null && (
        <PlayingCard
          key="r"
          card={seat.revealed}
          tone="revealed"
          className={cn(flipReveal && 'anim-flip')}
          style={delay(REVEAL_DELAY_S + order * REVEAL_STAGGER_S)}
        />
      )}
      {seat.hits.map((card, i) => (
        <PlayingCard
          key={`h${i}`}
          card={card}
          tone="hit"
          className={cn(flipHit && i === seat.hits.length - 1 && 'anim-flip')}
          style={delay(REVEAL_DELAY_S)}
        />
      ))}
      {/* 카드 겹침 규칙(형제 선택자)이 깨지지 않게 맨 뒤에 둔다 */}
      {hidden > 0 && <span className="lt-sr-only">뒷면 카드 {hidden}장</span>}
    </div>
  )
}

export default function SeatTile(props: SeatTileProps) {
  const { seat, profile, color, game, isMe, isHost, showCards, live, angle, order, motion, seconds, ratio, deadline, heldChips } = props
  const name = profile?.displayName ?? '알 수 없음'
  const result = shownResult(game)
  const won = result?.winners.includes(seat.id) ?? false
  const busted = result?.busted.includes(seat.id) ?? false
  const isTurn = hasTurns(game.phase) && game.turnId === seat.id
  // 카드 고르기는 모두 동시에 하므로, 아직 고르지 않은 자리마다 남은 시간을 보인다
  const choosing = live && game.phase === 'reveal' && !seat.chosen && !seat.eliminated
  const timed = (isTurn || choosing) && seconds !== null
  const urgent = timed && seconds !== null && seconds <= URGENT_SECONDS
  const tags = seatTags(game, seat, live, motion)
  // 꼬리표는 판의 바깥쪽에: 위쪽 자리와, 테이블 위에 카드가 없는 내 자리는 판 위에 붙인다
  const tagsOnTop = plateOnTop(angle) || (isMe && !showCards)
  // 이번 라운드에 낸 칩은 진행 중인 판에서만 (방장이 판 중간에 끝내면 서버 값이 남아 있어도 숨긴다)
  const showBet = live && seat.contributed > 0 && result === null && !seat.eliminated
  const chips = heldChips ?? seat.chips
  const label = [
    `${name}${isMe ? ' (나)' : ''}`,
    seat.eliminated ? null : `칩 ${chips}`,
    showBet ? `이번 라운드 ${seat.contributed}칩` : null,
    isTurn ? '지금 차례' : null,
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <div
      role="group"
      aria-label={label}
      data-seat={seat.id}
      data-angle={angle}
      className={cn(
        'lt-seat',
        plateOnTop(angle) && 'plate-top',
        tagsOnTop && 'tags-top',
        isMe && 'is-me',
        isTurn && 'is-turn',
        (seat.folded || seat.eliminated) && 'is-out',
        won && 'is-winner',
        won && motion.kind === 'showdown' && 'anim-win',
        busted && 'is-busted',
        showCards && seat.cardCount >= MANY_CARDS && 'many-cards',
      )}
    >
      {showCards && <SeatCards game={game} seat={seat} order={order} motion={motion} own={isMe} />}
      <div className="lt-plate">
        <div className="lt-av-wrap">
          {timed && (
            <span
              key={deadline ?? 'none'}
              className={cn('lt-ring', urgent && 'is-urgent')}
              style={{ '--lt-p': ratio } as CSSProperties}
              aria-hidden="true"
            />
          )}
          <Avatar name={name} url={profile?.avatarUrl ?? null} color={color} />
          {timed && (
            <span className={cn('lt-secs', urgent && 'is-urgent')} role="img" aria-label={`남은 시간 ${seconds}초`}>
              {seconds}
            </span>
          )}
        </div>
        <div className="lt-who">
          <span className="lt-name">
            <span className="lt-name-text">{name}</span>
            {isMe && <span className="lt-me-tag">나</span>}
            {isHost && <CrownIcon />}
            {game.dealerId === seat.id && !seat.eliminated && (
              <span className="lt-dealer" role="img" aria-label="선" title="선">
                선
              </span>
            )}
          </span>
          {!seat.eliminated && (
            <span className="lt-stack">
              <i className="lt-coin" aria-hidden="true" />
              <span>{chips}</span>
            </span>
          )}
        </div>
        {showBet && (
          <span className="lt-bet" title="이번 라운드에 낸 칩" aria-hidden="true">
            <span>{seat.contributed}</span>
          </span>
        )}
        {tags.length > 0 && (
          <span className="lt-tags">
            {tags.map(tag => (
              <span key={tag.text} className={cn('lt-tag', `is-${tag.tone}`, tag.pop && 'anim-pop')}>
                {tag.text}
              </span>
            ))}
          </span>
        )}
      </div>
    </div>
  )
}
