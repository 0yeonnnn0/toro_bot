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

1. **네이티브 Opus 인코더 `@discordjs/opus` 추가**
   - `prism-media` 가 먼저 고르는 인코더라서 코드는 바꿀 필요가 없다.
   - **주의:** Docker 이미지가 `node:22-alpine`(musl)이다. 미리 빌드된 바이너리가 없으면 `make g++` 로 컴파일해야 한다.
     - 그래서 이 작업 전에는 Dockerfile 의 `make g++` 를 빼지 말 것.
     - `opusscript` 는 대체용으로 남겨 둔다.
2. **ffmpeg 가 바로 Opus 로 내보내기** (`-c:a libopus -f ogg` + `StreamType.OggOpus`)
   - JS 쪽 인코딩이 아예 없어진다.
   - 대신 `inlineVolume` 을 쓸 수 없다. `/volume`(기본 30%)을 ffmpeg 필터로 옮기거나, 바꿀 때 스트림을 다시 만드는 방법이 필요하다.
3. `yt-dlp` 가 이미 `bestaudio[acodec=opus]` 를 받는다. 그러니 볼륨을 고정하면 재인코딩 없이 그대로 넘기는 방법도 있다(`StreamType.WebmOpus`).

### 확인 방법 (바꾼 뒤 반드시)

- [ ] 테스트 봇이나 NAS 배포본으로 음성 채널에서 `/play` → 10분 이상 재생하며 끊김을 확인한다.
- [ ] `/volume` 조절, `/pause`·`/skip`·자동 재생이 그대로 되는지 확인한다.
- [ ] 바꾸기 전후 `docker stats` CPU 를 비교한다.

## Docker 이미지 정리 후보 (음악 작업 때 같이)

- 운영 이미지의 `make g++` 와 의존성 `sodium-native` 는 지금 실제로 안 쓰일 가능성이 높다.
  - `@discordjs/voice` 0.19 는 Node 내장 `aes-256-gcm` 을 먼저 쓴다.
  - `sodium-native` 는 미리 빌드된 파일을 쓴다.
- 하지만 위 `@discordjs/opus` 를 넣으면 `make g++` 가 필요할 수 있다. 음성 재생을 실제로 확인한 뒤에만 뺀다.
