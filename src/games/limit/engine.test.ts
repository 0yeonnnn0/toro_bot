import { describe, expect, it } from "vitest";
import { LIMIT_CONFIG, type Card } from "./config";
import {
  anteForRound,
  applyAction,
  bettingCap,
  createGame,
  defaultContext,
  handTotal,
  legalActions,
  shuffledDeck,
  type Action,
  type GameState,
} from "./engine";
import { act, rigged, seqRng } from "./test-helpers";

describe("limit engine: setup and reveal", () => {
  it("builds the 35-card deck", () => {
    const deck = shuffledDeck(seqRng([0.1, 0.7, 0.3]));
    const counts: Record<string, number> = {};
    for (const card of deck) counts[card] = (counts[card] ?? 0) + 1;
    expect(deck).toHaveLength(35);
    expect(counts).toEqual({ "7": 1, "6": 2, "5": 3, "4": 4, "3": 5, "2": 6, "1": 7, "-1": 7 });
  });

  it("raises the ante by 1 after every 10 rounds", () => {
    expect([1, 10, 11, 20, 21].map(r => anteForRound(r, LIMIT_CONFIG))).toEqual([1, 1, 2, 2, 3]);
  });

  it("uses the whole 5..12 limit range", () => {
    expect(defaultContext(() => 0).deal(1, 2, () => 0).limit).toBe(5);
    expect(defaultContext(() => 0.9999).deal(1, 2, () => 0.9999).limit).toBe(12);
  });

  it("deals limits from the given config's range", () => {
    const config = { ...LIMIT_CONFIG, limitMin: 3, limitMax: 4 };
    expect(defaultContext(() => 0, config).deal(1, 2, () => 0).limit).toBe(3);
    expect(defaultContext(undefined, config).deal(1, 2, () => 0.9999).limit).toBe(4);
  });

  it("rejects bad createGame input", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]], deck: [] }]);
    expect(() => createGame(["a"], LIMIT_CONFIG, ctx)).toThrow(Error);
    expect(() => createGame(["a", "b", "c", "d", "e", "f"], LIMIT_CONFIG, ctx)).toThrow(Error);
    expect(() => createGame(["a", "a"], LIMIT_CONFIG, ctx)).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { chips: [30] })).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { chips: [30, 0] })).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { chips: [30, -5] })).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { chips: [30, 2.5] })).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 2 })).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: -1 })).toThrow(Error);
    expect(() => createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0.5 })).toThrow(Error);
  });

  it("starts round 1: everyone pays the ante and gets 3 cards", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6]], deck: [7] }]);
    const s = createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0 });
    expect(s.round).toBe(1);
    expect(s.phase).toBe("reveal");
    expect(s.limit).toBe(9);
    expect(s.pot).toBe(2);
    expect(s.players.map(p => [p.chips, p.contributed, p.hand])).toEqual([[29, 1, [1, 2, 3]], [29, 1, [4, 5, 6]]]);
    expect(s.pending).toEqual(["a", "b"]);
  });

  it("charges everyone the smallest stack when it is below the ante", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 1, 1], [2, 2, 2], [3, 3, 3]], deck: [] }]);
    const s = createGame(["a", "b", "c"], { ...LIMIT_CONFIG, anteBase: 3 }, ctx, { chips: [2, 30, 30], dealer: 0 });
    expect(s.ante).toBe(2);
    expect(s.pot).toBe(6);
    expect(s.players.map(p => p.chips)).toEqual([0, 28, 28]);
  });

  it("waits for every reveal, then starts bet1 at the dealer", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6], [1, 1, 1]], deck: [] }]);
    let s = createGame(["a", "b", "c"], LIMIT_CONFIG, ctx, { dealer: 1 });
    s = act(s, ctx, { type: "reveal", playerId: "a", cardIndex: 2 }, { type: "reveal", playerId: "c", cardIndex: 0 });
    expect(s.phase).toBe("reveal");
    s = applyAction(s, { type: "reveal", playerId: "b", cardIndex: 1 }, ctx);
    expect(s.phase).toBe("bet1");
    expect(s.turn).toBe(1);
    expect(s.players.map(p => p.revealIndex)).toEqual([2, 1, 0]);
  });

  it("rejects a bad or repeated reveal", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6]], deck: [] }]);
    const s = createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0 });
    expect(() => applyAction(s, { type: "reveal", playerId: "a", cardIndex: 3 }, ctx)).toThrow(expect.objectContaining({ code: "invalid_card" }));
    const s2 = applyAction(s, { type: "reveal", playerId: "a", cardIndex: 0 }, ctx);
    expect(() => applyAction(s2, { type: "reveal", playerId: "a", cardIndex: 1 }, ctx)).toThrow(expect.objectContaining({ code: "already_acted" }));
    expect(() => applyAction(s, { type: "reveal", playerId: "zz", cardIndex: 0 }, ctx)).toThrow(expect.objectContaining({ code: "unknown_player" }));
  });

  it("does not mutate the input state", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6]], deck: [] }]);
    const s = createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0 });
    const snapshot = structuredClone(s);
    applyAction(s, { type: "reveal", playerId: "a", cardIndex: 0 }, ctx);
    expect(s).toEqual(snapshot);
  });
});

// 공통: 전원 공개까지 끝낸 bet1 상태를 만든다.
function toBet1(chips: number[], dealer = 0) {
  const ctx = rigged([{ limit: 9, hands: chips.map(() => [1, 1, 1] as Card[]), deck: [2, 2, 2, 2] }]);
  let s = createGame(chips.map((_, i) => `p${i}`), LIMIT_CONFIG, ctx, { chips, dealer });
  s = act(s, ctx, ...chips.map((_, i) => ({ type: "reveal", playerId: `p${i}`, cardIndex: 0 }) as Action));
  return { s, ctx };
}

describe("limit engine: betting", () => {
  it("call matches the highest bet and check passes with nothing to add", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx, { type: "raise", playerId: "p0", total: 5 }, { type: "call", playerId: "p1" });
    expect(s.players[1].contributed).toBe(5);
    expect(s.turn).toBe(2);
  });

  it("rejects raises below highest+1 or above the cap", () => {
    const { s, ctx } = toBet1([30, 10, 30]);
    expect(bettingCap(s)).toBe(10);
    expect(() => applyAction(s, { type: "raise", playerId: "p0", total: 1 }, ctx)).toThrow(expect.objectContaining({ code: "invalid_amount" }));
    expect(() => applyAction(s, { type: "raise", playerId: "p0", total: 11 }, ctx)).toThrow(expect.objectContaining({ code: "invalid_amount" }));
    expect(() => applyAction(s, { type: "raise", playerId: "p0", total: 2.5 }, ctx)).toThrow(expect.objectContaining({ code: "invalid_amount" }));
    expect(() => applyAction(s, { type: "call", playerId: "p1" }, ctx)).toThrow(expect.objectContaining({ code: "not_your_turn" }));
  });

  it("leaves folded players out of the cap", () => {
    let { s, ctx } = toBet1([45, 40, 48]);
    expect(bettingCap(s)).toBe(40);
    s = act(s, ctx, { type: "call", playerId: "p0" }, { type: "fold", playerId: "p1" });
    expect(bettingCap(s)).toBe(45);
  });

  it("ends betting once everyone matched after the last raise", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx,
      { type: "call", playerId: "p0" }, { type: "raise", playerId: "p1", total: 4 },
      { type: "call", playerId: "p2" }, { type: "call", playerId: "p0" });
    expect(s.phase).toBe("hitstay");
    expect(s.pot).toBe(12);
  });

  it("offers betting actions only to the player on turn", () => {
    let { s, ctx } = toBet1([30, 10, 30]);
    expect(legalActions(s, "p0")).toMatchObject({ call: true, callAmount: 0, raise: { min: 2, max: 10 }, fold: true });
    expect(legalActions(s, "p1")).toMatchObject({ call: false, raise: null, fold: false });
    s = applyAction(s, { type: "raise", playerId: "p0", total: 10 }, ctx);
    expect(s.pending).toEqual(["p1", "p2"]);
    expect(legalActions(s, "p1")).toMatchObject({ call: true, callAmount: 9, raise: null, fold: true });
  });

  it("skips betting when nobody can raise", () => {
    const { s } = toBet1([1, 1]);
    expect(s.phase).toBe("hitstay");
  });

  it("gives the pot to the last player standing without a showdown reveal", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx, { type: "raise", playerId: "p0", total: 3 }, { type: "fold", playerId: "p1" }, { type: "fold", playerId: "p2" });
    expect(s.phase).toBe("showdown");
    expect(s.showdown).toEqual({ reason: "all_folded", winners: ["p0"], payouts: { p0: 5 }, totals: null, busted: [] });
    expect(s.players.map(p => p.chips)).toEqual([32, 29, 29]);
  });
});

describe("limit engine: hit/stay, showdown, next round", () => {
  it("hits reveal the top card and stayed players are skipped", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx, { type: "call", playerId: "p0" }, { type: "call", playerId: "p1" }, { type: "call", playerId: "p2" });
    expect(s.phase).toBe("hitstay");
    expect(s.turn).toBe(0);
    expect(() => applyAction(s, { type: "advance" }, ctx)).toThrow(expect.objectContaining({ code: "wrong_phase" }));
    expect(() => applyAction(s, { type: "hit", playerId: "p1" }, ctx)).toThrow(expect.objectContaining({ code: "not_your_turn" }));
    const top = s.deck[0];
    s = applyAction(s, { type: "hit", playerId: "p0" }, ctx);
    expect(s.players[0].hits).toEqual([top]);
    expect(s.turn).toBe(1);
    s = act(s, ctx, { type: "stay", playerId: "p1" }, { type: "stay", playerId: "p2" });
    expect(s.turn).toBe(0);
    s = applyAction(s, { type: "hit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("hitstay");
    expect(s.turn).toBe(0);
    expect(legalActions(s, "p0")).toMatchObject({ hit: true, stay: true });
    expect(legalActions(s, "p1")).toMatchObject({ hit: false, stay: false });
  });

  it("lets a busted player keep hitting (broadcast round 8)", () => {
    const ctx = rigged([{ limit: 10, hands: [[2, 5, 4], [1, 1, 1]], deck: [7, 2, -1, -1, -1, 2, 1, -1] }]);
    let s = createGame(["jdm", "x"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "jdm", cardIndex: 0 }, { type: "reveal", playerId: "x", cardIndex: 0 },
      { type: "call", playerId: "jdm" }, { type: "call", playerId: "x" }, // 둘 다 체크 → hitstay, 차례 jdm
      { type: "hit", playerId: "jdm" }, { type: "stay", playerId: "x" });
    expect(handTotal(s.players[0])).toBe(18); // 이미 한계 10 초과
    for (let i = 0; i < 7; i++) s = applyAction(s, { type: "hit", playerId: "jdm" }, ctx);
    expect(s.players[0].hits).toEqual([7, 2, -1, -1, -1, 2, 1, -1]);
  });

  it("ends hit/stay when the deck runs out", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [3] }]);
    let s = createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "a", cardIndex: 0 }, { type: "reveal", playerId: "b", cardIndex: 0 },
      { type: "call", playerId: "a" }, { type: "call", playerId: "b" });
    expect(s.phase).toBe("hitstay");
    s = applyAction(s, { type: "hit", playerId: "a" }, ctx);
    expect(s.players[0].hits).toEqual([3]);
    expect(s.phase).toBe("bet2");
    expect(s.turn).toBe(0);
  });

  it("goes straight to bet2 when the deck is already empty", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [] }]);
    let s = createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "a", cardIndex: 0 }, { type: "reveal", playerId: "b", cardIndex: 0 },
      { type: "call", playerId: "a" }, { type: "call", playerId: "b" });
    expect(s.phase).toBe("bet2");
  });

  it("decides the showdown: bust loses, higher total wins, more cards breaks ties", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [2, 2, 2], [4, 3, 3]], deck: [3] }]);
    let s = createGame(["A", "B", "C"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx,
      { type: "reveal", playerId: "A", cardIndex: 0 }, { type: "reveal", playerId: "B", cardIndex: 0 }, { type: "reveal", playerId: "C", cardIndex: 0 },
      { type: "call", playerId: "A" }, { type: "call", playerId: "B" }, { type: "call", playerId: "C" },
      { type: "stay", playerId: "A" }, { type: "hit", playerId: "B" }, // 덱 소진 → bet2
      { type: "call", playerId: "A" }, { type: "call", playerId: "B" }, { type: "call", playerId: "C" });
    expect(s.phase).toBe("showdown");
    expect(s.showdown).toEqual({
      reason: "showdown", winners: ["B"], payouts: { B: 3 }, totals: { A: 9, B: 9, C: 10 }, busted: ["C"],
    });
    expect(s.pot).toBe(0);
    expect(s.players.map(p => p.chips)).toEqual([29, 32, 29]);
  });

  it("splits a tied pot and hands the remainder out from the dealer", () => {
    // 선 p1. 공동 승자 p0·p2 — 선부터 자리 순서로는 p2가 먼저라 남는 1칩은 p2에게
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [1, 1, 1], [3, 2, 1]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 1 });
    s = act(s, ctx,
      { type: "reveal", playerId: "p0", cardIndex: 0 }, { type: "reveal", playerId: "p1", cardIndex: 0 }, { type: "reveal", playerId: "p2", cardIndex: 0 },
      { type: "call", playerId: "p1" }, { type: "raise", playerId: "p2", total: 3 }, { type: "call", playerId: "p0" }, { type: "fold", playerId: "p1" });
    expect(s.pot).toBe(7);
    expect(s.phase).toBe("bet2"); // 덱이 비어 히트/스테이 없이
    s = act(s, ctx, { type: "call", playerId: "p2" }, { type: "call", playerId: "p0" });
    expect(s.showdown).toMatchObject({ reason: "showdown", winners: ["p0", "p2"], payouts: { p2: 4, p0: 3 }, busted: [] });
    expect(s.players.map(p => p.chips)).toEqual([30, 29, 31]);
  });

  it("treats an all-bust showdown as a tie among everyone still in", () => {
    const ctx = rigged([{ limit: 5, hands: [[3, 3, 3], [2, 2, 2]], deck: [] }]);
    let s = createGame(["a", "b"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "a", cardIndex: 0 }, { type: "reveal", playerId: "b", cardIndex: 0 },
      { type: "call", playerId: "a" }, { type: "call", playerId: "b" }, { type: "call", playerId: "a" }, { type: "call", playerId: "b" });
    expect(s.showdown).toEqual({ reason: "showdown", winners: ["a", "b"], payouts: { a: 1, b: 1 }, totals: { a: 9, b: 6 }, busted: ["a", "b"] });
    expect(s.players.map(p => p.chips)).toEqual([30, 30]);
  });

  it("eliminates players at 0 chips together and ranks them equally", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1]], deck: [] }]);
    let s = createGame(["a", "b", "c"], LIMIT_CONFIG, ctx, { chips: [30, 5, 5], dealer: 0 });
    s = act(s, ctx,
      { type: "reveal", playerId: "a", cardIndex: 0 }, { type: "reveal", playerId: "b", cardIndex: 0 }, { type: "reveal", playerId: "c", cardIndex: 0 },
      { type: "raise", playerId: "a", total: 5 }, { type: "call", playerId: "b" }, { type: "call", playerId: "c" });
    expect(s.phase).toBe("showdown"); // 2차 베팅은 상한에 닿아 건너뜀
    expect(s.players.map(p => p.chips)).toEqual([40, 0, 0]);
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players.map(p => [p.eliminated, p.eliminationOrder])).toEqual([[false, null], [true, 1], [true, 1]]);
    expect(s.ranking).toEqual([{ playerId: "a", rank: 1 }, { playerId: "b", rank: 2 }, { playerId: "c", rank: 2 }]);
    expect(() => applyAction(s, { type: "advance" }, ctx)).toThrow(expect.objectContaining({ code: "game_over" }));
    expect(() => applyAction(s, { type: "hit", playerId: "a" }, ctx)).toThrow(expect.objectContaining({ code: "game_over" }));
  });

  it("ranks later eliminations above earlier ones (1, 2, 2, 4)", () => {
    const ctx = rigged([
      { limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1], [1, 1, 1]], deck: [] },
      { limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1]], deck: [] },
    ]);
    let s = createGame(["a", "b", "c", "d"], LIMIT_CONFIG, ctx, { chips: [30, 20, 20, 1], dealer: 0 });
    // 1라운드: 기본 베팅 1칩으로 d가 0칩, 베팅은 상한에 닿아 건너뜀 → a 승리
    s = act(s, ctx, ...["a", "b", "c", "d"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action));
    expect(s.phase).toBe("showdown");
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.players[3].eliminationOrder).toBe(1);
    expect(s.dealer).toBe(1);
    // 2라운드: 선 b부터. 기본 베팅 뒤 b 올인(누적 19), c 콜, a 콜 → b·c 0칩
    s = act(s, ctx, ...["a", "b", "c"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "raise", playerId: "b", total: 19 }, { type: "call", playerId: "c" }, { type: "call", playerId: "a" });
    expect(s.phase).toBe("showdown");
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.ranking).toEqual([
      { playerId: "a", rank: 1 }, { playerId: "b", rank: 2 }, { playerId: "c", rank: 2 }, { playerId: "d", rank: 4 },
    ]);
  });

  it("moves the dealer to the next surviving seat", () => {
    // 선 a와 그다음 자리 b가 같이 탈락 → 다음 선은 c
    const ctx = rigged([
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1], [3, 3, 3], [1, 1, 1]], deck: [] },
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [] },
    ]);
    let s = createGame(["a", "b", "c", "d"], LIMIT_CONFIG, ctx, { chips: [5, 5, 30, 30], dealer: 0 });
    s = act(s, ctx, ...["a", "b", "c", "d"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "raise", playerId: "a", total: 5 }, { type: "call", playerId: "b" }, { type: "call", playerId: "c" }, { type: "call", playerId: "d" });
    expect(s.phase).toBe("showdown");
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.round).toBe(2);
    expect(s.phase).toBe("reveal");
    expect(s.dealer).toBe(2);
    expect(s.pending).toEqual(["c", "d"]);
  });

  it("reproduces broadcast round 1", () => {
    const ids = ["jwy", "hkr", "jp", "jj", "jdm"];
    const ctx = rigged([
      { limit: 8, hands: [[-1, 3, 1], [7, 1, 2], [1, 4, -1], [-1, 4, 2], [-1, 5, 4]], deck: [6, 2, 3, 5, 1, 1, 1] },
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]], deck: [] },
    ]);
    let s = createGame(ids, LIMIT_CONFIG, ctx, { chips: [45, 40, 44, 44, 48], dealer: 0 });
    s = act(s, ctx, ...ids.map(id => ({ type: "reveal", playerId: id, cardIndex: 2 }) as Action));
    expect(s.players.map(p => p.hand[p.revealIndex!])).toEqual([1, 2, -1, 2, 4]);
    s = act(s, ctx,
      { type: "raise", playerId: "jwy", total: 4 }, { type: "fold", playerId: "hkr" }, { type: "fold", playerId: "jp" },
      { type: "call", playerId: "jj" }, { type: "raise", playerId: "jdm", total: 10 });
    expect(() => applyAction(s, { type: "raise", playerId: "jwy", total: 45 }, ctx)).toThrow(expect.objectContaining({ code: "invalid_amount" })); // 재재(44)가 아직 있어 상한 44
    // 방송 기록은 재재 포기 뒤 "장동민 콜 → 정원영 올인" 순서지만, 금액 표기가 애매하고 그 콜로 베팅이 끝나 버리므로
    // 장동민 레이즈 30으로 바꿔 최종 결과(둘 다 45, 팟 96)만 맞춘다.
    s = act(s, ctx,
      { type: "raise", playerId: "jwy", total: 20 }, { type: "fold", playerId: "jj" }, { type: "raise", playerId: "jdm", total: 30 },
      { type: "raise", playerId: "jwy", total: 45 }, { type: "call", playerId: "jdm" });
    expect(s.pot).toBe(96);
    expect(s.phase).toBe("hitstay");
    s = act(s, ctx,
      { type: "hit", playerId: "jwy" }, { type: "stay", playerId: "jdm" },
      { type: "hit", playerId: "jwy" }, { type: "hit", playerId: "jwy" }, { type: "hit", playerId: "jwy" }, { type: "stay", playerId: "jwy" });
    expect(s.phase).toBe("showdown"); // 2차 베팅은 둘 다 0칩이라 건너뜀
    expect(s.showdown).toMatchObject({ reason: "showdown", winners: ["jdm"], busted: ["jwy"], totals: { jwy: 19, jdm: 8 } });
    // 정산 직후 = 방송 기록
    expect(s.players.map(p => p.chips)).toEqual([0, 39, 43, 40, 99]);
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.players.map(p => p.chips)).toEqual([0, 38, 42, 39, 98]); // 2라운드 기본 베팅 1칩씩
    expect(s.players[0].eliminated).toBe(true);
    expect(s.round).toBe(2);
    expect(s.dealer).toBe(1);
  });
});

/** 남은 칩 + 팟. 기권으로 없어진 칩만큼만 줄어야 한다. */
function chipTotal(s: GameState): number {
  return s.players.reduce((sum, p) => sum + p.chips, 0) + s.pot;
}

describe("limit engine: forfeit and timeout", () => {
  it("forfeit folds the round, keeps chips in the pot and burns the rest", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = applyAction(s, { type: "raise", playerId: "p0", total: 5 }, ctx);
    expect(s.turn).toBe(1);
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx); // 차례가 아니어도 된다
    expect(s.players[0]).toMatchObject({ folded: true, chips: 0, forfeited: true, eliminated: true, eliminationOrder: 1, contributed: 5 });
    expect(s.pot).toBe(7);
    expect(s.turn).toBe(1);
    expect(chipTotal(s)).toBe(90 - 25); // p0의 남은 25칩만 없어진다
    expect(s.log.at(-1)).toMatchObject({ playerId: "p0", kind: "forfeit" });
    expect(() => applyAction(s, { type: "forfeit", playerId: "p0" }, ctx)).toThrow(expect.objectContaining({ code: "already_acted" }));
  });

  it("forfeit ranks the player below everyone eliminated later", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { chips: [30, 5, 30], dealer: 0 });
    s = act(s, ctx, ...["p0", "p1", "p2"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "forfeit", playerId: "p2" }, { type: "raise", playerId: "p0", total: 5 }, { type: "call", playerId: "p1" });
    expect(s.phase).toBe("showdown"); // 덱이 비고 2차 베팅은 상한에 닿아 건너뜀
    expect(s.players.map(p => p.chips)).toEqual([36, 0, 0]);
    expect(chipTotal(s)).toBe(65 - 29);
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players.map(p => p.eliminationOrder)).toEqual([null, 2, 1]);
    expect(s.ranking).toEqual([{ playerId: "p0", rank: 1 }, { playerId: "p1", rank: 2 }, { playerId: "p2", rank: 3 }]);
  });

  it("forfeit that leaves one survivor ends the game and pays them the pot", () => {
    let { s, ctx } = toBet1([30, 30]);
    expect(s.phase).toBe("bet1");
    expect(s.pot).toBe(2);
    s = applyAction(s, { type: "forfeit", playerId: "p1" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players[0].chips).toBe(31);
    expect(s.pot).toBe(0);
    expect(chipTotal(s)).toBe(60 - 29);
    expect(s.showdown).toEqual({ reason: "all_folded", winners: ["p0"], payouts: { p0: 2 }, totals: null, busted: [] });
    expect(s.ranking).toEqual([{ playerId: "p0", rank: 1 }, { playerId: "p1", rank: 2 }]);
    expect(() => applyAction(s, { type: "forfeit", playerId: "p0" }, ctx)).toThrow(expect.objectContaining({ code: "game_over" }));
  });

  it("forfeit by the player on turn passes the turn", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    expect(s.turn).toBe(0);
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.turn).toBe(1);
    expect(s.pending).toEqual(["p1", "p2"]);
  });

  it("forfeit on turn during hit/stay passes the turn", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx, { type: "call", playerId: "p0" }, { type: "call", playerId: "p1" }, { type: "call", playerId: "p2" });
    expect(s.phase).toBe("hitstay");
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("hitstay");
    expect(s.turn).toBe(1);
  });

  it("forfeit that leaves one player in the hand settles it as all_folded", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx, { type: "call", playerId: "p0" }, { type: "fold", playerId: "p1" });
    expect(s.turn).toBe(2);
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("showdown");
    expect(s.showdown).toEqual({ reason: "all_folded", winners: ["p2"], payouts: { p2: 3 }, totals: null, busted: [] });
    expect(s.players.map(p => p.chips)).toEqual([0, 29, 32]);
    expect(chipTotal(s)).toBe(90 - 29);
  });

  it("forfeit by the last player still choosing reveals the rest and starts bet1", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6], [1, 1, 1], [2, 2, 2]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2", "p3"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx,
      { type: "reveal", playerId: "p0", cardIndex: 1 }, { type: "forfeit", playerId: "p0" },
      { type: "reveal", playerId: "p1", cardIndex: 0 }, { type: "reveal", playerId: "p2", cardIndex: 0 });
    expect(s.phase).toBe("reveal");
    s = applyAction(s, { type: "forfeit", playerId: "p3" }, ctx);
    expect(s.phase).toBe("bet1");
    expect(s.players.map(p => p.revealIndex)).toEqual([null, 0, 0, null]); // 공개 전에 기권한 사람의 선택은 남기지 않는다
    expect(s.log.filter(e => e.kind === "reveal").map(e => [e.playerId, e.card])).toEqual([["p1", 4], ["p2", 1]]);
    expect(s.pending).toEqual(["p1", "p2"]);
    expect(s.turn).toBe(1);
    expect(s.players.map(p => p.eliminationOrder)).toEqual([1, null, null, 2]);
  });

  it("forfeit on the showdown screen only eliminates, and the next round goes on", () => {
    const ctx = rigged([
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1], [1, 1, 1]], deck: [] },
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [] },
    ]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, ...["p0", "p1", "p2"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "raise", playerId: "p0", total: 3 }, { type: "fold", playerId: "p1" }, { type: "fold", playerId: "p2" });
    expect(s.phase).toBe("showdown");
    const shown = s.showdown;
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("showdown");
    expect(s.showdown).toEqual(shown);
    expect(s.players.map(p => p.chips)).toEqual([0, 29, 29]);
    expect(chipTotal(s)).toBe(90 - 32);
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.round).toBe(2);
    expect(s.dealer).toBe(1);
    expect(s.pending).toEqual(["p1", "p2"]);
  });

  it("forfeit on the showdown screen that leaves one survivor finishes, and the cap stays finite", () => {
    let { s, ctx } = toBet1([30, 30]);
    s = act(s, ctx, { type: "raise", playerId: "p0", total: 3 }, { type: "fold", playerId: "p1" });
    expect(s.phase).toBe("showdown");
    expect(s.players.map(p => p.chips)).toEqual([31, 29]);
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players.map(p => p.chips)).toEqual([0, 29]); // 팟은 이미 지급됐으므로 더 받을 것이 없다
    expect(s.ranking).toEqual([{ playerId: "p1", rank: 1 }, { playerId: "p0", rank: 2 }]);
    // 포기하지 않은 생존자가 없으면 상한은 Infinity가 아닌 최고액
    expect(bettingCap(s)).toBe(3);
  });

  it("forfeit by the showdown winner of a 2-player game does not crown the broke player", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [1, 1, 1]], deck: [] }]);
    let s = createGame(["p0", "p1"], LIMIT_CONFIG, ctx, { chips: [30, 5], dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "p0", cardIndex: 0 }, { type: "reveal", playerId: "p1", cardIndex: 0 },
      { type: "raise", playerId: "p0", total: 5 }, { type: "call", playerId: "p1" });
    expect(s.phase).toBe("showdown");
    expect(s.players.map(p => p.chips)).toEqual([35, 0]);
    s = applyAction(s, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players.filter(p => !p.eliminated).map(p => p.id)).toEqual(["p0"]);
    expect(s.players[0]).toMatchObject({ chips: 35, forfeited: false, eliminated: false });
    expect(s.players[1]).toMatchObject({ eliminated: true, eliminationOrder: 1 });
    expect(s.ranking).toEqual([{ playerId: "p0", rank: 1 }, { playerId: "p1", rank: 2 }]);
  });

  it("forfeit by the showdown winner of a 3-player game leaves exactly one rank-1", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1]], deck: [] }]);
    let s = createGame(["a", "b", "c"], LIMIT_CONFIG, ctx, { chips: [30, 5, 5], dealer: 0 });
    s = act(s, ctx, ...["a", "b", "c"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "raise", playerId: "a", total: 5 }, { type: "call", playerId: "b" }, { type: "call", playerId: "c" });
    expect(s.players.map(p => p.chips)).toEqual([40, 0, 0]);
    s = applyAction(s, { type: "forfeit", playerId: "a" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players.filter(p => !p.eliminated).map(p => p.id)).toEqual(["a"]);
    expect(s.ranking).toEqual([{ playerId: "a", rank: 1 }, { playerId: "b", rank: 2 }, { playerId: "c", rank: 2 }]);
    expect(s.ranking!.filter(r => r.rank === 1)).toHaveLength(1);
    expect(s.players[0].chips).toBe(40);
    expect(() => applyAction(s, { type: "advance" }, ctx)).toThrow(expect.objectContaining({ code: "game_over" }));
  });

  it("forfeit on the showdown screen ranks the forfeiter above players the settlement broke", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { chips: [30, 5, 30], dealer: 0 });
    s = act(s, ctx, ...["p0", "p1", "p2"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "raise", playerId: "p0", total: 5 }, { type: "call", playerId: "p1" }, { type: "call", playerId: "p2" });
    expect(s.phase).toBe("showdown");
    expect(s.players.map(p => p.chips)).toEqual([40, 0, 25]);
    s = applyAction(s, { type: "forfeit", playerId: "p2" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players.map(p => [p.eliminated, p.eliminationOrder, p.forfeited])).toEqual([[false, null, false], [true, 1, false], [true, 2, true]]);
    expect(s.log.slice(-2).map(e => [e.playerId, e.kind])).toEqual([["p1", "eliminated"], ["p2", "forfeit"]]);
    expect(s.ranking).toEqual([{ playerId: "p0", rank: 1 }, { playerId: "p2", rank: 2 }, { playerId: "p1", rank: 3 }]);
    expect(chipTotal(s)).toBe(65 - 25);
  });

  it("forfeit by a player the settlement broke ranks them with the others it broke", () => {
    const ctx = rigged([{ limit: 9, hands: [[3, 3, 3], [1, 1, 1], [1, 1, 1]], deck: [] }]);
    let s = createGame(["a", "b", "c"], LIMIT_CONFIG, ctx, { chips: [30, 5, 5], dealer: 0 });
    s = act(s, ctx, ...["a", "b", "c"].map(id => ({ type: "reveal", playerId: id, cardIndex: 0 }) as Action),
      { type: "raise", playerId: "a", total: 5 }, { type: "call", playerId: "b" }, { type: "call", playerId: "c" },
      { type: "forfeit", playerId: "b" });
    expect(s.phase).toBe("finished");
    expect(s.players.map(p => [p.eliminationOrder, p.forfeited])).toEqual([[null, false], [1, true], [1, false]]);
    expect(s.ranking).toEqual([{ playerId: "a", rank: 1 }, { playerId: "b", rank: 2 }, { playerId: "c", rank: 2 }]);
  });

  it("bumps version by exactly 1 per applied action and leaves it alone on errors", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 1, 1], [1, 1, 1], [1, 1, 1]], deck: [2, 2] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 0 });
    expect(s.version).toBe(0);
    const actions: Action[] = [
      { type: "reveal", playerId: "p0", cardIndex: 0 }, { type: "timeout" }, // reveal → bet1
      { type: "call", playerId: "p0" }, { type: "forfeit", playerId: "p2" }, { type: "call", playerId: "p1" }, // → hitstay
      { type: "hit", playerId: "p0" }, { type: "stay", playerId: "p1" }, { type: "hit", playerId: "p0" }, // 덱 소진 → bet2
      { type: "call", playerId: "p0" }, { type: "raise", playerId: "p1", total: 3 }, { type: "fold", playerId: "p0" }, // → showdown
    ];
    actions.forEach((action, i) => {
      s = applyAction(s, action, ctx);
      expect(s.version).toBe(i + 1);
    });
    expect(s.phase).toBe("showdown");
    expect(() => applyAction(s, { type: "timeout" }, ctx)).toThrow(expect.objectContaining({ code: "wrong_phase" }));
    expect(s.version).toBe(actions.length);
  });

  it("timeout reveals the first card for everyone still choosing", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6], [1, 1, 1]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "p0", cardIndex: 2 }, { type: "reveal", playerId: "p2", cardIndex: 1 });
    expect(s.pending).toEqual(["p1"]);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.players[1].revealIndex).toBe(0);
    expect(s.players.map(p => p.revealIndex)).toEqual([2, 0, 1]);
    expect(s.phase).toBe("bet1");
    expect(s.log.map(e => [e.playerId, e.kind])).toEqual([["p1", "timeout"], ["p0", "reveal"], ["p1", "reveal"], ["p2", "reveal"]]);
  });

  it("timeout checks when nothing is owed and folds otherwise", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.log.slice(-2).map(e => [e.playerId, e.kind])).toEqual([["p0", "timeout"], ["p0", "check"]]);
    expect(s.players[0].folded).toBe(false);
    expect(s.turn).toBe(1);
    s = act(s, ctx, { type: "raise", playerId: "p1", total: 4 }, { type: "timeout" });
    expect(s.log.slice(-2).map(e => [e.playerId, e.kind])).toEqual([["p2", "timeout"], ["p2", "fold"]]);
    expect(s.players[2].folded).toBe(true);
    expect(s.turn).toBe(0);
  });

  it("timeout stays during hit/stay", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = act(s, ctx, { type: "call", playerId: "p0" }, { type: "call", playerId: "p1" }, { type: "call", playerId: "p2" });
    expect(s.turn).toBe(0);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.players[0].stayed).toBe(true);
    expect(s.turn).toBe(1);
    expect(s.log.slice(-2).map(e => [e.playerId, e.kind])).toEqual([["p0", "timeout"], ["p0", "stay"]]);
  });

  it("rejects a timeout on the showdown screen", () => {
    let { s, ctx } = toBet1([30, 30]);
    s = act(s, ctx, { type: "raise", playerId: "p0", total: 3 }, { type: "fold", playerId: "p1" });
    expect(() => applyAction(s, { type: "timeout" }, ctx)).toThrow(expect.objectContaining({ code: "wrong_phase" }));
  });
});

/** 연속 시간 초과 횟수를 정해 둔 복사본 (테스트에서 긴 준비 과정을 줄이려고 쓴다). */
function withStreaks(s: GameState, streaks: number[]): GameState {
  const next = structuredClone(s);
  next.players.forEach((p, i) => {
    p.timeoutStreak = streaks[i];
  });
  return next;
}

describe("limit engine: consecutive timeouts", () => {
  it("counts timeouts played on a player's behalf and resets on their own action", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    expect(s.players.map(p => p.timeoutStreak)).toEqual([0, 0, 0]);
    s = applyAction(s, { type: "timeout" }, ctx); // p0 체크
    expect(s.players.map(p => p.timeoutStreak)).toEqual([1, 0, 0]);
    s = applyAction(s, { type: "timeout" }, ctx); // p1 체크
    s = applyAction(s, { type: "call", playerId: "p2" }, ctx); // → hitstay, 차례 p0
    expect(s.phase).toBe("hitstay");
    expect(s.players.map(p => p.timeoutStreak)).toEqual([1, 1, 0]);
    s = applyAction(s, { type: "hit", playerId: "p0" }, ctx);
    expect(s.players.map(p => p.timeoutStreak)).toEqual([0, 1, 0]);
  });

  it("counts every player still choosing at a reveal timeout", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6], [1, 1, 1]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "reveal", playerId: "p0", cardIndex: 2 }, { type: "timeout" });
    expect(s.players.map(p => p.timeoutStreak)).toEqual([0, 1, 1]);
  });

  it("keeps the streak across rounds and ignores the showdown advance", () => {
    const ctx = rigged([
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [] },
      { limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [] },
    ]);
    let s = createGame(["p0", "p1"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = act(s, ctx, { type: "timeout" }, { type: "raise", playerId: "p0", total: 3 }, { type: "timeout" }); // p1 포기
    expect(s.phase).toBe("showdown");
    expect(s.players.map(p => p.timeoutStreak)).toEqual([0, 2]);
    s = applyAction(s, { type: "advance" }, ctx);
    expect(s.round).toBe(2);
    expect(s.players.map(p => p.timeoutStreak)).toEqual([0, 2]);
    s = applyAction(s, { type: "reveal", playerId: "p1", cardIndex: 0 }, ctx);
    expect(s.players.map(p => p.timeoutStreak)).toEqual([0, 0]);
  });

  it("forfeits instead of folding on the third timeout in a row and passes the turn", () => {
    let { s, ctx } = toBet1([30, 30, 30], 2); // 베팅 순서 p2, p0, p1
    s = withStreaks(s, [2, 0, 0]);
    s = applyAction(s, { type: "raise", playerId: "p2", total: 3 }, ctx);
    expect(s.turn).toBe(0);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.players[0]).toMatchObject({ folded: true, chips: 0, forfeited: true, eliminated: true, eliminationOrder: 1, timeoutStreak: 3 });
    expect(s.log.slice(-2)).toEqual([
      { round: 1, playerId: "p0", kind: "timeout" },
      { round: 1, playerId: "p0", kind: "forfeit", auto: true },
    ]);
    expect(s.log.some(e => e.kind === "fold")).toBe(false);
    expect(s.phase).toBe("bet1");
    expect(s.turn).toBe(1);
    expect(s.pending).toEqual(["p1"]);
    expect(s.pot).toBe(5);
    expect(chipTotal(s)).toBe(90 - 29); // p0의 남은 29칩만 없어진다
  });

  it("forfeits a player stuck at the limit during reveal and reveals the first card for the rest", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6], [1, 1, 1]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = applyAction(s, { type: "reveal", playerId: "p0", cardIndex: 1 }, ctx);
    s = withStreaks(s, [0, 2, 0]);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.phase).toBe("bet1");
    expect(s.players.map(p => [p.forfeited, p.timeoutStreak])).toEqual([[false, 0], [true, 3], [false, 1]]);
    expect(s.players.map(p => p.revealIndex)).toEqual([1, null, 0]);
    expect(s.log.map(e => [e.playerId, e.kind, e.auto ?? false])).toEqual([
      ["p1", "timeout", false],
      ["p1", "forfeit", true],
      ["p2", "timeout", false],
      ["p0", "reveal", false],
      ["p2", "reveal", false],
    ]);
    expect(s.pending).toEqual(["p0", "p2"]);
    expect(s.turn).toBe(0);
  });

  it("finishes the game when an auto-forfeit leaves one survivor", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 1, 1], [1, 1, 1]], deck: [2, 2] }]);
    let s = createGame(["p0", "p1"], LIMIT_CONFIG, ctx, { dealer: 0 });
    // reveal(둘 다 1) → bet1 p0 체크(2) → p1 체크(2) → hitstay p0 세 번째
    s = act(s, ctx, { type: "timeout" }, { type: "timeout" }, { type: "timeout" });
    expect(s.phase).toBe("hitstay");
    expect(s.players.map(p => p.timeoutStreak)).toEqual([2, 2]);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.phase).toBe("finished");
    expect(s.players[0]).toMatchObject({ forfeited: true, eliminated: true, chips: 0 });
    expect(s.players[1].chips).toBe(31);
    expect(s.showdown).toEqual({ reason: "all_folded", winners: ["p1"], payouts: { p1: 2 }, totals: null, busted: [] });
    expect(s.ranking).toEqual([{ playerId: "p1", rank: 1 }, { playerId: "p0", rank: 2 }]);
    expect(s.log.slice(-3).map(e => [e.playerId, e.kind, e.auto ?? false])).toEqual([
      ["p0", "timeout", false],
      ["p0", "forfeit", true],
      ["p1", "win", false],
    ]);
    expect(chipTotal(s)).toBe(60 - 29);
  });

  it("does not mark a player's own forfeit as automatic", () => {
    let { s, ctx } = toBet1([30, 30, 30]);
    s = applyAction(s, { type: "forfeit", playerId: "p1" }, ctx);
    expect(s.log.at(-1)).toEqual({ round: 1, playerId: "p1", kind: "forfeit" });
  });
});

describe("limit engine: batch auto-forfeit at reveal", () => {
  it("gives everyone auto-forfeited by one reveal timeout the same elimination order and rank", () => {
    const ctx = rigged([{ limit: 9, hands: [[1, 2, 3], [4, 5, 6], [1, 1, 1], [2, 2, 2]], deck: [] }]);
    let s = createGame(["p0", "p1", "p2", "p3"], LIMIT_CONFIG, ctx, { dealer: 0 });
    s = applyAction(s, { type: "reveal", playerId: "p0", cardIndex: 0 }, ctx);
    s = withStreaks(s, [0, 2, 2, 2]);
    s = applyAction(s, { type: "timeout" }, ctx);
    expect(s.players.map(p => p.forfeited)).toEqual([false, true, true, true]);
    expect(s.players.map(p => p.eliminationOrder)).toEqual([null, 1, 1, 1]);
    expect(s.phase).toBe("finished");
    // 공개를 마치지 못하고 끝났으므로 p0이 고른 카드도 남기지 않는다
    expect(s.players.map(p => p.revealIndex)).toEqual([null, null, null, null]);
    expect(s.ranking).toEqual([
      { playerId: "p0", rank: 1 },
      { playerId: "p1", rank: 2 },
      { playerId: "p2", rank: 2 },
      { playerId: "p3", rank: 2 },
    ]);
    expect(chipTotal(s)).toBe(120 - 3 * 29);
  });
});
