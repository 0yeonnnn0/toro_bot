# TORO frontend

TORO 봇의 웹 화면이다. React 19 + Vite + Tailwind CSS로 만들고, 빌드 결과(`dist/`)를 백엔드 Express 서버가 그대로 제공한다.

## 화면

- `/music` — 공개 음악 재생 기록·통계
- `/game/limit/:code` — Hit, Stay 웹 카드 게임 (Discord 로그인)
- `/admin`, `/admin/logs`, `/admin/settings`, `/admin/music` — 관리자 화면 (`/admin/login` 비밀번호)

## 명령

```bash
npm install          # .npmrc 에 legacy-peer-deps=true
npm run dev          # vite 개발 서버, /api 는 localhost:3000 백엔드로 프록시
npm run build        # dist/ 생성 (CI 와 Docker 가 실행)
npm run lint         # eslint
npx tsc --noEmit -p . # 타입 검사 (build 는 타입 검사를 하지 않는다)
```

전체 설명은 저장소 루트의 `README.md`와 `CLAUDE.md`를 본다.
