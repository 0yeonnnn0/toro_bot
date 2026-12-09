import crypto from "crypto";
import { prisma } from "../db/client";

/** 로그인 세션 유지 기간 (7일). 쿠키 maxAge 도 같은 값을 쓴다. */
export const WEB_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;
const AVATAR_SIZE = 128;

export interface WebSessionUser {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
}

export interface WebSessionStore {
  /** 세션을 만들고 토큰 원문을 돌려준다. 7일 뒤 만료되며, 만들 때 만료된 행을 정리한다. */
  create(user: WebSessionUser, now?: number): Promise<string>;
  /** 토큰의 사용자. 없거나 만료면 null (만료 행은 지운다). */
  get(token: string | undefined, now?: number): Promise<WebSessionUser | null>;
  delete(token: string | undefined): Promise<void>;
}

/** DB 에는 토큰 원문 대신 sha256 hex 만 저장한다. */
function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// prisma 는 메서드 안에서만 쓴다 — 모듈을 import 하는 것만으로 DB 에 접근하지 않는다.
export const prismaWebSessionStore: WebSessionStore = {
  async create(user, now = Date.now()) {
    await prisma.webSession.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
    const token = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
    await prisma.webSession.create({
      data: {
        id: hashToken(token),
        discordUserId: user.id,
        username: user.username,
        globalName: user.globalName,
        avatar: user.avatar,
        expiresAt: new Date(now + WEB_SESSION_TTL_MS),
      },
    });
    return token;
  },

  async get(token, now = Date.now()) {
    if (!token) return null;
    const id = hashToken(token);
    const row = await prisma.webSession.findUnique({ where: { id } });
    if (!row) return null;
    if (row.expiresAt.getTime() <= now) {
      // 동시에 정리돼 행이 이미 없어도 오류가 나지 않게 deleteMany 를 쓴다
      await prisma.webSession.deleteMany({ where: { id } });
      return null;
    }
    return { id: row.discordUserId, username: row.username, globalName: row.globalName, avatar: row.avatar };
  },

  async delete(token) {
    if (!token) return;
    await prisma.webSession.deleteMany({ where: { id: hashToken(token) } });
  },
};

/** 화면·API 에 내보내는 공개 프로필. */
export function webUserProfile(user: WebSessionUser): { id: string; displayName: string; avatarUrl: string | null } {
  return {
    id: user.id,
    displayName: user.globalName || user.username,
    avatarUrl: user.avatar
      ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=${AVATAR_SIZE}`
      : null,
  };
}
