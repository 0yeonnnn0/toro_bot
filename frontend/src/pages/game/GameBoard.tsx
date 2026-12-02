// 게임 중·끝난 뒤의 테이블: 둘레의 자리, 가운데 한계 숫자와 팟, 승부 결과, 순위, 행동 기록, 아래 고정 영역.
import ActionDock, { TimeLeft } from './ActionDock'
import { PHASE_LABELS, logLine } from './labels'
import { PlayingCard } from './parts'
import SeatTile from './SeatTile'
import type { LimitView, MemberProfile, RankEntry, RoomView, SeatView } from './types'

/** 행동 기록에서 보여 줄 최근 줄 수 */
const LOG_LINES = 8
/** 넓은 화면에서 한 줄에 놓는 자리 수 상한 */
const MAX_SEATS_PER_ROW = 3

interface GameBoardProps {
  room: RoomView
  game: LimitView
  busy: boolean
  seconds: number | null
  profileOf: (id: string) => MemberProfile | undefined
  nameOf: (id: string) => string
  onAction: (action: string, body?: object) => void
}

interface SeatRowProps {
  seats: SeatView[]
  game: LimitView
  room: RoomView
  profileOf: (id: string) => MemberProfile | undefined
}

function SeatRow({ seats, game, room, profileOf }: SeatRowProps) {
  if (seats.length === 0) return null
  const cols = Math.min(seats.length, MAX_SEATS_PER_ROW)
  return (
    <div
      className={seats.length === 1 ? 'lt-seat-row is-single' : 'lt-seat-row'}
      // 넓은 화면의 열 수는 자리 수에 따라 바뀐다
      style={{ '--lt-cols': cols } as React.CSSProperties}
    >
      {seats.map(seat => (
        <SeatTile
          key={seat.id}
          seat={seat}
          profile={profileOf(seat.id)}
          game={game}
          isMe={seat.id === room.me.userId}
          isHost={seat.id === room.hostId}
        />
      ))}
    </div>
  )
}

/** 가운데 줄: 지금 단계와 누구 차례인지 (색이 아니라 글자로) */
function statusText(game: LimitView, myId: string, nameOf: (id: string) => string): string {
  const phase = PHASE_LABELS[game.phase]
  if (game.phase === 'reveal') {
    const alive = game.seats.filter(seat => !seat.eliminated).length
    const chosen = game.seats.filter(seat => seat.chosen).length
    return `${phase} · ${chosen}/${alive}명 고름`
  }
  if (game.turnId !== null) return `${phase} · ${game.turnId === myId ? '내 차례' : `${nameOf(game.turnId)} 님 차례`}`
  return phase
}

function ShowdownPanel({ game, nameOf }: { game: LimitView; nameOf: (id: string) => string }) {
  const result = game.showdown
  if (result === null) return null
  if (result.reason === 'all_folded') {
    const winner = result.winners[0]
    return (
      <section className="lt-panel" aria-labelledby="lt-showdown-title">
        <h2 id="lt-showdown-title">{game.round}라운드 승부</h2>
        <p>
          {winner ? `${nameOf(winner)} 님만 남아 카드 공개 없이 팟 ${result.payouts[winner] ?? 0}칩을 가져가요.` : '모두 포기했어요.'}
        </p>
      </section>
    )
  }
  const totals = result.totals ?? {}
  const draw = result.winners.length > 1
  const participants = game.seats.filter(seat => seat.id in totals)
  return (
    <section className="lt-panel" aria-labelledby="lt-showdown-title">
      <h2 id="lt-showdown-title">
        {game.round}라운드 승부 · 한계 {game.limit}
      </h2>
      <ul className="lt-result-list">
        {participants.map(seat => {
          const won = result.winners.includes(seat.id)
          const busted = result.busted.includes(seat.id)
          return (
            <li key={seat.id} className={won ? 'lt-result-item is-winner' : 'lt-result-item'}>
              <span className="lt-result-name">{nameOf(seat.id)}</span>
              <span className="lt-cards-inline">
                {(seat.hand ?? []).map((card, i) => (
                  <PlayingCard key={`h${i}`} card={card} size="sm" />
                ))}
                {seat.hits.map((card, i) => (
                  <PlayingCard key={`t${i}`} card={card} size="sm" tone="hit" />
                ))}
              </span>
              <strong>합 {totals[seat.id]}</strong>
              {busted && <span className="lt-badge is-red">한계 초과</span>}
              {won && (
                <span className="lt-badge is-green">
                  {draw ? '무승부' : '승리'} +{result.payouts[seat.id] ?? 0}칩
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function RankingPanel({ ranking, nameOf, game }: { ranking: RankEntry[]; nameOf: (id: string) => string; game: LimitView }) {
  const sorted = [...ranking].sort((a, b) => a.rank - b.rank)
  return (
    <section className="lt-panel" aria-labelledby="lt-ranking-title">
      <h2 id="lt-ranking-title">최종 순위</h2>
      <ol className="lt-result-list">
        {sorted.map(entry => {
          const seat = game.seats.find(s => s.id === entry.playerId)
          return (
            <li key={entry.playerId} className={entry.rank === 1 ? 'lt-result-item is-winner' : 'lt-result-item'}>
              <span className="lt-rank">{entry.rank}위</span>
              <span className="lt-result-name">{nameOf(entry.playerId)}</span>
              {seat && !seat.eliminated && <span className="lt-small">칩 {seat.chips}</span>}
              {seat?.forfeited && <span className="lt-badge is-red">기권</span>}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function LogPanel({ game, nameOf }: { game: LimitView; nameOf: (id: string) => string }) {
  const recent = game.log.slice(-LOG_LINES).reverse()
  return (
    <section className="lt-panel" aria-labelledby="lt-log-title">
      <h2 id="lt-log-title">최근 행동</h2>
      {recent.length === 0 ? (
        <p className="lt-small">아직 기록이 없어요.</p>
      ) : (
        <ol className="lt-log">
          {recent.map((entry, i) => (
            <li key={`${game.version}-${i}`}>
              <span className="lt-log-round">{entry.round}R</span>
              {logLine(entry, nameOf)}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export default function GameBoard({ room, game, seconds, profileOf, nameOf }: Omit<GameBoardProps, 'busy' | 'onAction'>) {
  const playing = room.status === 'playing'
  // 자리를 테이블 위·아래로 나눠 가운데(한계·팟)를 둘러싸게 한다
  const topCount = Math.ceil(game.seats.length / 2)
  const top = game.seats.slice(0, topCount)
  const bottom = game.seats.slice(topCount)
  const rowProps = { game, room, profileOf }
  const ranking = room.outcome?.kind === 'finished' ? room.outcome.ranking : game.ranking
  const showResult = game.showdown !== null && (game.phase === 'showdown' || game.phase === 'finished')

  return (
    <>
      <section className="lt-felt" aria-label="테이블">
        <SeatRow seats={top} {...rowProps} />
        <div className="lt-center">
          <div className="lt-center-numbers">
            <div>
              <div className="lt-center-label">한계</div>
              <div className="lt-limit-num">{game.limit}</div>
            </div>
            <div>
              <div className="lt-center-label">팟</div>
              <div className="lt-pot-num">{game.pot}</div>
            </div>
          </div>
          <p className="lt-center-sub">
            최고 베팅 {game.highest} · 상한 {game.cap} · 덱 {game.deckCount}장
          </p>
          {playing && (
            <p className="lt-status" aria-live="polite">
              {statusText(game, room.me.userId, nameOf)}
            </p>
          )}
          {playing && (
            <TimeLeft seconds={seconds} label={game.phase === 'showdown' ? '다음 라운드까지' : '남은 시간'} />
          )}
        </div>
        <SeatRow seats={bottom} {...rowProps} />
      </section>

      {showResult && <ShowdownPanel game={game} nameOf={nameOf} />}
      {room.status === 'finished' && ranking && <RankingPanel ranking={ranking} nameOf={nameOf} game={game} />}
      <LogPanel game={game} nameOf={nameOf} />
    </>
  )
}

/** 화면 아래 고정 영역 (게임 중에만): 앉은 생존자는 내 카드와 행동, 그 밖은 관전 안내 */
export function GameDock({ game, busy, seconds, nameOf, onAction }: Omit<GameBoardProps, 'room' | 'profileOf'>) {
  const me = game.me
  const mySeat = me ? game.seats.find(seat => seat.id === me.id) : undefined
  return (
    <div className="lt-dock">
      <div className="lt-wrap lt-dock-inner">
        {me && mySeat && !mySeat.eliminated ? (
          <ActionDock game={game} me={me} mySeat={mySeat} busy={busy} seconds={seconds} nameOf={nameOf} onAction={onAction} />
        ) : (
          <p className="lt-hint">
            {mySeat?.eliminated
              ? mySeat.forfeited
                ? '기권해서 탈락했어요. 끝날 때까지 관전할 수 있어요.'
                : '칩을 모두 잃어 탈락했어요. 끝날 때까지 관전할 수 있어요.'
              : '관전 중이에요. 다른 사람의 비공개 카드는 보이지 않아요.'}
          </p>
        )}
      </div>
    </div>
  )
}
