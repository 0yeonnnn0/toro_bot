import DEFAULT_PRESETS from "./default-presets";

export interface Preset {
  name: string;
  description: string;
  prompt: string;
}

// TORO는 고정 페르소나 하나만 쓴다 (프리셋 선택·편집·사용자별 문구 없음).
const FIXED_PRESET_ID = "neko";
const FIXED_PRESET = DEFAULT_PRESETS[FIXED_PRESET_ID];

/** 고정 페르소나 프롬프트. 사용자와 상관없이 같은 문구를 돌려준다. */
export function buildPromptWithCustom(_userId: string): string {
  return FIXED_PRESET.prompt;
}

console.log(`프리셋: ${FIXED_PRESET_ID} (${FIXED_PRESET.name})`);
