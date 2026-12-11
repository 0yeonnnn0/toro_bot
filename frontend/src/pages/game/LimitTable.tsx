// Hit, Stay 테이블 화면 (/game/limit/:code). 디스코드 로그인 + 방을 만든 서버 멤버만 들어온다.
// 화면에 그리는 것은 서버가 보는 사람 기준으로 가려 보낸 RoomView 뿐이다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import ConfirmDialog from './ConfirmDialog'
import GameScreen from './GameBoard'
import { MAX_PLAYERS, errorMessage, loginErrorMessage, outcomeMessage } from './labels'
import Lobby from './Lobby'
import type { MemberProfile, RoomView } from './types'
import { useCountdown } from './useCountdown'
import { useLimitRoom } from './useLimitRoom'
import './limit.css'

const PAGE_TITLE = 'Hit, Stay · TORO'

type ConfirmKind = 'leave' | 'end'

function MessageScreen({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="lt-root lt-page-root">
      <div className="lt-panel lt-message">
        <h1 className="lt-wordmark">{title}</h1>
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
    <MessageScreen title="Hit, Stay">
      <p className="lt-muted">디스코드 계정으로 로그인하면 방에 들어갈 수 있어요.</p>
      {loginError && (
        <p className="lt-error-text" role="alert">
          {loginErrorMessage(loginError)}
        </p>
      )}
      <a className="lt-btn is-primary" href={href}>
        {loginError ? '디스코드로 다시 로그인' : '디스코드로 로그인'}
      </a>
    </MessageScreen>
  )
}

/** 연결 안내 한 줄. 서버에 닿지 않는 것(network)이 실시간만 끊긴 것(polling)보다 심각하므로 먼저. 문제가 없으면 빈 글자 */
function connectionNotice(connection: 'live' | 'polling', error: string | null): string {
  if (error === 'network') return '서버와 연결이 불안정해요. 다시 연결하는 중이에요.'
  if (connection === 'polling') return '실시간 연결이 끊겨 2초마다 새로 고치고 있어요.'
  return ''
}

/** 상단 제목 옆 정보: 게임 중이면 라운드와 기본 베팅, 아니면 대기실. 방 코드는 휴대폰에서 숨긴다 */
function HeaderMeta({ room }: { room: RoomView }) {
  const game = room.game
  return (
    <span className="lt-round-meta">
      {game && room.status !== 'lobby' ? `${game.round}라운드 · 기본 ${game.ante}칩` : '대기실'}
      <span className="lt-code"> · 방 {room.code}</span>
    </span>
  )
}

function RoomScreen({ code }: { code: string }) {
  const { room, error, connection, clockOffset, receivedAt, send } = useLimitRoom(code)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null)
  // 같은 버튼 연타로 요청이 두 번 나가지 않게 (상태가 다시 그려지기 전에도 막는다)
  const inFlight = useRef(false)
  const seconds = useCountdown(room?.deadline ?? null, clockOffset, receivedAt)
  // 이 화면에서 대기실 → 게임 시작을 직접 봤는가 (그때만 첫 라운드 카드 돌리기를 재생한다. 새로고침으로 들어온 판은 생략)
  const [lastStatus, setLastStatus] = useState(room?.status ?? null)
  const [enteredFromLobby, setEnteredFromLobby] = useState(false)
  if (room !== null && room.status !== lastStatus) {
    setLastStatus(room.status)
    if (lastStatus === 'lobby' && room.status === 'playing') setEnteredFromLobby(true)
  }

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

  // 방 화면에 들어오면 = 참가. 처음 받은 상태가 대기실이고 빈 자리가 있으면 한 번 자동 참가한다.
  // 한 화면에서 한 번만 시도한다: 자리가 다 찼거나(동시에 들어와 자리를 놓친 경우 포함) 뒤에 스스로 나갔으면
  // [참가하기]로만 들어간다. 스스로 나간 뒤 새로고침한 화면의 자동 참가는 서버가 무시한다.
  // 실패(자리 놓침 등)는 알리지 않는다: 화면에 [참가하기]·관전 안내가 그대로 남는다.
  const autoJoinTried = useRef(false)
  useEffect(() => {
    if (room === null || autoJoinTried.current) return
    autoJoinTried.current = true
    if (room.status !== 'lobby' || room.me.seated || room.seats.length >= MAX_PLAYERS || inFlight.current) return
    inFlight.current = true
    void send('join', { auto: true }).finally(() => {
      inFlight.current = false
    })
  }, [room, send])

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
      <MessageScreen title="Hit, Stay">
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

  const inGame = game !== null && room.status !== 'lobby'

  return (
    <div className={cn('lt-root', inGame ? 'lt-game' : 'lt-page-root', inGame && !live && 'is-ended')}>
      <header className="lt-top">
        <div className="lt-brand">
          <h1 className="lt-wordmark">Hit, Stay</h1>
          <HeaderMeta room={room} />
        </div>
        <div className="lt-top-actions">
          {canForfeit && (
            <button type="button" className="lt-btn-quiet" disabled={busy} onClick={() => setConfirm('leave')}>
              나가기
            </button>
          )}
          {canEnd && (
            <button type="button" className="lt-btn-quiet" disabled={busy} onClick={() => setConfirm('end')}>
              게임 끝내기
            </button>
          )}
        </div>
      </header>
      {/* 연결 안내는 한 줄만 (더 심각한 쪽). 게임 화면에서는 머리글 아래에 겹쳐 띄워 테이블 크기를 바꾸지 않는다 */}
      <p className="lt-notice" role="status">
        {connectionNotice(connection, error)}
      </p>

      {game !== null && inGame ? (
        <GameScreen
          room={room}
          game={game}
          enteredFromLobby={enteredFromLobby}
          busy={busy}
          seconds={seconds}
          profileOf={profileOf}
          nameOf={nameOf}
          onAction={onAction}
        />
      ) : (
        <div className="lt-page">
          {!live && (
            <section className="lt-panel" role="status">
              <p>{outcomeMessage(room.outcome, game !== null)}</p>
            </section>
          )}
          {room.status === 'lobby' && <Lobby room={room} busy={busy} onAction={onAction} />}
        </div>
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
