# 할 일 메모

나중에 손볼 것들. 처리하면 지우거나 결과를 적는다.

## 음악 재생이 가끔 끊김 (2026-12-09 기록)

### 증상

- 사용자가 음악이 가끔 끊긴다고 보고했다. 언제, 얼마나 자주 끊기는지는 아직 재지 않았다.

### 지금 구조 (2026-12-09 코드 기준)

1. `src/bot/music/stream.ts`
   - `yt-dlp` 로 오디오를 임시 파일에 받는다.
   - `ffmpeg` 가 받은 파일을 48kHz 스테레오 PCM(`s16le`)으로 바꿔 stdout 으로 넘긴다.
2. `createAudioResource(..., { inputType: StreamType.Raw, inlineVolume: true })`
   - `@discordjs/voice`(내부 `prism-media`)가 PCM 을 20ms 단위로 Opus 로 인코딩한다.
   - `inlineVolume` 때문에 모든 샘플에 볼륨 계산도 한 번 더 한다.
3. Opus 인코더는 `prism-media` 가 `@discordjs/opus` → `node-opus` → `opusscript` 순서로 찾는다.
   - 지금 `package.json` 에는 `opusscript`(JS/WASM 판)만 있다. 그래서 인코딩이 Node 메인 스레드에서 돈다.
   - 이때 멘션 답변·게임 SSE·웹 요청이 몰리면 프레임이 늦어져 끊길 수 있다(추정, 확인 안 함).

### 먼저 잴 것

- [ ] 재생 중 NAS 에서 `docker stats toro-bot` 으로 CPU 를 본다. 끊기는 순간에 튀는지도 본다.
- [ ] `docker compose logs toro-bot` 에서 끊길 때 `ffmpeg:` 오류나 yt-dlp 오류가 나오는지 본다.
- [ ] 끊김이 특정 곡이나 특정 시간대(NAS 백업 등)에만 나는지 확인한다.

### 고칠 후보 (위에서부터 시도)

> **결과 (2026-12-09):** 3번을 했다. 위 "지금 구조"는 바꾸기 전 기록이다.
> - WebM/Opus 는 `fs.createReadStream` → `createAudioResource(..., { inputType: StreamType.WebmOpus })` 로 디코딩·인코딩 없이 그대로 넘긴다.
> - Opus 가 아니면(m4a/aac 등) ffmpeg `-c:a libopus -b:a 128k -ar 48000 -ac 2 -f ogg` → `StreamType.OggOpus`. 이 경우도 JS 인코더를 쓰지 않는다.
> - 실제 형식은 yt-dlp `-o <id>.%(ext)s` + `--print after_move:%(filepath)s\t%(acodec)s\t%(ext)s` 로 받는다(확장자 고정 안 함).
> - `/volume` 과 볼륨 기능(`inlineVolume`, 기본 30%)을 지웠다. 소리는 원본 음량이고, 각자 Discord 에서 봇 음량을 조절한다. 원래 30%로 듣던 사람에게는 처음에 소리가 커진다.
> - 로컬 확인: 19초 유튜브 영상 하나를 받아 WebmOpus 리소스에서 Opus 패킷 949개(20ms, 약 19초)를 읽었다. 파이프라인은 `webm/opus demuxer` 하나뿐이고 인코더·볼륨 변환이 없다. 실제 음성 채널 재생은 아래 확인 방법대로 아직 해야 한다.
> - 그래서 1·2번은 하지 않았다. `opusscript` 는 이제 음악 재생 경로에서 쓰이지 않지만 의존성은 남겨 뒀다.

1. **네이티브 Opus 인코더 `@discordjs/opus` 추가**
   - `prism-media` 가 먼저 고르는 인코더라서 코드는 바꿀 필요가 없다.
   - **주의:** Docker 이미지가 `node:22-alpine`(musl)이다. 미리 빌드된 바이너리가 없으면 `make g++` 로 컴파일해야 한다.
     - 그래서 이 작업 전에는 Dockerfile 의 `make g++` 를 빼지 말 것.
     - `opusscript` 는 대체용으로 남겨 둔다.
2. **ffmpeg 가 바로 Opus 로 내보내기** (`-c:a libopus -f ogg` + `StreamType.OggOpus`)
   - JS 쪽 인코딩이 아예 없어진다.
   - 대신 `inlineVolume` 을 쓸 수 없다. `/volume`(기본 30%)을 ffmpeg 필터로 옮기거나, 바꿀 때 스트림을 다시 만드는 방법이 필요하다.
   - → Opus 가 아닌 원본에만 이 방식을 쓴다(위 결과).
3. `yt-dlp` 가 이미 `bestaudio[acodec=opus]` 를 받는다. 그러니 볼륨을 고정하면 재인코딩 없이 그대로 넘기는 방법도 있다(`StreamType.WebmOpus`).
   - → **했다** (위 결과).

### 확인 방법 (바꾼 뒤 반드시)

- [ ] 테스트 봇이나 NAS 배포본으로 음성 채널에서 `/play` → 10분 이상 재생하며 끊김을 확인한다.
- [ ] `/pause`·`/skip`·이전 곡·자동 재생이 그대로 되는지 확인한다. (`/volume` 은 지웠다)
- [ ] 바꾸기 전후 `docker stats` CPU 를 비교한다.

## yt-dlp 의 JS 런타임 경고 (2026-12-09 기록, 같은 날 대응함)

- 최신 yt-dlp(2026.12.06)로 로컬에서 받아 보니 "JS 런타임이 없으면 유튜브 추출은 지원 중단, 일부 포맷이 빠질 수 있다"는 경고가 나왔다. 기본으로 켜진 런타임은 deno 뿐이다. (봇은 `--no-warnings` 를 넘겨서 로그에는 안 보였다)
- 대응함:
  - `Dockerfile` 은 `yt-dlp[default]` 로 설치한다. 이 묶음에 풀이 스크립트 패키지 `yt-dlp-ejs` 가 들어 있다. 빌드 끝에서 `yt-dlp -v --js-runtimes node` 출력에 `JS runtimes: node-…` 와 `yt_dlp_ejs-…` 가 없으면 빌드를 멈춘다.
  - 모든 yt-dlp 호출은 `src/bot/music/ytdlp.ts` 의 `spawnYtdlp` 로만 띄우고, 앞에 `--js-runtimes node:<process.execPath>` 를 붙인다. 테스트(`ytdlp.test.ts`)가 호출마다 붙는지, 다른 곳에서 yt-dlp 를 직접 띄우지 않는지 확인한다.
  - yt-dlp 최소 버전은 2025.11.12(이 옵션이 생긴 버전), node 는 22 이상이다. 낮은 yt-dlp 는 `no such option: --js-runtimes` 로 바로 실패한다(2025.10.22 로 확인). 옛 버전과 맞출 방법은 문서에 없다.
- 확인 결과 (2026-12-09, Mac 로컬, `uvx --from 'yt-dlp[default]'` 2026.12.06 + node 24):
  - 옵션 없이: 위 경고가 나온다. 포맷 목록에 Opus 249·250·251, m4a 139·140 은 있었다.
  - `--js-runtimes node`: 경고가 없어지고 `[jsc:node] Solving JS challenges using node` 가 나온다. 풀이 스크립트는 `source: python package`(원격으로 받지 않음). 포맷 목록은 같고 18(mp4 영상+음성)이 하나 더 나왔다. 251(webm/opus)을 받았다.
  - `yt-dlp-ejs` 없이(`yt-dlp` 만 설치) node 만 켜면 "challenge solving failed" 경고가 난다. 그래서 `[default]` 가 필요하다.
  - 저장소의 `searchTracks`(URL·검색어)와 `downloadAudio` 를 tsx 로 실제 실행해 결과와 WebM/Opus 파일(`webm-opus` 재생 방식)을 확인했다.
- 아직 확인 못 함: Docker 이미지 안에서의 빌드·실행(로컬 Docker 데몬이 꺼져 있었다). 다음 배포 뒤 아래로 확인한다.

  ```bash
  docker exec toro-bot yt-dlp -v --js-runtimes node 2>&1 | grep -E 'JS runtimes|Optional libraries'
  ```

## Docker 이미지 정리 후보 (음악 작업 때 같이)

- 운영 이미지의 `make g++` 와 의존성 `sodium-native` 는 지금 실제로 안 쓰일 가능성이 높다.
  - `@discordjs/voice` 0.19 는 Node 내장 `aes-256-gcm` 을 먼저 쓴다.
  - `sodium-native` 는 미리 빌드된 파일을 쓴다.
- 하지만 위 `@discordjs/opus` 를 넣으면 `make g++` 가 필요할 수 있다. 음성 재생을 실제로 확인한 뒤에만 뺀다.
