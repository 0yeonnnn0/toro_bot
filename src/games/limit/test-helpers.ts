// 테스트 전용 도우미. 엔진에 정해진 카드·한계를 넣고, 행동을 차례로 적용한다.
import { applyAction, type Action, type EngineContext, type GameState, type RoundSetup, type Rng } from "./engine";

/** 값을 돌아가며 돌려주는 rng. */
export function seqRng(values: number[]): Rng {
  let i = 0;
  return () => {
    const value = values[i % values.length];
    i += 1;
    return value;
  };
}

/** deal(round)이 setups[round - 1]을 돌려주는 컨텍스트. */
export function rigged(setups: RoundSetup[], rng: Rng = () => 0): EngineContext {
  return {
    rng,
    deal: (round) => {
      const setup = setups[round - 1];
      if (!setup) throw new Error(`라운드 ${round}의 준비 데이터가 없다`);
      // 같은 준비 데이터를 여러 상태가 공유하지 않도록 복사한다
      return structuredClone(setup);
    },
  };
}

/** 행동을 차례로 적용한다. */
export function act(state: GameState, ctx: EngineContext, ...actions: Action[]): GameState {
  return actions.reduce((s, action) => applyAction(s, action, ctx), state);
}
