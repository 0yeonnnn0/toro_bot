// 한계선 테이블 화면 (/game/limit/:code). 디스코드 로그인 + 방을 만든 서버 멤버만 들어온다.
// 화면에 그리는 것은 서버가 보는 사람 기준으로 가려 보낸 RoomView 뿐이다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import ConfirmDialog from './ConfirmDialog'
import GameBoard, { GameDock } from './GameBoard'
import { errorMessage, loginErrorMessage, outcomeMessage } from './labels'
import Lobby from './Lobby'
import type { MemberProfile, RoomView } from './types'
import { useCountdown } from './useCountdown'
import { useLimitRoom } from './useLimitRoom'
import './limit.css'

const PAGE_TITLE = '한계선 · TORO'

type ConfirmKind = 'leave' | 'end'

function MessageScreen({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="lt-root">
      <div className="lt-panel lt-message">
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  )
}

function LoginScreen({ code }: { code: string }) {
  const [params] = useSearchParams()
  const loginError = params.get('login_error')
  const href = `/api/auth/discord?return_to=${encodeURIComponent(`/game/limit/${code}`)}`
  return (
    <MessageScreen title="한계선">
      <p className="lt-muted">디스코드 계정으로 로그인하면 방에 들어갈 수 있어요.</p>
      {loginError && (
        <p className="lt-error-text" role="alert">
          {loginErrorMessage(loginError)}
        </p>
      )}
      <a className="btn btn-primary" href={href}>
        {loginError ? '디스코드로 다시 로그인' : '디스코드로 로그인'}
      </a>
    </MessageScreen>
  )
}

/** 상단 제목 옆 정보: 게임 중이면 라운드와 기본 베팅, 아니면 대기실·방 코드 */
function headerMeta(room: RoomView): string {
  const game = room.game
  if (game && room.status !== 'lobby') return `${game.round}라운드 · 기본 ${game.ante}칩 · 방 ${room.code}`
  return `대기실 · 방 ${room.code}`
}

function RoomScreen({ code }: { code: string }) {
  const { room, error, connection, clockOffset, receivedAt, send } = useLimitRoom(code)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  // 같은 버튼 연타로 요청이 두 번 나가지 않게 (상태가 다시 그려지기 전에도 막는다)
  const inFlight = useRef(false)
  const seconds = useCountdown(room?.deadline ?? null, clockOffset, receivedAt)

  useEffect(() => {
    const previous = document.title
    document.title = PAGE_TITLE
    return () => {
      document.title = previous
    }
  }, [])

  const act = useCallback(
    async (action: string, body?: object) => {
      if (inFlight.current) return
      inFlight.current = true
      setBusy(true)
      const failure = await send(action, body)
      inFlight.current = false
      setBusy(false)
      if (failure) toast.error(errorMessage(failure))
    },
    [send],
  )

  const onAction = useCallback(
    (action: string, body?: object) => {
      void act(action, body)
    },
    [act],
  )

  if (error === 'login_required') return <LoginScreen code={code} />
  if (error === 'not_member') {
    return (
      <MessageScreen title="들어올 수 없는 방이에요">
        <p className="lt-muted">이 방을 만든 디스코드 서버 멤버만 들어올 수 있어요.</p>
      </MessageScreen>
    )
  }
  if (error === 'not_found') {
    return (
      <MessageScreen title="방이 없거나 끝났어요">
        <p className="lt-muted">디스코드에서 새 방을 만들어 주세요.</p>
      </MessageScreen>
    )
  }
  if (room === null) {
    return (
      <MessageScreen title="한계선">
        <p className="lt-muted" role="status">
          {error === 'network' ? '서버에 연결하지 못했어요. 다시 연결하는 중이에요.' : '방 정보를 불러오는 중이에요.'}
        </p>
      </MessageScreen>
    )
  }

  const profiles = new Map<string, MemberProfile>(room.seats.map(seat => [seat.userId, seat]))
  const profileOf = (id: string) => profiles.get(id)
  const nameOf = (id: string) => profiles.get(id)?.displayName ?? '알 수 없음'
  const game = room.game
  const live = room.status === 'lobby' || room.status === 'playing'
  const mySeat = game?.seats.find(seat => seat.id === room.me.userId)
  const canForfeit = room.status === 'playing' && mySeat !== undefined && !mySeat.eliminated
  const canEnd = room.me.isHost && live
  // 확인 창을 띄운 사이에 그 행동을 더 할 수 없게 되면(판이 끝남, 탈락, 방장이 바뀜) 창을 닫는다
  const confirmValid = (confirm === 'leave' && canForfeit) || (confirm === 'end' && canEnd)
  if (confirm !== null && !confirmValid) setConfirm(null)

  return (
    <div className="lt-root">
      <header className="lt-header">
        <div className="lt-wrap">
          <div className="lt-header-inner">
            <div className="lt-title">
              <h1>한계선</h1>
              <span className="lt-title-meta">{headerMeta(room)}</span>
            </div>
            <div className="lt-header-actions">
              {canForfeit && (
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirm('leave')}>
                  나가기
                </button>
              )}
              {canEnd && (
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirm('end')}>
                  게임 끝내기
                </button>
              )}
            </div>
          </div>
          {connection === 'polling' && (
            <p className="lt-notice" role="status">
              실시간 연결이 끊겨 2초마다 새로 고치고 있어요.
            </p>
          )}
          {error === 'network' && (
            <p className="lt-notice" role="status">
              서버와 연결이 불안정해요. 다시 연결하는 중이에요.
            </p>
          )}
        </div>
      </header>

      <div className="lt-wrap lt-main">
        {!live && (
          <section className="lt-panel" role="status">
            <p>{outcomeMessage(room.outcome, game !== null)}</p>
          </section>
        )}
        {room.status === 'lobby' && <Lobby room={room} busy={busy} onAction={onAction} />}
        {game && room.status !== 'lobby' && (
          <GameBoard room={room} game={game} seconds={seconds} profileOf={profileOf} nameOf={nameOf} />
        )}
      </div>

      {game && room.status === 'playing' && (
        <GameDock game={game} busy={busy} seconds={seconds} nameOf={nameOf} onAction={onAction} />
      )}

      <ConfirmDialog
        open={confirm === 'leave' && canForfeit}
        title="게임에서 기권할까요?"
        message="기권하면 남은 칩이 사라지고 탈락해요. 이번 라운드에 낸 칩은 팟에 남아요. 기권한 뒤에도 관전은 할 수 있어요."
        confirmLabel="기권하기"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null)
          onAction('leave')
        }}
      />
      <ConfirmDialog
        open={confirm === 'end' && canEnd}
        title={room.status === 'lobby' ? '방을 끝낼까요?' : '게임을 끝낼까요?'}
        message={
          room.status === 'lobby'
            ? '지금 끝내면 대기실이 닫히고 모두 나가게 돼요.'
            : '지금 끝내면 순위 없이 게임이 종료돼요. 되돌릴 수 없어요.'
        }
        confirmLabel="게임 끝내기"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null)
          onAction('end')
        }}
      />
    </div>
  )
}

export default function LimitTable() {
  const { code = '' } = useParams()
  const normalized = code.toUpperCase()
  // 방이 바뀌면 상태를 처음부터 다시 받는다
  return <RoomScreen key={normalized} code={normalized} />
}
