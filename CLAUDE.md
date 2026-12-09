# CLAUDE.md

Internal notes for contributors and agents. Use `README.md` as the public-facing documentation.

## Commands

```bash
# Backend
npm run dev          # tsx watch — hot-reload dev server
npm run build        # tsc → dist/
npm start            # node dist/index.js
npm test             # vitest run
npm run typecheck    # tsc --noEmit

# Frontend
cd frontend
npm run dev          # vite dev server (/api → localhost:3000 프록시)
npm run build        # vite build → frontend/dist/
npm run lint         # eslint (CI 에서는 돌리지 않음)

# Docker (local)
docker compose up -d

# 로컬 게임 확인 (디스코드 토큰 없이 공개 API·화면만, 가짜 로그인)
NODE_ENV=development GAME_DEV_AUTH=1 DATABASE_URL="file:./dev-game.db" npx tsx src/dev/game-server.ts
```

### Git 브랜치와 CI/CD

- `develop` 브랜치는 없다. 개인 작업 브랜치(예: `yeonnnn`)에서 고치고, 여러 수정을 PR 하나로 모아 `main` 에 머지한다.
- CI(`.github/workflows/ci.yml`): `main` push 와 `main` 대상 PR 에서 백엔드 typecheck·test, frontend build.
- 배포(`.github/workflows/deploy.yml`): `main` push → Docker Hub `dusehd1/toro-bot:latest` → NAS Watchtower 가 새 이미지를 받아 컨테이너 교체.
- 게임하는 동안에는 main 에 머지하지 않는다 (자동 배포가 진행 중인 판을 끝낸다).

## 구조

### 진입점

- `src/index.ts` — 봇 로그인 후 Express 서버 시작
- `src/bot/client.ts` — Discord 이벤트 연결: 슬래시 명령, 버튼(공모전·`music_*`), 서버 입장 시 명령 등록, 음성 채널이 비면 퇴장, 게임 방 안내 연결, 공모전 알림 시작
- `src/dev/game-server.ts` — 로컬 게임 확인용 별도 진입점 (봇·관리자 API 없음)

### 멘션 응답 (`src/bot/`)

- `message-handler.ts` — `@TORO` 멘션일 때만 응답(`message-policy.ts`). 음소거 채널은 무시. 사진 검색 → 이미지 생성 → 일반 답변 순으로 분기
- `channel-context.ts` — 최근 2시간 메시지, 50개 미만이면 최근 50개까지(최대 200개 조회)를 대화 맥락으로 만든다
- `scrape.ts` — 검색 의도가 있으면 DuckDuckGo 결과를 맥락에 붙인다. 사용자가 보낸 URL은 가져오지 않는다
- `image-search.ts` — "사진 찾아줘"류 요청에 이미지 검색 결과 첨부
- `ai.ts` — `callAI()` 로 `codex`(기본)·`google`·`openai`·`anthropic` 호출. 실패하면 Gemini(`GOOGLE_FALLBACK_MODEL`)로 다시 시도. 이미지가 붙고 provider 가 codex 면 Google 키가 있을 때 Gemini 로 보낸다
- `prompt/` — 고정 페르소나 하나(`neko`, 이름 TORO). `buildPromptWithCustom()` 이 그 프롬프트를 돌려준다
- `draw.ts` — `/draw`·자연어 이미지 생성. Codex CLI 로만 그린다. 다른 이미지 API 대체 경로는 없다(OpenAI·Google 이미지 코드는 지웠다)
- `queue.ts` — 멘션 AI 요청 전역 동시 처리 3개, 대기 15초 넘으면 버림. 멘션 폭주는 이 큐가 막는다(사용자별 대기 시간은 없다)
- `history.ts` — 대화 메시지 타입(`HistoryMessage`, `ImageData`)만 있다. 채널 기록을 저장하지 않는다

### 슬래시 명령 (`src/bot/commands/`)

- `definitions.ts` — 명령 16개 정의. `index.ts` 가 길드마다 등록(전역 명령은 비움)하고 분기한다
- `settings.ts`(`/help`·`/status`), `chat.ts`(`/summary`), `media.ts`(`/draw`), `mute.ts`(`/mute`·`/mutestatus`, 메모리), `contest.ts`(`/공모전`), `game.ts`(`/게임`)
- `music.ts`·`music-ui.ts` — 음악 명령, 검색 선택 버튼, 재생 컨트롤러

### 음악 (`src/bot/music/`)

- `player.ts` — 서버별 대기열·재생·이전 곡·자동 재생(볼륨 조절 없음, 원본 음량), 재생 기록 저장(`dashboard/music-logs.ts`)
- `search.ts`·`autoplay.ts`·`stream.ts` — yt-dlp 검색(검색어 결과 10분 메모리 캐시)·추천, 임시 파일 다운로드. WebM/Opus 는 디코딩 없이 그대로 넘기고(`StreamType.WebmOpus`), 그 밖은 FFmpeg(libopus)로 Ogg/Opus 로 바꿔 넘긴다. JS Opus 인코더는 쓰지 않는다
- `ytdlp.ts` — yt-dlp 는 반드시 `spawnYtdlp` 로 띄운다. 공통 인자 `--js-runtimes node:<process.execPath>` 로 유튜브 JS 챌린지를 node 로 푼다(yt-dlp 2025.11.12 이상, node 22 이상 필요)

### 공모전 (`src/contest/`)

- `source.ts`(GitHub 이슈에서 공모전 수집) → `notifier.ts`(주기 실행, 채널별 일일 상한) → `notification.ts`(메시지·버튼) → `store.ts`(Prisma). 버튼은 `interaction.ts` 가 전역에서 처리

### 웹 카드 게임 (`src/games/`)

- `rooms.ts` — 방·자리·준비·타이머·접속 관리 (메모리, 재시작하면 사라짐). 대기실은 화면을 열면 자동 참가(`join` auto, 스스로 나간 사람은 다시 앉히지 않음), 방장 밖 전원 준비 시 시작. `registry.ts` 가 한계선 방 관리자를 하나 둔다
- `limit/engine.ts`·`limit/view.ts`·`limit/config.ts` — 한계선 규칙, 사람별로 보이는 상태, 설정값
- `membership.ts` — 방을 만든 서버의 멤버인지 봇으로 확인
- `announcer.ts` — 채널 안내 메시지 갱신, 판이 끝나면 순위 게시

### 웹 서버 (`src/dashboard/`)

- `server.ts` — `/healthz`, 공개 `/api`, 관리자 `/api/admin`(비밀번호 로그인, 메모리 세션 쿠키 `sid`), 정적 화면
- `routes/public.ts` — 공개 경로 목록이 여기 적혀 있다: 음악 기록, 공개 음악 대기열(`public-music.ts`), Discord 로그인(`web-auth.ts`), 게임 API(`game.ts`, SSE). 개발용 `dev-game.ts` 는 `NODE_ENV=development` + `GAME_DEV_AUTH=1` 일 때만
- `routes/public-music.ts` — 로그인 없는 대기열 보기·곡 추가만(`/api/music-queues…`). 설정 `publicMusicAdd`(기본 켜짐)가 꺼지면 403. 곡 추가는 IP 별 메모리 속도 제한(1분 5번, `CF-Connecting-IP` 우선), 검색어 200자, 요청자 `"Web"`. 응답 트랙은 `title·url·duration·thumbnail` 만 내보낸다(요청자 비노출). 순서 변경·삭제·자동 재생은 관리자 `music-control.ts` 에만 둔다
- `routes/api.ts` — 관리자: `status.ts`(상태·설정·키), `logs.ts`(요청 로그), `music-control.ts`(대기열 편집)
- `discord-oauth.ts`·`web-session-store.ts` — Discord OAuth2(`identify`)와 DB 세션(`WebSession`, 7일)

### 공통

- `src/shared/state.ts` — 설정(`aiProvider`·`model`·`imageRecognition`·`publicMusicAdd`·API 키·대시보드 비밀번호. 옛 `state.json` 에 `publicMusicAdd` 가 없으면 켜짐), 집계 통계, 이벤트·오류를 `data/state.json` 에 30초마다 저장. SIGTERM/SIGINT 때도 저장
- `src/shared/log-store.ts` — 비식별 요청 로그를 `data/logs/<날짜>.json` 에 저장
- `src/shared/ai-defaults.ts` — provider 별 기본 모델, 옛 기본값 이전
- `src/db/client.ts` — Prisma 클라이언트 (SQLite)

### Frontend (`frontend/src/`)

- `App.tsx` — 라우터: 공개 `/music`, `/game/limit/:code` + 로그인 필요한 `/admin`, `/admin/logs`, `/admin/settings`, `/admin/music`
- `pages/Music.tsx` — 공개는 재생 기록·통계 + 공개 곡 추가가 켜져 있으면 대기열 보기·곡 추가(`/api/music-queues`), 관리자(`editable`)는 대기열 편집까지(`/api/admin/music`)
- `pages/Settings.tsx` — 모델·이미지 인식·"공개 화면에서 곡 추가 허용" 스위치(누르면 바로 저장)·API 키
- `pages/game/` — 한계선 웹 테이블 (상태 GET + SSE, 오류가 이어지면 폴링)
- `pages/Dashboard.tsx`·`Logs.tsx`·`Settings.tsx`·`Login.tsx`, `components/Nav.tsx`
- `style.css` — 관리자·음악 화면 디자인 (light/dark, `next-themes` class 방식). 게임 화면은 `pages/game/limit.css`
- `public/sw.js`·`manifest.json` — 간단한 PWA (API 는 캐시하지 않음)

### 설정과 데이터

- `.env` — 비밀값과 설정 (커밋 금지). 템플릿은 `.env.example`
- `data/` — `state.json`, `logs/`, `music-logs.json`, SQLite DB. git 과 Docker 빌드에서 제외
- `prisma/schema.prisma` — 모델: `Contest*`, `WebSession`. 옛 모델 `Team`·`TeamMember`·`ActiveTeamSelection`·`TeamInvite`·`Conversation`·`ConversationMessage`·`Memo`·`TeamCalendarConnection`, enum `TeamRole` 은 2026-12-09 마이그레이션(`20261209150547_drop_legacy_team_tables`)으로 삭제했다(배포 시 자동 적용, 되돌릴 수 없음)
- `Dockerfile` — frontend 빌드 → backend 빌드 → 운영 이미지(ffmpeg, yt-dlp, Codex CLI 포함). 시작할 때 `prisma migrate deploy`. yt-dlp 는 풀이 스크립트(`yt-dlp-ejs`)가 들어 있는 `yt-dlp[default]` 로 설치하고, 빌드 끝에서 node 런타임과 `yt-dlp-ejs` 인식을 확인한다. 설치 줄은 `YTDLP_REFRESH` build-arg 에 묶여 있고, `deploy.yml` 이 main push·매주 월요일 03:00 UTC·수동 실행 때 실행 ID 를 넘겨 최신 yt-dlp 를 받는다

## Coding guidelines

### Think before coding
- 불확실하면 가정을 명시하고 물어볼 것. 여러 해석이 가능하면 조용히 하나 고르지 말고 제시.
- 더 간단한 방법이 있으면 말할 것. 필요하면 pushback.

### Simplicity first
- 요청한 것만 구현. 추측성 기능, 단일 사용 추상화, 불필요한 에러 핸들링 금지.
- 200줄이 50줄로 가능하면 다시 쓸 것.

### Surgical changes
- 요청과 직접 관련된 라인만 변경. 주변 코드 "개선", 리팩토링, 포매팅 금지.
- 내 변경으로 생긴 unused import/변수만 제거. 기존 dead code는 언급만.
- 기존 코드 스타일 따를 것.

### Goal-driven execution
- 작업을 검증 가능한 목표로 변환: "버그 수정" → "재현 테스트 작성 후 통과시키기"
- 멀티스텝 작업은 간단한 계획 작성: `[단계] → verify: [확인 방법]`

## Conventions

- Korean comments/logs for internal messages; English for code identifiers
- Toast notifications via `sonner` for user feedback
- API errors: return `{ error: string }` with appropriate HTTP status
- 채팅 답변 AI 호출은 `callAI()` 를 거친다. `/draw` 이미지 생성만 `draw.ts` 가 Codex CLI 를 직접 실행한다
- 새 공개 `/api` 경로는 `routes/public.ts` 에 명시적으로 추가하고 주석 목록도 고친다
- Inline styles in React only when truly dynamic; prefer CSS classes in `style.css`
- Test files colocated: `foo.ts` → `foo.test.ts`
- 지운 기능이 돌아오지 않게 막는 테스트가 있다: `definitions.test.ts`(명령 목록), `server.test.ts`(옛 API 404), `state.test.ts`, `message-policy.test.ts`, `prompt.test.ts`(고정 페르소나)

## NAS deployment

- Synology NAS running Docker (Container Manager), compose 예시는 `nas/docker-compose.yml`
- Bot container: `dusehd1/toro-bot:latest`
- Watchtower container auto-pulls new images (`nas/nas-sync.sh` 는 Task Scheduler 로 돌리는 대안)
- Volumes: `./data:/app/data` + Codex login (`${CODEX_HOME_HOST:-./codex}:/codex`)
