// 테이블 둘레의 자리 하나: 프로필, 칩, 공개 카드·히트 카드·뒷면 카드, 상태 배지.
import { cn } from '@/lib/utils'
import { Avatar, Badge, CardBacks, PlayingCard } from './parts'
import { AUTO_FORFEIT_TIMEOUTS, type LimitView, type MemberProfile, type SeatView } from './types'

interface SeatTileProps {
  seat: SeatView
  profile: MemberProfile | undefined
  game: LimitView
  isMe: boolean
  isHost: boolean
}

/** 베팅·히트/스테이처럼 한 사람씩 차례가 있는 단계 */
function hasTurns(phase: LimitView['phase']): boolean {
  return phase === 'bet1' || phase === 'bet2' || phase === 'hitstay'
}

/** 승부(카드 비교)로 손패가 모두에게 열린 자리인가 */
function openedAtShowdown(game: LimitView, seat: SeatView): boolean {
  if (seat.hand === null) return false
  if (game.phase !== 'showdown' && game.phase !== 'finished') return false
  const totals = game.showdown?.reason === 'showdown' ? game.showdown.totals : null
  return totals !== null && totals !== undefined && seat.id in totals
}

/** 남에게 안 보이는 카드 장수 = 전체 - 히트 - 공개 1장 (음수가 되지 않게) */
function hiddenCardCount(seat: SeatView): number {
  return Math.max(0, seat.cardCount - seat.hits.length - (seat.revealed !== null ? 1 : 0))
}

export default function SeatTile({ seat, profile, game, isMe, isHost }: SeatTileProps) {
  const name = profile?.displayName ?? '알 수 없음'
  const isTurn = hasTurns(game.phase) && game.turnId === seat.id
  const opened = openedAtShowdown(game, seat)
  const showdown = game.phase === 'showdown' || game.phase === 'finished' ? game.showdown : null
  const payout = showdown?.payouts[seat.id]
  const won = showdown?.winners.includes(seat.id) ?? false
  const busted = showdown?.busted.includes(seat.id) ?? false
  const publicCards = [...(seat.revealed !== null ? [seat.revealed] : []), ...seat.hits]
  const publicSum = publicCards.reduce<number>((sum, card) => sum + card, 0)
  const total = opened ? game.showdown?.totals?.[seat.id] : undefined

  return (
    <div
      role="group"
      className={cn('lt-seat', isTurn && 'is-turn', (seat.folded || seat.eliminated) && 'is-out')}
      aria-label={`${name}${isMe ? ' (나)' : ''}${isTurn ? ', 지금 차례' : ''}`}
    >
      <div className="lt-seat-head">
        <Avatar name={name} url={profile?.avatarUrl ?? null} size="sm" />
        <span className="lt-seat-name">{name}</span>
      </div>

      <div className="lt-badges">
        {isTurn && <Badge tone="accent">차례</Badge>}
        {isMe && <Badge tone="accent">나</Badge>}
        {game.dealerId === seat.id && !seat.eliminated && <Badge>선</Badge>}
        {isHost && <Badge>방장</Badge>}
        {game.phase === 'reveal' && !seat.eliminated && (
          <Badge tone={seat.chosen ? 'green' : 'muted'}>{seat.chosen ? '골랐음' : '고르는 중'}</Badge>
        )}
        {seat.forfeited ? (
          <Badge tone="red">기권</Badge>
        ) : seat.eliminated ? (
          <Badge tone="red">탈락</Badge>
        ) : seat.folded ? (
          <Badge tone="red">포기</Badge>
        ) : seat.stayed ? (
          <Badge>스테이</Badge>
        ) : null}
        {!seat.eliminated && seat.timeoutStreak >= 1 && (
          <Badge tone="amber">
            시간 초과 {seat.timeoutStreak}/{AUTO_FORFEIT_TIMEOUTS}
          </Badge>
        )}
        {won && <Badge tone="green">{payout !== undefined ? `승리 +${payout}칩` : '승리'}</Badge>}
        {busted && <Badge tone="red">한계 초과</Badge>}
      </div>

      {!seat.eliminated && (
        <div className="lt-seat-stats">
          칩 {seat.chips} · 이번 라운드 {seat.contributed}
        </div>
      )}

      {opened && seat.hand !== null ? (
        <div className="lt-cards">
          {seat.hand.map((card, i) => (
            <PlayingCard key={`h${i}`} card={card} size="sm" />
          ))}
          {seat.hits.map((card, i) => (
            <PlayingCard key={`t${i}`} card={card} size="sm" tone="hit" />
          ))}
          {total !== undefined && <span className="lt-seat-stats">합 {total}</span>}
        </div>
      ) : (
        seat.cardCount > 0 && (
          <div className="lt-cards">
            {seat.revealed !== null && <PlayingCard card={seat.revealed} size="sm" tone="revealed" />}
            {seat.hits.map((card, i) => (
              <PlayingCard key={i} card={card} size="sm" tone="hit" />
            ))}
            <CardBacks count={hiddenCardCount(seat)} />
            {publicCards.length > 0 && <span className="lt-seat-stats">공개 합 {publicSum}</span>}
          </div>
        )
      )}
    </div>
  )
}
