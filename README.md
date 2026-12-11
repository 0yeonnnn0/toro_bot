# TORO

친구들 Discord 서버에서 **최근 대화를 읽고, 지금 필요한 정리·선택·음악·이미지·게임을 처리한 뒤 잊는 AI 친구**다.

> 불러서 정리하고, 고르고, 놀고, 끝나면 잊는다.

## 제품 원칙

- TORO는 `@멘션`을 받았을 때만 대화에 참여한다.
- 요청 시점에 현재 채널·스레드의 Discord 메시지를 읽는다.
- 최근 2시간 메시지를 우선 사용하고, 50개 미만이면 최근 50개까지 범위를 넓힌다.
- 일반 채팅을 내부 버퍼·DB·RAG·Obsidian에 수집하지 않는다.
- 대화 원문, 답변 원문, 사용자 프로필을 운영 로그에 남기지 않는다.
- 별도 사용자 가입, 팀 생성, 캐릭터 프리셋, 오늘의 NPC가 없다.

## 핵심 기능

### 대화·정리·선택 (`@TORO` 멘션)

- `@TORO 질문` — 현재 채널·스레드의 최근 대화를 바탕으로 답변
- `@TORO 정리해줘` — 결정된 내용, 할 일, 미정 사항 정리
- `@TORO 골라줘` — 대화에 나온 후보 중 하나를 선택
- `@TORO … 사진 찾아줘` — 웹 이미지 검색 결과를 첨부
- `@TORO … 그려줘` — 이미지 생성 (`/draw`와 같은 경로)
- `/summary` — 최근 Discord 대화 요약
- 검색·최신·가격·추천·비교 같은 말이 있으면 고정된 검색 서비스(DuckDuckGo) 결과를 맥락으로 붙인다. 사용자가 보낸 임의 URL은 가져오지 않는다.
- 첨부 이미지 인식 (관리자 설정에서 끌 수 있음)

### 파티 음악

- `/play` — YouTube 검색 또는 URL 재생 (검색 결과는 버튼으로 고름)
- `/skip`, `/stop`, `/pause` — 재생 제어. 재생 컨트롤러 버튼(이전·일시정지·정지·다음)도 있다.
- `/queue`, `/remove`, `/nowplaying` — 대기열 관리
- 음량은 원본 그대로 나간다(볼륨 명령 없음). 각자 Discord 에서 봇 사용자 음량을 조절한다.
- `/autoplay` — 장르·아티스트 기반 추천 자동 재생
- `/music` — 공개 웹 화면. 재생 기록과 통계를 보여 준다. 공개 곡 추가가 켜져 있으면 로그인 없이 서버별 현재 대기열을 보고 검색어·YouTube URL로 곡을 추가할 수 있다 (IP 별 1분 5번, 검색어 200자까지). 웹에서 추가한 곡의 요청자는 `Web` 으로만 표시된다.
- `/admin/music` — 관리자 웹 화면. 서버별 현재 대기열 보기·곡 추가·순서 변경·삭제·자동 재생 설정
- `/admin/settings` 의 "공개 화면에서 곡 추가 허용" 스위치로 공개 곡 추가를 켜고 끈다. 처음 값은 켜짐이다. 끄면 `/music` 은 예전처럼 기록·통계만 보여 주고 공개 대기열 API 는 403 을 돌려준다. 순서 변경·삭제·자동 재생은 스위치와 관계없이 관리자만 한다.

공개 음악 기록과 공개 대기열은 곡 정보만 제공하며 Discord 요청자 이름과 사용자 순위는 저장하거나 노출하지 않는다.

### 공모전 채널·스레드 알림

- 봇이 들어와 있는 서버 채널이나 스레드에서 `/공모전 시작`을 실행하면 진행 중 IT·AI 공모전을 공유
- `/공모전 중지`, `/공모전 상태`로 현재 위치의 구독을 관리 (채널 관리 권한 또는 `OWNER_ID`)
- `[관심 있어요]`, `[관심 없어요]`는 누른 Discord 사용자별 상태로 저장하며 관심 사용자는 공용 메시지에 표시
- 버튼은 collector가 아니라 전역 interaction handler로 처리해 봇 재시작 후에도 작동
- 같은 공모전은 채널별 한 번만 게시하고, 마감된 공모전의 기존 메시지는 자동 삭제
- 기본 1일 1회·최대 5건이며 `.env`에서 Non-IT 저장소도 추가 가능

### 웹 카드 게임 (Hit, Stay)

- `/게임 종류:Hit, Stay` — 현재 채널·스레드에 Hit, Stay 게임방을 열고 `[참가하기]` 링크가 달린 안내 메시지를 올림
- 링크(`/game/limit/:code`)를 열면 Discord 로그인(OAuth2, `identify`만) 후 방을 만든 서버의 멤버만 입장. 대기실을 열면 바로 참가(최대 5명, 여섯째부터는 관전하다 자리가 나면 `[참가하기]`)
- 방장 말고 모두 `[준비]`를 누르고 참가자가 2명 이상이면 방장이 시작
- 로그인 세션은 DB(`WebSession`)에 7일 동안 남아 봇이 다시 떠도 유지된다.
- 한 채널에는 진행 중인 방이 하나뿐이며, 이미 있으면 그 방 링크를 나만 보기로 알려 줌
- 안내 메시지는 대기 중·진행 중·종료·닫힘·중단됨으로 바뀌고, 끝까지 간 판은 채널에 순위를 올림
- 방과 진행 중인 판은 메모리에만 있어 봇이 다시 뜨면 사라짐

### 이미지 생성

- `/draw` 또는 자연어 이미지 요청
- Codex CLI/ChatGPT 로그인 세션으로만 그린다. 다른 이미지 API로 다시 시도하는 경로는 없고, Codex가 실패하면 실패 메시지를 보낸다.

### 운영

- `/mute`, `/mutestatus` — 채널별 멘션 응답 제어
- `/status` — 봇 상태 확인
- 멘션이 한꺼번에 몰리면 AI 요청은 동시에 3개까지만 처리하고, 15초 넘게 기다린 요청은 버린다. 사용자별 대기 시간은 따로 두지 않는다.
- `/admin` — 집계 상태, 비식별 요청 로그·이벤트·오류, 모델과 API 키 설정, 음악 관리 (`DASHBOARD_SECRET` 비밀번호)
- `/healthz` — 공개 healthcheck

## 제거된 기능

- 일반 대화 자동 난입
- 장기 대화 DB와 RAG 기억
- Obsidian 사용자 정보 추출과 `/내정보`
- 팀 메모와 Calendar OAuth
- 공개 웹 AI 채팅
- Discord OAuth 팀 관리 화면
- 말투 프리셋과 오늘의 NPC
- `/say` TTS 명령

이 기능들의 코드는 지웠다. 이 기능들이 쓰던 옛 테이블(`Team`, `TeamMember`, `ActiveTeamSelection`, `TeamInvite`, `Conversation`, `ConversationMessage`, `Memo`, `TeamCalendarConnection`)과 `TeamRole` enum은 2026-12-09 마이그레이션(`20261209150547_drop_legacy_team_tables`)으로 삭제했다. 배포 때 `prisma migrate deploy`가 자동으로 적용하며, 테이블과 그 안의 데이터는 되돌릴 수 없다. 이전 이미지로 되돌려도 테이블은 다시 생기지 않는다.

시작 시 과거 음악 기록의 요청자 이름은 제거되고, 과거 `userStats`·`keywords` 상태와 옛 설정 키는 다음 상태 저장 때 제외된다. 운영자는 백업 후 `data/chat-logs.json`, `data/vectors/`, 기존 사용자 메모 파일, `data/token-encryption.key`를 삭제한다.

## 슬래시 명령어 (16개)

- 대화: `/help`, `/summary`, `/status`, `/mute`, `/mutestatus`
- 이미지: `/draw`
- 공모전: `/공모전` (하위 명령 `시작`·`중지`·`상태`)
- 게임: `/게임 종류:Hit, Stay`
- 음악: `/play`, `/skip`, `/stop`, `/pause`, `/queue`, `/nowplaying`, `/autoplay`, `/remove`

AI 질문의 기본 진입점은 슬래시 명령이 아니라 `@TORO` 멘션이다. 명령은 봇이 들어간 서버마다 길드 명령으로 등록하고, 전역 명령은 비운다.

## 기술 스택

- Backend: Node.js 22, TypeScript, Express, Prisma(SQLite)
- Frontend: React 19, Vite, Tailwind CSS, react-router
- Discord: discord.js v14
- AI: Codex CLI 기본, Google/OpenAI/Anthropic 선택 가능 (실패 시 Gemini로 다시 시도)
- Music: `@discordjs/voice`, yt-dlp, FFmpeg
- Deployment: Docker, GitHub Actions(main push + 매주 월요일 재빌드로 최신 yt-dlp 반영), Docker Hub, NAS Watchtower

## Discord 권한

- Developer Portal: `Message Content Intent`, `Server Members Intent` (게임 입장 시 서버 멤버 확인)
- 채널: `View Channel`, `Read Message History`, `Send Messages`
- 스레드: `Send Messages in Threads`, `Read Message History`
- 음악: 음성 채널 `Connect`, `Speak`

## 설치

```bash
git clone https://github.com/0yeonnnn0/toro_bot.git
cd toro_bot
npm install
cd frontend && npm install && npm run build && cd ..
npx prisma generate
```

## 주요 환경변수

```bash
cp .env.example .env
```

- `DISCORD_TOKEN` — Discord 봇 토큰
- `OWNER_ID` — 봇 소유자 ID. 채널 관리 권한 없이도 `/공모전` 설정 가능
- `CONTEST_NOTIFICATIONS_ENABLED` — 공모전 알림 활성화, 기본 `true`
- `CONTEST_REPOS` — `트랙:owner/repo` 목록, 기본 IT 저장소만 사용
- `CONTEST_MAX_NOTIFICATIONS`, `CONTEST_POLL_INTERVAL_MS` — 채널별 일일 게시 상한과 조회 주기
- `CONTEST_GITHUB_TOKEN` — 선택 사항인 GitHub API 토큰
- `DASHBOARD_PORT` — 웹 서버 포트, 기본 `3000`
- `TORO_PUBLIC_URL` — 공개 HTTPS 주소. 게임 안내 메시지의 `[참가하기]` 링크와 Discord 로그인 콜백 주소에 사용 (`PUBLIC_BASE_URL`, `DASHBOARD_PUBLIC_URL`은 같은 뜻의 옛 이름)
- `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` — 웹 게임 Discord 로그인(OAuth2) 앱 ID와 비밀값
- `DISCORD_REDIRECT_URI` — 선택 사항인 OAuth2 콜백 주소, 기본 `<TORO_PUBLIC_URL>/api/auth/discord/callback`
- `DASHBOARD_SECRET` — 관리자 대시보드 비밀번호
- `DATABASE_URL` — Prisma DB URL
- `AI_PROVIDER` — `codex`, `google`, `openai`, `anthropic`
- `CODEX_HOME`, `CODEX_BIN`, `CODEX_MODEL`, `CODEX_TIMEOUT_MS`, `CODEX_WORKDIR`, `CODEX_USE_NPX` — Codex 실행 설정
- `CODEX_IMAGE_TIMEOUT_MS` — Codex 이미지 생성 제한 시간
- `GOOGLE_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` — 선택 provider 키. `GOOGLE_API_KEY`는 Gemini로 다시 시도할 때도 쓴다.

비밀값은 git이나 문서에 넣지 않는다.

## 실행과 검증

```bash
npm run dev
npm run typecheck
npm test
npm run build
cd frontend && npm run build
```

Docker:

```bash
npm run docker:test
npm run docker:prod
```

운영 healthcheck:

```bash
curl -fsS http://localhost:${DASHBOARD_PORT:-3000}/healthz
```

## 배포

개인 작업 브랜치에서 고치고 PR로 `main`에 머지한다. `main`에 push되면 GitHub Actions가 Docker 이미지를 갱신하고 NAS Watchtower가 `toro-bot` 컨테이너를 교체한다. 배포 후에는 `/healthz`, 실제 Discord 멘션, 명령어 목록, `/music` 화면을 확인한다.

게임하는 동안에는 main에 머지하지 않는다 (자동 배포가 진행 중인 판을 끝낸다). 웹 게임에는 `TORO_PUBLIC_URL`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` 설정과 Discord 개발자 포털 OAuth2 Redirect(`<TORO_PUBLIC_URL>/api/auth/discord/callback`) 등록이 필요하다.
