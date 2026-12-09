// 대기실: 참가자 목록(준비 상태), 참가자는 [준비]/[준비 완료]·[나가기], 관전자는 [참가하기], 방장에게만 [시작].
// 방 화면을 열면 빈 자리가 있을 때 자동으로 참가한다 (LimitTable). 자리가 다 차면 관전하다가 자리가 나면 [참가하기].
import { useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import { MAX_PLAYERS, MIN_PLAYERS } from './labels'
import { Avatar, Badge } from './parts'
import { seatColor } from './table'
import { AUTO_FORFEIT_TIMEOUTS, LIMIT_MAX, LIMIT_MIN, STARTING_CHIPS, type RoomView } from './types'

interface LobbyProps {
  room: RoomView
  busy: boolean
  onAction: (action: string, body?: object) => void
}

function RulesSummary() {
  return (
    <details className="lt-rules">
      <summary>규칙 요약</summary>
      <ul>
        <li>
          모두 칩 {STARTING_CHIPS}개로 시작해요. 라운드마다 기본 베팅을 내고, {LIMIT_MIN}~{LIMIT_MAX} 중 하나가 이번 라운드의
          한계 숫자가 돼요.
        </li>
        <li>각자 카드 3장을 받고, 그중 1장을 골라 모두 동시에 공개해요.</li>
        <li>베팅은 콜·레이즈·포기. 레이즈는 이번 라운드에 낼 누적 총액을 정해요.</li>
        <li>히트로 카드를 더 받을 수 있어요 (모두에게 공개). 다 받으면 한 번 더 베팅해요.</li>
        <li>합이 한계를 넘지 않으면서 가장 큰 사람이 팟을 가져가요. 같으면 카드가 많은 사람이 이겨요.</li>
        <li>칩이 0개가 되면 탈락, 마지막 한 명이 남으면 끝나요. 시간 초과가 {AUTO_FORFEIT_TIMEOUTS}번 이어지면 자동 기권돼요.</li>
      </ul>
    </details>
  )
}

/** 방장 [시작] 버튼 아래 작은 글씨: 왜 아직 시작할 수 없는지, 또는 시작해도 된다는 안내 */
function startHint(seatCount: number, waiting: number): string {
  if (seatCount < MIN_PLAYERS) return `${MIN_PLAYERS - seatCount}명 더 필요해요`
  if (waiting > 0) return `${waiting}명 준비 기다리는 중`
  return '모두 준비했어요'
}

/** 대기실 안내 한 줄 (내가 방장·참가자·관전자인지에 따라) */
function lobbyNote(isHost: boolean, seated: boolean, ready: boolean, full: boolean): string {
  const host = `참가자가 ${MIN_PLAYERS}명 이상이고 모두 준비하면 시작할 수 있어요. 방장은 준비하지 않아요.`
  if (seated) {
    if (isHost) return host
    return ready ? '준비했어요. 방장이 시작하면 게임이 시작돼요. 다시 누르면 준비가 풀려요.' : '준비를 누르면 방장이 시작할 수 있어요.'
  }
  const watching = full
    ? '자리가 다 차서 관전 중이에요. 자리가 나면 참가하기로 들어올 수 있어요.'
    : '관전 중이에요. 참가하기를 누르면 자리에 앉아요.'
  return isHost ? `${host} ${watching}` : watching
}

export default function Lobby({ room, busy, onAction }: LobbyProps) {
  const { me, seats } = room
  const full = seats.length >= MAX_PLAYERS
  const emptySlots = Math.max(0, MAX_PLAYERS - seats.length)
  const mySeat = seats.find(seat => seat.userId === me.userId)
  const myReady = mySeat?.ready ?? false
  // 방장은 준비하지 않는다. 방장 밖의 참가자가 모두 준비해야 시작할 수 있다 (실제 검사는 서버가 한다)
  const waiting = seats.filter(seat => seat.userId !== room.hostId && !seat.ready).length
  const canStart = seats.length >= MIN_PLAYERS && seats.length <= MAX_PLAYERS && waiting === 0
  // 앉은 사람이 방장 혼자면 나가는 순간 방이 닫힌다 (서버 규칙). 그때만 먼저 묻는다
  const leaveClosesRoom = me.isHost && me.seated && seats.length === 1
  const [confirmLeave, setConfirmLeave] = useState(false)
  if (confirmLeave && !leaveClosesRoom) setConfirmLeave(false)

  return (
    <>
      <section className="lt-panel" aria-labelledby="lt-lobby-title">
        <h2 id="lt-lobby-title">
          대기실 · 참가자 {seats.length}/{MAX_PLAYERS}
        </h2>
        <ul className="lt-lobby-list">
          {seats.map((seat, index) => {
            const isHost = seat.userId === room.hostId
            return (
              <li key={seat.userId} className="lt-lobby-item">
                <Avatar name={seat.displayName} url={seat.avatarUrl} color={seatColor(index)} />
                <span className="lt-seat-name">{seat.displayName}</span>
                {isHost && <Badge tone="accent">방장</Badge>}
                {seat.userId === me.userId && <Badge>나</Badge>}
                {/* 준비 상태는 색만이 아니라 글자로 알린다. 방장은 준비하지 않으므로 표시하지 않는다 */}
                {!isHost && (
                  <span className="lt-lobby-state">
                    {seat.ready ? <Badge tone="green">준비 완료</Badge> : <Badge>준비 전</Badge>}
                  </span>
                )}
              </li>
            )
          })}
          {Array.from({ length: emptySlots }, (_, i) => (
            <li key={`empty-${i}`} className="lt-lobby-item is-empty">
              빈 자리
            </li>
          ))}
        </ul>

        <div className="lt-button-row">
          {me.seated ? (
            <>
              {!me.isHost && (
                <button
                  type="button"
                  className={myReady ? 'lt-btn is-ready' : 'lt-btn is-primary'}
                  disabled={busy}
                  onClick={() => onAction('ready', { ready: !myReady })}
                >
                  {myReady ? '준비 완료' : '준비'}
                </button>
              )}
              <button
                type="button"
                className="lt-btn is-ghost"
                disabled={busy}
                onClick={() => (leaveClosesRoom ? setConfirmLeave(true) : onAction('leave'))}
              >
                나가기
              </button>
            </>
          ) : (
            <button type="button" className="lt-btn is-primary" disabled={busy || full} onClick={() => onAction('join')}>
              {full ? '자리가 다 찼어요' : '참가하기'}
            </button>
          )}
          {me.isHost && (
            <button type="button" className="lt-btn is-primary" disabled={busy || !canStart} onClick={() => onAction('start')}>
              시작
              <small>{startHint(seats.length, waiting)}</small>
            </button>
          )}
        </div>

        <p className="lt-small lt-note">{lobbyNote(me.isHost, me.seated, myReady, full)}</p>
      </section>

      <section className="lt-panel">
        <RulesSummary />
      </section>

      <ConfirmDialog
        open={confirmLeave && leaveClosesRoom}
        title="방에서 나갈까요?"
        message="나가면 남은 참가자가 없어 방이 닫혀요."
        confirmLabel="나가고 방 닫기"
        onConfirm={() => {
          setConfirmLeave(false)
          onAction('leave')
        }}
        onCancel={() => setConfirmLeave(false)}
      />
    </>
  )
}
