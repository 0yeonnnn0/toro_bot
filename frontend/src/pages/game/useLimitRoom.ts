// Hit, Stay 방 상태를 받아 오는 훅.
// 처음 GET으로 상태를 받고 EventSource(SSE)로 갱신한다. SSE 오류가 연속 3번이면 2초 간격 GET으로 바꾼다.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoomStatus, RoomView } from './types'

export type RoomLoadError = 'login_required' | 'not_member' | 'not_found' | 'network'

/** 이 횟수만큼 SSE 오류가 이어지면 GET 반복으로 바꾼다 */
const SSE_MAX_CONSECUTIVE_ERRORS = 3
/** GET 반복 간격 */
const POLL_INTERVAL_MS = 2_000
/** GET 반복 중 SSE 를 다시 열어 보는 간격 */
const SSE_RETRY_INTERVAL_MS = 20_000
/** 이보다 작은 시계 차이는 무시한다 (Date 헤더가 초 단위라 생기는 오차보다 작게 고치지 않는다) */
const CLOCK_SKEW_IGNORE_MS = 1_000
/** Date 헤더는 초 단위로 잘리므로 그 초의 가운데로 본다 */
const DATE_HEADER_HALF_SECOND_MS = 500

/** 응답 상태 코드 중 다시 시도해도 소용없는 것 */
const TERMINAL_STATUS: Record<number, RoomLoadError> = {
  401: 'login_required',
  403: 'not_member',
  404: 'not_found',
}

export interface LimitRoomState {
  room: RoomView | null
  error: RoomLoadError | null
  connection: 'live' | 'polling'
  /** 마지막으로 방 상태를 받은 시각 (내 시계, ms). 카운트다운이 새 마감을 받은 순간부터 맞게 재도록 쓴다 */
  receivedAt: number
  /** 서버 시계 - 내 시계 (ms). 마감 카운트다운은 Date.now() + clockOffset 기준으로 잰다 */
  clockOffset: number
  /** 실패하면 서버 error 코드 (연결 실패는 "network"), 성공하면 null */
  send: (action: string, body?: object) => Promise<string | null>
}

/** 끝난 방(완료·중단·닫힘). 이 상태가 되면 더 바뀌지 않는다 */
export function isEndedStatus(status: RoomStatus): boolean {
  return status === 'finished' || status === 'aborted' || status === 'closed'
}

/**
 * 새 상태를 받아들일지. 늦게 도착한 옛 갱신은 버린다.
 * - 이미 끝난 방에 대기실·게임 중 상태가 오면 버린다 (끝난 방은 되살아나지 않는다).
 * - 게임이 보이는데 게임 없는 진행 중 상태가 오면 버린다 (시작 전의 옛 대기실 상태).
 * - 게임 version이 지금 보이는 것보다 작으면 버린다.
 * 그 밖의 방 단위 변화(대기실 등)는 도착 순서대로 받는다.
 */
function newer(current: RoomView | null, incoming: RoomView): RoomView {
  if (current === null || current.code !== incoming.code) return incoming
  const incomingEnded = isEndedStatus(incoming.status)
  if (isEndedStatus(current.status) && !incomingEnded) return current
  if (current.game !== null && incoming.game === null && !incomingEnded) return current
  if (current.game !== null && incoming.game !== null && incoming.game.version < current.game.version) return current
  return incoming
}

/** 응답의 Date 헤더로 서버 시계와의 차이를 어림한다. 알 수 없으면 null. */
function estimateOffset(res: Response, sentAt: number): number | null {
  const header = res.headers.get('Date')
  if (!header) return null
  const serverNow = Date.parse(header)
  if (Number.isNaN(serverNow)) return null
  const receivedAt = Date.now()
  const offset = serverNow + DATE_HEADER_HALF_SECOND_MS - (sentAt + receivedAt) / 2
  return Math.abs(offset) < CLOCK_SKEW_IGNORE_MS ? 0 : Math.round(offset)
}

async function readError(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json()
    if (typeof data === 'object' && data !== null && typeof (data as { error?: unknown }).error === 'string') {
      return (data as { error: string }).error
    }
  } catch {
    // 본문이 JSON이 아니면 상태 코드로만 판단한다
  }
  return TERMINAL_STATUS[res.status] ?? 'network'
}

export function useLimitRoom(code: string): LimitRoomState {
  const [room, setRoom] = useState<RoomView | null>(null)
  const [error, setError] = useState<RoomLoadError | null>(null)
  const [connection, setConnection] = useState<'live' | 'polling'>('live')
  const [clockOffset, setClockOffset] = useState(0)
  // 이 방이 끝난 상태를 한 번이라도 받았는지 (그 뒤의 not_found 는 결과 화면을 덮지 않는다)
  const endedRef = useRef(false)

  const roomUrl = `/api/game/limit/${encodeURIComponent(code)}`

  const [receivedAt, setReceivedAt] = useState(() => Date.now())

  const accept = useCallback((incoming: RoomView) => {
    setRoom(current => newer(current, incoming))
    setReceivedAt(Date.now())
  }, [])

  const noteOffset = useCallback((res: Response, sentAt: number) => {
    const offset = estimateOffset(res, sentAt)
    if (offset !== null) setClockOffset(offset)
  }, [])

  useEffect(() => {
    let stopped = false
    let source: EventSource | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let retryTimer: ReturnType<typeof setInterval> | null = null
    let sseErrors = 0

    const stopPolling = () => {
      if (pollTimer !== null) clearInterval(pollTimer)
      if (retryTimer !== null) clearInterval(retryTimer)
      pollTimer = null
      retryTimer = null
    }

    const stopAll = () => {
      stopped = true
      source?.close()
      source = null
      stopPolling()
    }

    /** 받은 상태를 반영한다. 끝난 방이면 더 받을 것이 없으므로 연결을 모두 닫는다. */
    const receive = (incoming: RoomView) => {
      accept(incoming)
      setError(null)
      if (isEndedStatus(incoming.status)) {
        endedRef.current = true
        stopAll()
      }
    }

    /** GET 한 번. 다시 시도해도 소용없는 오류(401·403·404)면 false. */
    const load = async (): Promise<boolean> => {
      const sentAt = Date.now()
      try {
        const res = await fetch(roomUrl, { cache: 'no-store' })
        if (stopped) return false
        if (res.ok) {
          const data = (await res.json()) as { room: RoomView }
          if (stopped) return false
          noteOffset(res, sentAt)
          receive(data.room)
          return !stopped
        }
        const terminal = TERMINAL_STATUS[res.status]
        if (terminal) {
          // 끝난 방은 서버가 얼마 뒤 지우므로, 그 뒤의 404 는 결과 화면을 덮지 않는다
          if (!(terminal === 'not_found' && endedRef.current)) setError(terminal)
          stopAll()
          return false
        }
      } catch {
        // 아래에서 연결 오류로 처리한다
      }
      if (!stopped) setError(current => current ?? 'network')
      return !stopped
    }

    /** SSE 를 연다 (이미 열려 있으면 아무것도 하지 않는다 — 동시에 둘을 열지 않는다). */
    const openStream = () => {
      if (stopped || source !== null) return
      const stream = new EventSource(`${roomUrl}/events`)
      source = stream
      /** 연결이 살아 있음을 확인했을 때: GET 반복을 멈추고 실시간으로 돌아간다 */
      const confirmLive = () => {
        sseErrors = 0
        if (pollTimer !== null || retryTimer !== null) stopPolling()
        setConnection('live')
      }
      stream.addEventListener('open', () => {
        if (!stopped && source === stream) confirmLive()
      })
      stream.addEventListener('state', event => {
        if (stopped || source !== stream) return
        confirmLive()
        let incoming: RoomView
        try {
          incoming = JSON.parse((event as MessageEvent<string>).data) as RoomView
        } catch {
          // 깨진 메시지 하나는 건너뛴다 (다음 갱신이 전체 상태를 다시 보낸다)
          return
        }
        receive(incoming)
      })
      stream.addEventListener('error', () => {
        if (stopped || source !== stream) return
        // GET 반복 중의 재시도가 실패하면 닫고 다음 재시도를 기다린다
        if (pollTimer !== null) {
          stream.close()
          source = null
          return
        }
        sseErrors += 1
        // 브라우저가 스스로 다시 붙지 않는 경우(CLOSED: 401·404 등)이거나 오류가 이어지면 GET 반복으로 바꾼다
        if (stream.readyState === EventSource.CLOSED || sseErrors >= SSE_MAX_CONSECUTIVE_ERRORS) {
          stream.close()
          source = null
          void load().then(ok => {
            if (ok) startPolling()
          })
        }
      })
    }

    const startPolling = () => {
      if (stopped || pollTimer !== null) return
      setConnection('polling')
      pollTimer = setInterval(() => {
        void load()
      }, POLL_INTERVAL_MS)
      retryTimer = setInterval(openStream, SSE_RETRY_INTERVAL_MS)
    }

    void load().then(ok => {
      if (ok) openStream()
    })

    return stopAll
  }, [roomUrl, accept, noteOffset])

  const send = useCallback(
    async (action: string, body: object = {}): Promise<string | null> => {
      const sentAt = Date.now()
      let res: Response
      try {
        res = await fetch(`${roomUrl}/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      } catch {
        return 'network'
      }
      if (res.ok) {
        try {
          const data = (await res.json()) as { room: RoomView }
          noteOffset(res, sentAt)
          accept(data.room)
          if (isEndedStatus(data.room.status)) endedRef.current = true
          return null
        } catch {
          return 'network'
        }
      }
      const code = await readError(res)
      // 로그인이 풀렸거나 방이 사라졌으면 화면 전체를 그 상태로 바꾼다
      if (code === 'not_found' && endedRef.current) return code
      if (code === 'login_required' || code === 'not_member' || code === 'not_found') setError(code)
      return code
    },
    [roomUrl, accept, noteOffset],
  )

  return { room, error, connection, clockOffset, receivedAt, send }
}
