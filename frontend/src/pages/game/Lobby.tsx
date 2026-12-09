// 대기실: 자리 목록, [자리에 앉기]/[나가기], 방장에게만 [시작].
import { useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import { MAX_PLAYERS, MIN_PLAYERS } from './labels'
import { Avatar, Badge } from './parts'
import { seatColor } from './table'
import { AUTO_FORFEIT_TIMEOUTS, LIMIT_MAX, LIMIT_MIN, STARTING_CHIPS, type RoomView } from './types'

interface LobbyProps {
  room: RoomView
  busy: boolean
  onAction: (action: string) => void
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

export default function Lobby({ room, busy, onAction }: LobbyProps) {
  const { me, seats } = room
  const full = seats.length >= MAX_PLAYERS
  const canStart = seats.length >= MIN_PLAYERS && seats.length <= MAX_PLAYERS
  const emptySlots = Math.max(0, MAX_PLAYERS - seats.length)
  // 앉은 사람이 방장 혼자면 자리에서 일어나는 순간 방이 닫힌다 (서버 규칙). 그때만 먼저 묻는다
  const leaveClosesRoom = me.isHost && me.seated && seats.length === 1
  const [confirmLeave, setConfirmLeave] = useState(false)
  if (confirmLeave && !leaveClosesRoom) setConfirmLeave(false)

  return (
    <>
      <section className="lt-panel" aria-labelledby="lt-lobby-title">
        <h2 id="lt-lobby-title">
          대기실 · 앉은 사람 {seats.length}/{MAX_PLAYERS}
        </h2>
        <ul className="lt-lobby-list">
          {seats.map((seat, index) => (
            <li key={seat.userId} className="lt-lobby-item">
              <Avatar name={seat.displayName} url={seat.avatarUrl} color={seatColor(index)} />
              <span className="lt-seat-name">{seat.displayName}</span>
              {seat.userId === room.hostId && <Badge tone="accent">방장</Badge>}
              {seat.userId === me.userId && <Badge>나</Badge>}
            </li>
          ))}
          {Array.from({ length: emptySlots }, (_, i) => (
            <li key={`empty-${i}`} className="lt-lobby-item is-empty">
              빈 자리
            </li>
          ))}
        </ul>

        <div className="lt-button-row">
          {me.seated ? (
            <button
              type="button"
              className="lt-btn is-ghost"
              disabled={busy}
              onClick={() => (leaveClosesRoom ? setConfirmLeave(true) : onAction('leave'))}
            >
              자리에서 나가기
            </button>
          ) : (
            <button type="button" className="lt-btn is-primary" disabled={busy || full} onClick={() => onAction('sit')}>
              {full ? '자리가 다 찼어요' : '자리에 앉기'}
            </button>
          )}
          {me.isHost && (
            <button type="button" className="lt-btn is-primary" disabled={busy || !canStart} onClick={() => onAction('start')}>
              시작
            </button>
          )}
        </div>

        <p className="lt-small lt-note">
          {me.isHost
            ? `${MIN_PLAYERS}~${MAX_PLAYERS}명이 앉으면 시작할 수 있어요. 방장은 앉지 않고 관전하며 진행해도 돼요.`
            : '방장이 시작하면 게임이 시작돼요.'}
          {!me.seated && ' 자리에 앉지 않으면 관전만 해요.'}
        </p>
      </section>

      <section className="lt-panel">
        <RulesSummary />
      </section>

      <ConfirmDialog
        open={confirmLeave && leaveClosesRoom}
        title="자리에서 일어날까요?"
        message="자리에서 일어나면 앉은 사람이 없어 방이 닫혀요."
        confirmLabel="일어나고 방 닫기"
        onConfirm={() => {
          setConfirmLeave(false)
          onAction('leave')
        }}
        onCancel={() => setConfirmLeave(false)}
      />
    </>
  )
}
