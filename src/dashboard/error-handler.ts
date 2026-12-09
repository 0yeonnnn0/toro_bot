// 마지막 오류 처리 미들웨어. 본문 해석 실패 등도 HTML 대신 { error } JSON 으로 돌려준다 (스택은 넣지 않는다).
import type { ErrorRequestHandler } from "express";

/** body-parser·send 가 오류에 붙이는 정보 */
interface HttpLikeError {
  type?: unknown;
  status?: unknown;
}

const NOT_FOUND = 404;

function clientErrorStatus(status: unknown): number | null {
  return typeof status === "number" && status >= 400 && status < 500 ? status : null;
}

export const jsonErrorHandler: ErrorRequestHandler = (err: unknown, _req, res, next) => {
  if (res.headersSent) return next(err);
  const info: HttpLikeError = typeof err === "object" && err !== null ? (err as HttpLikeError) : {};
  if (info.type === "entity.parse.failed") return res.status(400).json({ error: "invalid_body" });
  if (info.type === "entity.too.large") return res.status(413).json({ error: "too_large" });
  // 그 밖의 4xx(지원하지 않는 인코딩, 화면 파일 없음 등)는 상태를 살려 둔다 — 500 으로 바꾸지 않는다
  const status = clientErrorStatus(info.status);
  if (status !== null) return res.status(status).json({ error: status === NOT_FOUND ? "not_found" : "bad_request" });
  console.error("[대시보드] 처리하지 못한 오류:", err);
  return res.status(500).json({ error: "internal" });
};
