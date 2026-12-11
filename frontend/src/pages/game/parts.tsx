// Hit, Stay 화면의 작은 조각: 카드 앞면·뒷면, 프로필, 글자 배지, 아이콘.
import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { cardText } from './labels'
import type { Card } from './types'

/** 카드 테두리로 출처를 구분한다: 공개한 카드(청록), 히트 카드(황동), 그 밖(기본). 글자 설명도 함께 단다 */
export type CardTone = 'plain' | 'revealed' | 'hit'

const TONE_LABELS: Record<CardTone, string> = {
  plain: '카드',
  revealed: '공개한 카드',
  hit: '히트 카드',
}

interface PlayingCardProps {
  card: Card
  tone?: CardTone
  /** 읽기 프로그램에 알릴 이름 (없으면 tone 기본 이름) */
  label?: string
  className?: string
  style?: CSSProperties
}

/** 상아색 카드 앞면. 크기는 부모의 --lt-cw(카드 너비)로 정한다 */
export function PlayingCard({ card, tone = 'plain', label, className, style }: PlayingCardProps) {
  const text = cardText(card)
  return (
    <span
      role="img"
      aria-label={`${label ?? TONE_LABELS[tone]} ${text}`}
      className={cn(
        'lt-card',
        'is-face',
        card < 0 && 'is-neg',
        tone === 'revealed' && 'is-public',
        tone === 'hit' && 'is-hit',
        className,
      )}
      style={style}
    >
      <span className="lt-idx" aria-hidden="true">
        {text}
      </span>
      <span className="lt-num" aria-hidden="true">
        {text}
      </span>
      <span className="lt-idx is-br" aria-hidden="true">
        {text}
      </span>
    </span>
  )
}

/** 자줏빛 뒷면 카드 한 장 (읽기 프로그램에는 따로 장수를 알린다) */
export function CardBack({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" className={cn('lt-card', 'is-back', className)} style={style} />
}

/** 프로필 사진, 없으면 이름 첫 글자를 자리 색 동그라미에 */
export function Avatar({ name, url, color, className }: { name: string; url: string | null; color: string; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('lt-av', className)} style={{ '--lt-c': color } as CSSProperties}>
      {url ? <img src={url} alt="" /> : name.slice(0, 1)}
    </span>
  )
}

type BadgeTone = 'muted' | 'accent' | 'red' | 'green' | 'amber'

/** 상태 표시 배지. 색만으로 뜻을 전하지 않도록 항상 글자를 쓴다 */
export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: BadgeTone }) {
  return <span className={cn('lt-badge', tone !== 'muted' && `is-${tone}`)}>{children}</span>
}

/** 방장 표시 (왕관) */
export function CrownIcon() {
  return (
    <svg className="lt-icon" viewBox="0 0 16 16" role="img" aria-label="방장">
      <title>방장</title>
      <path fill="currentColor" d="M2 5l3 3 3-5 3 5 3-3-1.2 7H3.2z" />
    </svg>
  )
}

export function ChevronIcon() {
  return (
    <svg className="lt-chev" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}
