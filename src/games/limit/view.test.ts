import { describe, expect, it } from "vitest";
import { LIMIT_CONFIG, type Card } from "./config";
import { applyAction, bettingCap, createGame, legalActions, type GameState, type RoundSetup } from "./engine";
import { act, rigged } from "./test-helpers";
import { toView } from "./view";

// 손패는 서로 다른 표식 값으로 둔다. 직렬화한 문자열에서 배열째로 찾아 새는지 확인한다.
const P0_HAND: Card[] = [7, 6, 5];
const P1_HAND: Card[] = [1, 2, 3];
const P2_HAND: Card[] = [4, -1, 4];
const DECK_MARK: Card[] = [2, 2, 2, 2, 2];
const ROUND1: RoundSetup = { limit: 20, hands: [P0_HAND, P1_HAND, P2_HAND], deck: DECK_MARK };
const ROUND2: RoundSetup = { limit: 9, hands: [[3, 3, 1], [5, 1, 1], [6, 1, -1]], deck: [4, 4, 4] };

const ctx = rigged([ROUND1, ROUND2]);

/** 3인 판, 선은 p0, reveal 단계. */
function newGame(): GameState {
  return createGame(["p0", "p1", "p2"], LIMIT_CONFIG, ctx, { dealer: 0 });
}

/** 3인 판, 모두 0번 카드를 공개해 bet1 단계. */
function atBet1(): GameState {
  return act(
    newGame(),
    ctx,
    { type: "reveal", playerId: "p0", cardIndex: 0 },
    { type: "reveal", playerId: "p1", cardIndex: 0 },
    { type: "reveal", playerId: "p2", cardIndex: 0 },
  );
}

/** p1만 포기하고 p0·p2가 승부까지 간다 (reason "showdown"). */
function atShowdownWithFold(): GameState {
  return act(
    atBet1(),
    ctx,
    { type: "raise", playerId: "p0", total: 2 },
    { type: "fold", playerId: "p1" },
    { type: "call", playerId: "p2" },
    { type: "stay", playerId: "p0" },
    { type: "stay", playerId: "p2" },
    { type: "call", playerId: "p0" },
    { type: "call", playerId: "p2" },
  );
}

/** p1·p2가 모두 포기해 p0 혼자 남는다 (reason "all_folded"). */
function atAllFolded(): GameState {
  return act(
    atBet1(),
    ctx,
    { type: "raise", playerId: "p0", total: 2 },
    { type: "fold", playerId: "p1" },
    { type: "fold", playerId: "p2" },
  );
}

/** 직렬화한 뷰에 숨겨야 할 값이 없는지 확인한다. */
function expectNoLeak(json: string, hiddenHands: Card[][]): void {
  expect(json).not.toContain('"deck":');
  expect(json).not.toContain(JSON.stringify(DECK_MARK).slice(0, -1));
  expect(json).not.toContain("revealIndex");
  for (const hand of hiddenHands) expect(json).not.toContain(JSON.stringify(hand));
}

describe("limit view: per-viewer redaction", () => {
  it("shows only my own hidden cards", () => {
    const s = atBet1();
    const view = toView(s, "p0");
    expect(view.seats.map(seat => seat.hand)).toEqual([P0_HAND, null, null]);
    expect(view.me).toEqual({ id: "p0", hand: P0_HAND, total: 18, legal: legalActions(s, "p0"), chosenIndex: 0 });
    expect(view.seats.map(seat => seat.revealed)).toEqual([7, 1, 4]);
    expect(view.seats.map(seat => seat.cardCount)).toEqual([3, 3, 3]);
  });

  it("copies the public table fields from the state", () => {
    const s = atBet1();
    const view = toView(s, "p1");
    expect(view).toMatchObject({
      phase: "bet1",
      round: 1,
      ante: 1,
      limit: 20,
      pot: 3,
      deckCount: DECK_MARK.length,
      highest: 1,
      cap: bettingCap(s),
      dealerId: "p0",
      turnId: "p0",
      version: s.version,
      showdown: null,
      ranking: null,
    });
    expect(view.log).toEqual(s.log);
  });

  it("never leaks the deck or other hands in the serialized view", () => {
    // reveal 단계: p0만 골랐다
    const reveal = applyAction(newGame(), { type: "reveal", playerId: "p0", cardIndex: 2 }, ctx);
    expectNoLeak(JSON.stringify(toView(reveal, "p1")), [P0_HAND, P2_HAND]);
    expectNoLeak(JSON.stringify(toView(reveal, null)), [P0_HAND, P1_HAND, P2_HAND]);
    // bet1 단계
    const bet1 = atBet1();
    const json = JSON.stringify(toView(bet1, "p1"));
    expectNoLeak(json, [P0_HAND, P2_HAND]);
    expect(json).toContain(JSON.stringify(P1_HAND));
    expectNoLeak(JSON.stringify(toView(bet1, null)), [P0_HAND, P1_HAND, P2_HAND]);
  });

  it("hides reveal choices until everyone has chosen", () => {
    const s = applyAction(newGame(), { type: "reveal", playerId: "p0", cardIndex: 0 }, ctx);
    const view = toView(s, "p1");
    expect(view.seats[0].chosen).toBe(true);
    expect(view.seats[0].revealed).toBeNull();
    expect(view.seats[1].chosen).toBe(false);
    expect(view.seats[2].chosen).toBe(false);
    // 고른 본인에게도 reveal 단계에서는 revealed가 비어 있다 (자기 카드는 hand로 본다)
    expect(toView(s, "p0").seats[0].revealed).toBeNull();
    expect(view.log).toEqual([]);
  });

  it("gives spectators no hidden cards", () => {
    for (const s of [newGame(), atBet1()]) {
      const view = toView(s, null);
      expect(view.me).toBeNull();
      expect(view.seats.every(seat => seat.hand === null)).toBe(true);
    }
    // 판에 없는 사람도 관전자로 본다
    const outsider = toView(atBet1(), "stranger");
    expect(outsider.me).toBeNull();
    expect(outsider.seats.every(seat => seat.hand === null)).toBe(true);
  });

  it("opens hands of players still in at a showdown, not folded ones", () => {
    const s = atShowdownWithFold();
    expect(s.showdown?.reason).toBe("showdown");
    const view = toView(s, null);
    expect(view.seats.map(seat => seat.hand)).toEqual([P0_HAND, null, P2_HAND]);
    expectNoLeak(JSON.stringify(view), [P1_HAND]);
    expect(view.showdown).toEqual(s.showdown);
  });

  it("keeps hands closed when everyone else folded", () => {
    const s = atAllFolded();
    expect(s.showdown?.reason).toBe("all_folded");
    expect(toView(s, null).seats.map(seat => seat.hand)).toEqual([null, null, null]);
    expect(toView(s, "p1").seats.map(seat => seat.hand)).toEqual([null, P1_HAND, null]);
    expectNoLeak(JSON.stringify(toView(s, "p1")), [P0_HAND, P2_HAND]);
  });

  it("hides hands again after advancing to the next round", () => {
    const s = applyAction(atShowdownWithFold(), { type: "advance" }, ctx);
    expect(s.phase).toBe("reveal");
    const view = toView(s, null);
    expect(view.seats.every(seat => seat.hand === null)).toBe(true);
    expect(view.showdown).toBeNull();
  });

  it("keeps a forfeited player's hand closed and shows an eliminated viewer nothing", () => {
    const s = applyAction(atBet1(), { type: "forfeit", playerId: "p1" }, ctx);
    const view = toView(s, "p1");
    expect(view.me).toEqual({
      id: "p1",
      hand: [],
      total: 0,
      legal: { reveal: false, call: false, callAmount: 0, raise: null, fold: false, hit: false, stay: false },
      chosenIndex: null,
    });
    expect(view.seats[1]).toMatchObject({ eliminated: true, forfeited: true, hand: null, cardCount: 0 });
    expectNoLeak(JSON.stringify(view), [P0_HAND, P1_HAND, P2_HAND]);
  });

  it("applies the showdown rule to the kept result of a finished game", () => {
    // p1이 포기한 승부 뒤 p0이 기권해 p2 혼자 남는다 → 마지막 승부(reason "showdown")가 남는다
    const s = applyAction(
      applyAction(atShowdownWithFold(), { type: "forfeit", playerId: "p1" }, ctx),
      { type: "forfeit", playerId: "p0" },
      ctx,
    );
    expect(s.phase).toBe("finished");
    expect(s.showdown?.reason).toBe("showdown");
    const view = toView(s, null);
    // 승부에 있던 p0·p2는 (p0이 뒤에 기권했어도) 열고, 포기한 p1만 닫는다
    expect(view.seats.map(seat => seat.hand)).toEqual([P0_HAND, null, P2_HAND]);
    expect(view.ranking).toEqual(s.ranking);
    expectNoLeak(JSON.stringify(view), [P1_HAND]);
  });

  it("keeps a showdown winner's hand open after they forfeit on the showdown screen", () => {
    const atShowdown = atShowdownWithFold();
    expect(atShowdown.showdown?.winners).toEqual(["p0"]);
    // 승자 p0이 승부 화면에서 기권해도 p1·p2가 남아 승부 화면이 이어진다
    const s = applyAction(atShowdown, { type: "forfeit", playerId: "p0" }, ctx);
    expect(s.phase).toBe("showdown");
    expect(s.players[0].forfeited).toBe(true);
    const view = toView(s, null);
    expect(view.seats.map(seat => seat.hand)).toEqual([P0_HAND, null, P2_HAND]);
    expect(view.seats[0].cardCount).toBe(P0_HAND.length);
    expect(view.showdown?.winners).toEqual(["p0"]);
    expectNoLeak(JSON.stringify(view), [P1_HAND]);
    // p1도 기권해 판이 끝나도 남은 승부 결과대로 p0의 손패가 열려 있다
    const finished = applyAction(s, { type: "forfeit", playerId: "p1" }, ctx);
    expect(finished.phase).toBe("finished");
    const finishedView = toView(finished, null);
    expect(finishedView.seats.map(seat => seat.hand)).toEqual([P0_HAND, null, P2_HAND]);
    expectNoLeak(JSON.stringify(finishedView), [P1_HAND]);
  });

  it("tells only the chooser which card they picked during reveal", () => {
    const s = applyAction(newGame(), { type: "reveal", playerId: "p0", cardIndex: 2 }, ctx);
    expect(toView(s, "p0").me?.chosenIndex).toBe(2);
    const p1View = toView(s, "p1");
    expect(p1View.me?.chosenIndex).toBeNull();
    expect(p1View.seats.every(seat => seat.revealed === null)).toBe(true);
    const spectator = toView(s, null);
    expect(spectator.seats.every(seat => seat.revealed === null)).toBe(true);
    for (const view of [p1View, spectator]) {
      const json = JSON.stringify(view);
      expect(json).not.toContain('"chosenIndex":2');
      expect(json).not.toContain("revealIndex");
    }
    expect(JSON.stringify(spectator)).not.toContain("chosenIndex");
  });
});

describe("limit view: consecutive timeouts", () => {
  it("shows every seat's timeout streak to everyone", () => {
    const s = applyAction(atBet1(), { type: "timeout" }, ctx);
    expect(toView(s, "p1").seats.map(seat => seat.timeoutStreak)).toEqual([1, 0, 0]);
    expect(toView(s, null).seats.map(seat => seat.timeoutStreak)).toEqual([1, 0, 0]);
  });
});

describe("limit view: game ending during reveal", () => {
  /** 끝난 판의 어떤 뷰에도 공개 전 고른 카드가 남지 않는지 확인한다. */
  function expectNoRevealed(s: GameState): void {
    expect(s.phase).toBe("finished");
    for (const viewer of ["p0", "p1", "p2", null]) {
      const view = toView(s, viewer);
      expect(view.seats.every(seat => seat.revealed === null)).toBe(true);
      expect(view.log.some(entry => entry.kind === "reveal")).toBe(false);
    }
  }

  it("hides an unrevealed choice when forfeits end the game during reveal", () => {
    // p0이 7(0번)을 골랐지만 공개 전에 p1·p2가 기권해 판이 끝난다
    const s = act(
      newGame(),
      ctx,
      { type: "reveal", playerId: "p0", cardIndex: 0 },
      { type: "forfeit", playerId: "p1" },
      { type: "forfeit", playerId: "p2" },
    );
    expectNoRevealed(s);
  });

  it("hides a timeout-assigned card when a later auto-forfeit in the same batch ends the game", () => {
    // 같은 시간 초과에서 p0은 0번 카드를 대신 받고, 뒤이은 p1·p2의 자동 기권으로 판이 끝난다
    const s0 = newGame();
    const primed = structuredClone(s0);
    primed.players[1].timeoutStreak = LIMIT_CONFIG.autoForfeitTimeouts - 1;
    primed.players[2].timeoutStreak = LIMIT_CONFIG.autoForfeitTimeouts - 1;
    const s = applyAction(primed, { type: "timeout" }, ctx);
    expect(s.players.map(p => p.forfeited)).toEqual([false, true, true]);
    expectNoRevealed(s);
  });
});
