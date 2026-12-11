# TORO Home Server Deployment

## 실행

```bash
docker compose build
docker compose up -d
docker compose logs -f --tail=100
```

SQLite DB는 `./data:/app/data` 볼륨에 저장된다. Compose 파일은 `DATABASE_URL` 기본값을 `file:/app/data/toro.db`로 제공한다. 컨테이너 시작 시 `prisma migrate deploy` 후 앱을 시작한다. ffmpeg, yt-dlp, Codex CLI가 이미지에 포함된다.

## yt-dlp 주간 갱신

유튜브가 바뀌면 오래된 yt-dlp 는 검색·다운로드가 깨진다. 그래서 이미지를 주기적으로 다시 빌드한다.

- `.github/workflows/deploy.yml` 은 main push 때, 매주 월요일 03:00 UTC(한국 12:00)에, Actions 화면의 "Run workflow"(수동) 때 `dusehd1/toro-bot:latest` 를 다시 빌드해 푸시한다.
- `Dockerfile` 의 yt-dlp 설치 줄은 `ARG YTDLP_REFRESH` 에 묶여 있다. 워크플로가 실행마다 다른 값(`run_id-run_attempt`)을 넘기므로 이 줄은 빌드 캐시를 쓰지 않고 그때의 최신 yt-dlp 를 받는다. 지금 워크플로는 빌드 캐시(GHA cache)를 쓰지 않지만, 나중에 캐시를 켜도 yt-dlp 는 새로 받는다.
- 설치는 `pip3 install ... "yt-dlp[default]"` 이다. `[default]` 에 유튜브 JS 챌린지 풀이 스크립트(`yt-dlp-ejs`)가 들어 있고, 앱은 모든 yt-dlp 호출에 `--js-runtimes node:<node 경로>` 를 붙여 이미지의 node 로 푼다(`src/bot/music/ytdlp.ts`). 빌드 끝에서 `yt-dlp -v --js-runtimes node` 출력에 `JS runtimes: node-…` 와 `yt_dlp_ejs-…` 가 없으면 빌드가 실패한다. yt-dlp 는 2025.11.12 이상, node 는 22 이상이어야 한다.
- 로컬에서 직접 빌드할 때 최신 yt-dlp 를 받으려면 `docker compose build --build-arg YTDLP_REFRESH=$(date +%s)` 처럼 값을 바꿔 준다.
- GitHub 는 저장소에 60일 동안 활동이 없으면 예약 실행(schedule)을 멈출 수 있다. 멈췄으면 Actions 화면에서 다시 켠다.

NAS 가 새 이미지를 자동으로 받는지는 저장소 밖(NAS 설정)이라 여기서 확인할 수 없다. 레포에는 두 방법이 준비돼 있다: compose 의 Watchtower label(`com.centurylinklabs.watchtower.enable=true`)과 Task Scheduler 용 `nas/nas-sync.sh`. 확인 방법:

```bash
# NAS 에서
docker ps --format '{{.Names}} {{.Image}}' | grep -i watchtower    # Watchtower 컨테이너가 떠 있는지
tail -n 20 /volume1/docker/toro-bot/sync.log                        # nas-sync.sh 를 쓰면 최근 실행 기록
docker exec toro-bot yt-dlp --version                               # 실제 쓰는 yt-dlp 버전 (주간 빌드 날짜 근처여야 함)
docker exec toro-bot yt-dlp -v --js-runtimes node 2>&1 | grep -E 'JS runtimes|Optional libraries'  # node 런타임과 yt_dlp_ejs 가 보여야 함
docker image inspect dusehd1/toro-bot:latest --format '{{.Created}}' # 받은 이미지 생성 시각
```

월요일 빌드 뒤 하루가 지나도 `yt-dlp --version` 이 그대로면 자동 갱신이 안 되는 것이다. 이때는 `docker compose pull && docker compose up -d` 로 직접 받는다.

## 음악 재생

- 유튜브 오디오가 WebM/Opus 면 디코딩·인코딩 없이 Opus 패킷을 그대로 Discord 로 넘긴다. Opus 가 아니면(m4a/aac 등) ffmpeg(libopus)로 Ogg/Opus 로 바꿔 넘긴다. 둘 다 Node 쪽 JS Opus 인코더(`opusscript`)를 쓰지 않는다.
- 볼륨 조절 기능(`/volume`)은 없다. 소리는 원본 음량으로 나가고, 듣는 사람이 Discord 에서 봇 사용자 음량을 조절한다.
- Alpine `ffmpeg` 의 libopus 포함 여부는 `docker exec toro-bot ffmpeg -hide_banner -encoders | grep libopus` 로 확인한다.

채팅 기본 AI는 OpenAI API 키가 아니라 Codex CLI 연결을 사용한다. 컨테이너는 `CODEX_HOME=/codex`를 읽고, compose는 호스트의 `${CODEX_HOME_HOST:-./codex}`를 `/codex`로 마운트한다. NAS에서는 Codex CLI 로그인을 한 뒤 `auth.json`/`config.toml`을 `/volume1/docker/toro-bot/codex/` 아래에 두거나, `.env`에 `CODEX_HOME_HOST=/path/to/.codex`를 지정한다. Codex CLI가 세션 토큰을 갱신할 수 있어야 하므로 이 마운트는 read-write다. `GOOGLE_API_KEY`는 Codex 실패 시 Gemini로 다시 시도할 때와 이미지가 붙은 멘션을 Gemini로 보낼 때 쓴다.

## 이미지 생성

`/draw`와 자연어 이미지 요청은 Codex CLI/ChatGPT 로그인 세션으로만 그린다. OpenAI·Google 이미지 API로 다시 시도하는 경로는 없다. Codex가 실패하면 실패 메시지를 보낸다. 제한 시간은 `CODEX_IMAGE_TIMEOUT_MS`, 없으면 `CODEX_TIMEOUT_MS`, 둘 다 없으면 5분이다. 예전 `.env`에 `OPENAI_IMAGE_MODEL`, `GOOGLE_IMAGE_MODEL`이 남아 있어도 쓰이지 않으므로 지워도 된다.

## 웹 게임과 Discord 로그인

Hit, Stay 웹 테이블(`/game/limit/:code`)은 Discord OAuth2 로그인을 쓴다.

- `.env`: `TORO_PUBLIC_URL`(공개 HTTPS 주소), `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`
- Discord 개발자 포털 OAuth2 Redirect에 `<TORO_PUBLIC_URL>/api/auth/discord/callback` 등록
- 로그인 세션은 DB(`WebSession`)에 7일 동안 남는다. 게임 방과 진행 중인 판은 메모리에만 있어 컨테이너가 다시 뜨면 사라진다. 그래서 게임하는 동안에는 main에 머지하지 않는다.

NAS 기본 공개 URL은 `https://bot.yeonnnn.xyz`다.

## 공개 음악 곡 추가

공개 화면 `/music` 에서 로그인 없이 현재 대기열에 곡을 추가할 수 있다. 관리자 `/admin/settings` 의 "공개 화면에서 곡 추가 허용" 스위치로 켜고 끄며, 처음 값은 켜짐이다(`data/state.json` 의 `config.publicMusicAdd`, 키가 없으면 켜짐). 끄면 공개 대기열 API 는 403 이고 화면은 기록·통계만 보여 준다. 순서 변경·삭제·자동 재생은 관리자 API(`/api/admin/music/...`)에만 있다.

새 공개 API:

- `GET /api/music-queues/settings` — `{ publicAdd }`
- `GET /api/music-queues`, `GET /api/music-queues/:guildId` — 현재 대기열 (요청자 정보 없음)
- `POST /api/music-queues/:guildId/tracks` — `{ query }` 로 곡 추가. IP 별 1분 5번(초과 시 429), 검색어 200자까지

운영 주의:

- 속도 제한은 메모리에 있어 컨테이너가 다시 뜨면 초기화된다. IP 는 `CF-Connecting-IP` 헤더를 먼저 쓰고 없으면 접속 IP 를 쓴다. 이 헤더는 누구나 보낼 수 있으므로, 원 서버 포트가 Cloudflare 를 거치지 않고 바깥에 열려 있으면 헤더를 바꿔 제한을 피할 수 있다. 원 서버는 Cloudflare(터널)로만 열어 둔다.
- 배포 뒤 Cloudflare Access(또는 WAF 규칙)가 새 경로 `/api/music-queues*` 를 막고 있지 않은지 확인한다. 로그인하지 않은 브라우저(시크릿 창)로 `/music` 을 열어 Playlist 탭이 보이는지, `https://<공개 주소>/api/music-queues/settings` 가 Access 로그인 화면이 아니라 JSON 을 돌려주는지 본다. 반대로 `/api/admin/*` 를 Access 로 막아 두었다면 그 규칙은 그대로 둔다.

## Discord 권한과 멘션 맥락

TORO는 일반 대화에 자동으로 끼어들지 않고, `@TORO` 멘션 또는 명령어에 응답한다. 멘션 답변 시 현재 채널/스레드의 최근 2시간 메시지를 우선 사용하며, 2시간 안의 메시지가 50개 미만이면 최근 50개까지 거슬러 올라간다.

운영 봇에는 다음 권한이 필요하다.

- Discord Developer Portal에서 `Message Content Intent`, `Server Members Intent` 활성화
- 서버/채널 권한: `View Channel`, `Read Message History`, `Send Messages`
- 스레드 권한: `Send Messages in Threads`, `Read Message History`
- 음악: 음성 채널 `Connect`, `Speak`

검색/최신/뉴스/가격/추천/비교 등 최신 정보가 필요해 보이는 멘션은 고정된 검색 서비스의 결과를 추가 맥락으로 붙인다. Discord 사용자가 제공한 임의 URL은 서버 내부망 접근 위험을 막기 위해 직접 가져오지 않는다. 검색이 실패해도 답변 자체는 현재 Discord 대화 맥락만으로 계속 진행한다.

## NAS 영구 이름 전환: discord-bot → toro-bot

기존 NAS 배포가 아직 `/volume1/docker/discord-bot`, service/container `discord-bot` 이름을 쓰고 있다면 임시로 image만 바꾸지 말고 한 번에 영구 전환한다.

1. NAS에 SSH 접속한다.
2. 기존 데이터 백업을 만든 뒤 디렉터리와 compose/service 이름을 `toro-bot`으로 바꾼다.
3. Synology Task Scheduler의 스크립트 경로도 `/volume1/docker/toro-bot/nas-sync.sh`로 바꾼다.

레포의 `nas/migrate-discord-bot-to-toro-bot.sh`를 NAS에 복사해서 실행하면 된다.

```bash
# NAS에서 실행
cd /volume1/docker
curl -fsSL https://raw.githubusercontent.com/0yeonnnn0/toro_bot/main/nas/migrate-discord-bot-to-toro-bot.sh -o migrate-discord-bot-to-toro-bot.sh
chmod +x migrate-discord-bot-to-toro-bot.sh
./migrate-discord-bot-to-toro-bot.sh
```

마이그레이션 결과:
- 기존 `/volume1/docker/discord-bot` 전체를 `/volume1/docker/toro-bot-migration-backups/<timestamp>/discord-bot`에 백업한다.
- 기존 컨테이너/compose를 내린다.
- `/volume1/docker/discord-bot`을 `/volume1/docker/toro-bot`으로 rename한다.
- compose service/container/image를 모두 `toro-bot` 기준으로 재작성한다.
- Watchtower가 label-enable 모드에서도 감시하도록 `com.centurylinklabs.watchtower.enable=true` label을 붙인다.
- `DATABASE_URL` 기본값을 `file:/app/data/toro.db`로 보강한다.
- Codex CLI 로그인 캐시 마운트를 위해 `/volume1/docker/toro-bot/codex`를 만들고 `/codex`로 마운트한다.
- 최신 `dusehd1/toro-bot:latest` 이미지를 pull하고 새 컨테이너를 띄운다.

전환 후 확인:

```bash
cd /volume1/docker/toro-bot
docker compose ps -a
docker compose logs --tail=200 toro-bot
```

Task Scheduler에 기존 `/volume1/docker/discord-bot/nas-sync.sh`가 등록되어 있으면 반드시 `/volume1/docker/toro-bot/nas-sync.sh`로 바꾼다.

자동 업데이트 작업은 Synology Task Scheduler에서 root 권한 또는 Docker socket 접근 권한이 있는 사용자로 실행해야 한다. 예시 명령:

```bash
/volume1/docker/toro-bot/nas-sync.sh
```

스크립트는 Docker Hub의 `dusehd1/toro-bot:latest`를 pull한 뒤 이미지 ID/digest가 바뀌었거나 현재 컨테이너가 최신 이미지를 쓰지 않을 때만 `docker compose up -d --remove-orphans toro-bot`로 재생성한다. 실행 로그는 `/volume1/docker/toro-bot/sync.log`에 남는다.

## 옛 DB 테이블

팀·대화 기록·메모·캘린더 기능이 쓰던 `Team`, `TeamMember`, `ActiveTeamSelection`, `TeamInvite`, `Conversation`, `ConversationMessage`, `Memo`, `TeamCalendarConnection` 테이블과 `TeamRole` enum은 2026-12-09 마이그레이션 `20261209150547_drop_legacy_team_tables`로 삭제했다. 컨테이너 시작 때 `prisma migrate deploy`가 자동으로 적용하므로, 이 마이그레이션이 main에 올라간 뒤 처음 뜨는 컨테이너에서 NAS DB의 해당 테이블과 데이터가 지워진다. 되돌릴 수 없다. 공모전(`Contest*`)과 `WebSession` 테이블은 건드리지 않는다.

이전 이미지로 되돌려도 `prisma migrate deploy`는 "적용할 마이그레이션 없음"으로 통과하고 옛 테이블은 다시 만들지 않는다. 옛 테이블을 쓰지 않는 이미지(팀·캘린더·메모 코드를 지운 뒤의 이미지)로만 되돌린다.

캘린더 기능이 쓰던 `data/token-encryption.key`가 NAS에 남아 있으면 백업 후 지워도 된다.

## 컨테이너가 바로 종료될 때 확인할 것

```bash
docker compose logs --tail=200 toro-bot
cat .env | grep -E '^(DATABASE_URL|DISCORD_TOKEN|DASHBOARD_SECRET|AI_PROVIDER)=' | cut -d= -f1
```

주요 원인:
- `DATABASE_URL`이 없는 기존 `.env`: 최신 Compose에서는 기본값을 넣어 방지한다.
- 오래된 DB에 같은 Discord `guildId` 팀이 중복됨: 과거 마이그레이션 `20260524130000_unique_team_guild`(`Team.guildId` unique)가 실패할 수 있다. 이 경우 중복 row를 정리한 뒤 다시 `docker compose up -d` 한다.
