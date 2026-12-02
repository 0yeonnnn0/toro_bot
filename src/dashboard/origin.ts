import type { Request } from "express";
import { publicBaseUrl } from "./discord-oauth";

/**
 * 같은 출처로 볼 주소. 공개 주소(TORO_PUBLIC_URL 등)가 설정돼 있으면 그 origin,
 * 없으면 요청이 들어온 프로토콜과 Host 로 만든다 (로컬 개발용).
 */
export function expectedOrigin(req: Request): string {
  const base = publicBaseUrl();
  if (base) {
    try {
      return new URL(base).origin;
    } catch {
      // 잘못된 공개 주소 설정은 그대로 비교해 같은 출처로 인정되지 않게 한다
      return base;
    }
  }
  return `${req.protocol}://${req.headers.host}`;
}

/** 상태를 바꾸는 요청(POST)이 우리 화면에서 왔는지 Origin 헤더로 확인한다. */
export function isSameOrigin(req: Request): boolean {
  return req.headers.origin === expectedOrigin(req);
}
