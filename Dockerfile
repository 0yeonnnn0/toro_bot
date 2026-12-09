# --- Frontend build ---
FROM node:22-alpine AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json frontend/.npmrc ./
RUN npm ci --legacy-peer-deps
COPY frontend/ .
RUN npm run build

# --- Backend build ---
FROM node:22-alpine AS backend
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY prisma ./prisma
RUN npm ci
RUN npx prisma generate
COPY src/ ./src/
RUN npx tsc

# --- Production ---
FROM node:22-alpine
RUN apk add --no-cache ffmpeg python3 make g++ py3-pip curl \
    && npm install -g @openai/codex
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY prisma ./prisma
RUN npm ci --omit=dev
COPY --from=backend /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=backend /app/dist ./dist/
COPY --from=frontend /app/frontend/dist ./frontend/dist
# yt-dlp 는 유튜브 변경을 따라가야 해서 자주 바뀐다. 이 줄만 YTDLP_REFRESH 에 묶어
# 앞 레이어 캐시는 그대로 두고 맨 끝에 둔다. 값이 바뀔 때마다(주간 재빌드 등) 빌드 캐시를 쓰지 않고 그때의 최신 yt-dlp 를 받는다.
# yt-dlp[default] 에는 유튜브 JS 챌린지 풀이 스크립트(yt-dlp-ejs)가 들어 있다. 앱은 --js-runtimes node 로
# 이 이미지의 node 를 런타임으로 켠다(src/bot/music/ytdlp.ts). 아래에서 둘 다 인식되는지 확인하고, 아니면 빌드를 멈춘다.
# (yt-dlp -v 는 URL 이 없으면 사용법 오류로 끝나므로 종료 코드는 보지 않고 디버그 출력만 본다)
ARG YTDLP_REFRESH=manual
RUN echo "yt-dlp refresh: ${YTDLP_REFRESH}" \
    && pip3 install --no-cache-dir --break-system-packages --upgrade "yt-dlp[default]" \
    && yt-dlp --version \
    && ytdlp_debug="$(yt-dlp -v --js-runtimes node 2>&1 || true)" \
    && echo "${ytdlp_debug}" | grep -E '^\[debug\] (Optional libraries|JS runtimes):' \
    && echo "${ytdlp_debug}" | grep -q '^\[debug\] JS runtimes: node-' \
    && echo "${ytdlp_debug}" | grep -q 'yt_dlp_ejs-'
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD curl -fsS http://localhost:${DASHBOARD_PORT:-3000}/healthz || exit 1
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/index.js"]
