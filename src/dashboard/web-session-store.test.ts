import crypto from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/client", () => ({
  prisma: {
    webSession: {
      create: vi.fn(),
      findUnique: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

import { prisma } from "../db/client";
import { prismaWebSessionStore, webUserProfile } from "./web-session-store";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

describe("web-session-store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.webSession.create).mockResolvedValue({} as never);
    vi.mocked(prisma.webSession.deleteMany).mockResolvedValue({ count: 0 } as never);
  });

  it("stores only a hash of the token", async () => {
    const token = await prismaWebSessionStore.create(
      { id: "user_1", username: "tester", globalName: "테스터", avatar: "abc" },
      NOW,
    );

    expect(token.length).toBeGreaterThan(20);
    const call = vi.mocked(prisma.webSession.create).mock.calls[0][0];
    expect(call.data.id).not.toBe(token);
    expect(call.data.id).toBe(sha256(token));
    expect(call.data).toMatchObject({
      discordUserId: "user_1",
      username: "tester",
      globalName: "테스터",
      avatar: "abc",
    });
    expect((call.data.expiresAt as Date).getTime()).toBe(NOW + 7 * DAY_MS);
    // 만료된 행 정리
    expect(prisma.webSession.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lt: new Date(NOW) } } });
  });

  it("returns the user for a live token and null for an expired one", async () => {
    vi.mocked(prisma.webSession.findUnique).mockResolvedValueOnce({
      id: sha256("live"),
      discordUserId: "user_1",
      username: "tester",
      globalName: null,
      avatar: null,
      expiresAt: new Date(NOW + DAY_MS),
      createdAt: new Date(NOW - DAY_MS),
    } as never);

    await expect(prismaWebSessionStore.get("live", NOW)).resolves.toEqual({
      id: "user_1",
      username: "tester",
      globalName: null,
      avatar: null,
    });
    expect(prisma.webSession.findUnique).toHaveBeenCalledWith({ where: { id: sha256("live") } });
    expect(prisma.webSession.deleteMany).not.toHaveBeenCalled();

    vi.mocked(prisma.webSession.findUnique).mockResolvedValueOnce({
      id: sha256("old"),
      discordUserId: "user_1",
      username: "tester",
      globalName: null,
      avatar: null,
      expiresAt: new Date(NOW - 1),
      createdAt: new Date(NOW - 8 * DAY_MS),
    } as never);

    await expect(prismaWebSessionStore.get("old", NOW)).resolves.toBeNull();
    // 동시 정리와 겹쳐도 오류가 나지 않게 deleteMany 로 지운다
    expect(prisma.webSession.deleteMany).toHaveBeenCalledWith({ where: { id: sha256("old") } });
  });

  it("returns null without a token", async () => {
    await expect(prismaWebSessionStore.get(undefined)).resolves.toBeNull();
    await expect(prismaWebSessionStore.get("")).resolves.toBeNull();
    await prismaWebSessionStore.delete(undefined);

    expect(prisma.webSession.findUnique).not.toHaveBeenCalled();
    expect(prisma.webSession.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes the session row by token hash", async () => {
    await prismaWebSessionStore.delete("live");

    expect(prisma.webSession.deleteMany).toHaveBeenCalledWith({ where: { id: sha256("live") } });
  });

  it("builds a public profile with a display name and avatar URL", () => {
    expect(webUserProfile({ id: "user_1", username: "tester", globalName: "테스터", avatar: "abc" })).toEqual({
      id: "user_1",
      displayName: "테스터",
      avatarUrl: "https://cdn.discordapp.com/avatars/user_1/abc.png?size=128",
    });
    expect(webUserProfile({ id: "user_1", username: "tester", globalName: null, avatar: null })).toEqual({
      id: "user_1",
      displayName: "tester",
      avatarUrl: null,
    });
  });
});
