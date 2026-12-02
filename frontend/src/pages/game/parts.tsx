// 한계선 화면의 작은 조각: 카드 앞면·뒷면, 프로필 사진, 글자 배지.
import { cn } from '@/lib/utils'
import { cardText } from './labels'
import type { Card } from './types'

type CardSize = 'sm' | 'md' | 'lg'

/** 카드 테두리로 출처를 구분한다: 공개한 카드(파랑 실선), 히트 카드(노랑 점선), 그 밖(기본). 글자 설명도 함께 단다 */
type CardTone = 'plain' | 'revealed' | 'hit'

const TONE_LABELS: Record<CardTone, string> = {
  plain: '카드',
  revealed: '공개한 카드',
  hit: '히트 카드',
}

export function PlayingCard({ card, size = 'md', tone = 'plain' }: { card: Card; size?: CardSize; tone?: CardTone }) {
  return (
    <span
      role="img"
      aria-label={`${TONE_LABELS[tone]} ${cardText(card)}`}
      className={cn(
        'lt-card',
        `lt-card-${size}`,
        card < 0 && 'is-negative',
        tone === 'revealed' && 'is-revealed',
        tone === 'hit' && 'is-hit',
      )}
    >
      {cardText(card)}
    </span>
  )
}

/** 뒷면 카드 count장 (0 이하면 아무것도 그리지 않는다). 읽기 프로그램에는 장수만 한 번 알린다 */
export function CardBacks({ count, size = 'sm' }: { count: number; size?: CardSize }) {
  if (count <= 0) return null
  return (
    <span role="img" aria-label={`뒷면 카드 ${count}장`} className="lt-cards-inline">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={cn('lt-card', 'is-back', `lt-card-${size}`)} />
      ))}
    </span>
  )
}

export function Avatar({ name, url, size = 'md' }: { name: string; url: string | null; size?: 'sm' | 'md' }) {
  if (url) return <img src={url} alt="" className={cn('lt-avatar', `lt-avatar-${size}`)} />
  return (
    <span aria-hidden="true" className={cn('lt-avatar', `lt-avatar-${size}`)}>
      {name.slice(0, 1)}
    </span>
  )
}

type BadgeTone = 'muted' | 'accent' | 'red' | 'green' | 'amber'

/** 상태 표시 배지. 색만으로 뜻을 전하지 않도록 항상 글자를 쓴다 */
export function Badge({ children, tone = 'muted' }: { children: React.ReactNode; tone?: BadgeTone }) {
  return <span className={cn('lt-badge', tone !== 'muted' && `is-${tone}`)}>{children}</span>
}
