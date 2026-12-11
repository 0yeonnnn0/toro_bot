// Hit, Stay 화면 문구: 서버 오류 코드, 행동 기록, 단계 이름, 끝난 방 안내.
import { AUTO_FORFEIT_TIMEOUTS, EMPTY_ROOM_MS, type Card, type LogEntry, type Phase, type RoomOutcome } from './types'

/** 서버 LIMIT_CONFIG.minPlayers / maxPlayers 와 같게 둔다 (안내 문구용, 실제 검사는 서버가 한다) */
export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 5

/** 아무도 없는 방을 끝내기까지의 시간 (분 단위 안내 문구용) */
const EMPTY_ROOM_MINUTES = Math.round(EMPTY_ROOM_MS / 60_000)

const ERROR_MESSAGES: Record<string, string> = {
  login_required: '로그인이 필요해요. 페이지를 새로고침해 주세요.',
  not_member: '이 방을 만든 디스코드 서버 멤버만 할 수 있어요.',
  not_found: '방이 없거나 끝났어요.',
  bad_origin: '다른 주소에서 온 요청이라 막았어요. 페이지를 새로고침해 주세요.',
  invalid_body: '입력값이 올바르지 않아요.',
  internal_error: '서버에서 오류가 났어요. 잠시 후 다시 해 주세요.',
  internal: '서버에서 오류가 났어요. 잠시 후 다시 해 주세요.',
  too_large: '요청이 너무 커서 처리하지 못했어요.',
  bad_request: '요청 형식이 올바르지 않아요. 페이지를 새로고침해 주세요.',
  'not found': '찾는 주소가 없어요. 페이지를 새로고침해 주세요.',
  network: '연결이 불안정해요. 잠시 후 다시 해 주세요.',
  // 방 관리
  not_host: '방장만 할 수 있어요.',
  room_full: `자리가 다 찼어요 (최대 ${MAX_PLAYERS}명).`,
  already_seated: '이미 참가해 있어요.',
  not_seated: '참가한 사람만 할 수 있어요.',
  bad_player_count: `${MIN_PLAYERS}~${MAX_PLAYERS}명이 참가해야 시작할 수 있어요.`,
  not_all_ready: '방장 말고 모두 준비해야 시작할 수 있어요.',
  host_cannot_ready: '방장은 준비 없이 시작해요.',
  not_in_lobby: '이미 게임이 시작됐어요.',
  not_playing: '진행 중인 게임이 없어요.',
  // 규칙 엔진
  unknown_player: '이 판의 참가자가 아니에요.',
  wrong_phase: '지금은 할 수 없는 행동이에요.',
  not_your_turn: '내 차례가 아니에요.',
  invalid_amount: '레이즈 금액이 가능한 범위를 벗어났어요.',
  invalid_card: '고를 수 없는 카드예요.',
  already_acted: '이미 처리된 행동이에요.',
  game_over: '게임이 이미 끝났어요.',
}

export function errorMessage(code: string): string {
  return ERROR_MESSAGES[code] ?? `요청을 처리하지 못했어요 (${code}).`
}

/** 디스코드 로그인 실패 코드 (src/dashboard/routes/web-auth.ts 의 login_error) */
export function loginErrorMessage(code: string): string {
  switch (code) {
    case 'invalid_state':
      return '로그인 시간이 지났거나 로그인을 두 번 시작했어요. 아래 버튼으로 다시 로그인해 주세요.'
    case 'oauth_failed':
      return '디스코드 로그인을 마치지 못했어요. 다시 시도해 주세요.'
    case 'oauth_unavailable':
      return '지금은 디스코드 로그인을 쓸 수 없어요. 잠시 후 다시 시도해 주세요.'
    default:
      return '로그인하지 못했어요. 다시 시도해 주세요.'
  }
}

export const PHASE_LABELS: Record<Phase, string> = {
  reveal: '공개할 카드 고르기',
  bet1: '1차 베팅',
  hitstay: '히트 / 스테이',
  bet2: '2차 베팅',
  showdown: '승부',
  finished: '게임 끝',
}

/** 카드 숫자 표기 (-1은 진짜 빼기 기호로) */
export function cardText(card: Card): string {
  return card < 0 ? `−${Math.abs(card)}` : String(card)
}

/** 행동 기록 한 줄. amount 뜻은 종류마다 다르다 (raise = 누적 총액, call = 추가로 낸 칩, win = 받은 칩). */
export function logLine(entry: LogEntry, nameOf: (id: string) => string): string {
  const who = entry.playerId === null ? '진행' : nameOf(entry.playerId)
  const card = entry.card === undefined ? '' : ` ${cardText(entry.card)}`
  switch (entry.kind) {
    case 'reveal':
      return `${who} 카드${card} 공개`
    case 'check':
      return `${who} 체크`
    case 'call':
      return `${who} 콜 (+${entry.amount ?? 0}칩)`
    case 'raise':
      return `${who} 레이즈 → 이번 라운드 총 ${entry.amount ?? 0}칩`
    case 'fold':
      return `${who} 포기`
    case 'hit':
      return `${who} 히트${card}`
    case 'stay':
      return `${who} 스테이`
    case 'forfeit':
      return entry.auto ? `${who} 님이 시간 초과 ${AUTO_FORFEIT_TIMEOUTS}번으로 자동 기권` : `${who} 기권`
    case 'timeout':
      return `${who} 시간 초과`
    case 'win':
      return `${who} 팟에서 ${entry.amount ?? 0}칩 받음`
    case 'eliminated':
      return `${who} 탈락`
  }
}

/** 끝난 방(완료 외) 안내 문구 */
export function outcomeMessage(outcome: RoomOutcome | null, hasGame: boolean): string {
  if (outcome === null) return '방이 끝났어요.'
  switch (outcome.kind) {
    case 'finished':
      return '게임이 끝났어요.'
    case 'aborted':
      if (outcome.reason === 'host') {
        return hasGame ? '방장이 게임을 끝냈어요. 이번 판은 순위 없이 끝났어요.' : '방장이 방을 닫았어요.'
      }
      if (outcome.reason === 'error') return '오류로 판이 중단됐어요.'
      // 빈 방 점검(5분)과, 아무도 접속해 있지 않은 채 마감 타이머로 판이 끝난 경우 둘 다 이 문구다
      return '참가자가 모두 나가서 게임이 순위 없이 중단됐어요.'
    case 'closed':
      return outcome.reason === 'host_left'
        ? '방장이 나가고 남은 참가자가 없어 방이 닫혔어요.'
        : `${EMPTY_ROOM_MINUTES}분 동안 아무도 없어서 방이 닫혔어요.`
  }
}
