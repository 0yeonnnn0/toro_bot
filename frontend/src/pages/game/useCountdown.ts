// 서버 마감 시각(ms epoch)까지 남은 초. 서버와 내 시계 차이(clockOffset)를 반영하고 음수는 0으로 둔다.
import { useEffect, useState } from 'react'

/** 화면 갱신 간격 (초 단위 표시가 늦게 바뀌지 않도록 1초보다 짧게) */
const TICK_MS = 250

/**
 * receivedAt: 마지막으로 방 상태를 받은 시각 (내 시계). 마감이 없는 동안은 시계가 멈춰 있으므로,
 * 새 마감과 함께 온 이 시각을 함께 써서 첫 화면부터 맞는 초를 보인다.
 */
export function useCountdown(deadline: number | null, clockOffset: number, receivedAt: number): number | null {
  const [tick, setTick] = useState(() => Date.now())

  useEffect(() => {
    if (deadline === null) return
    const timer = setInterval(() => setTick(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [deadline])

  if (deadline === null) return null
  const now = Math.max(tick, receivedAt)
  return Math.max(0, Math.ceil((deadline - (now + clockOffset)) / 1000))
}
