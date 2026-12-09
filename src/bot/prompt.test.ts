import { describe, it, expect } from "vitest";
import DEFAULT_PRESETS from "./prompt/default-presets";
import { buildPromptWithCustom } from "./prompt";

describe("prompt persona", () => {
  it("exposes only the fixed TORO persona", () => {
    expect(Object.keys(DEFAULT_PRESETS)).toEqual(["neko"]);
    expect(DEFAULT_PRESETS.neko.name).toBe("TORO");
    expect(DEFAULT_PRESETS).not.toHaveProperty("yeonnnn");
    expect(DEFAULT_PRESETS).not.toHaveProperty("youngjun");
  });

  it("builds the same TORO prompt for every user", () => {
    const originalOwner = process.env.OWNER_ID;
    process.env.OWNER_ID = "test-owner-123";
    try {
      const ownerPrompt = buildPromptWithCustom("test-owner-123");
      const userPrompt = buildPromptWithCustom("some-random-user");
      expect(ownerPrompt).toContain("TORO");
      expect(userPrompt).toBe(ownerPrompt);
    } finally {
      if (originalOwner === undefined) delete process.env.OWNER_ID;
      else process.env.OWNER_ID = originalOwner;
    }
  });
});
