/**
 * Test Mode 런타임 토글 (FWL-035, FWL-056 — FronyBrowser v0에서 다시 가져왔다, ABR-028).
 *
 * 켜져 있으면 grant 플래그가 켜진 키의 fill이 grant 검증·소모까지 평소대로 하고 실제 입력(타이핑·키패드 클릭)만
 * 건너뛴다 — 실결제 없이 구매 E2E를 돌리는 스위치다. 에이전트도 안다 (ABR-030): vault_list의 testMode와 건너뛴 fill
 * 응답의 dryRun. FronyBrowser v0는 일부러 숨겼지만, 모르는 에이전트는 리허설을 실패로 읽고 없는 구매를 보고할 수 있다.
 *
 * held는 그와 반대로 드러난다 (FWL-056): 보류한 키의 fill은 key_held로 거부된다 — 빈 칸을 제출시키는 대신
 * 주행을 멈추라는 뜻이기 때문이다.
 *
 * 금고 화면에서 켜고 끈다. 데이터 폴더의 JSON 파일에 남아 재시작을 넘긴다 — 배포 재시작이 리허설을 몰래 실결제로
 * 바꾸면 안 된다. 비밀이 아니라 평문이다.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface TestMode {
  get(): boolean;
  /** 이 키는 Test Mode 주행에서 아예 채우지 않는다 — fill이 key_held로 거부된다 (FWL-056) */
  held(): ReadonlyArray<string>;
  set(on: boolean): void;
  setHeld(keys: ReadonlyArray<string>): void;
}

export type TestModeState = { readonly on: boolean; readonly held: ReadonlyArray<string> };

export function createTestMode(file: string): TestMode {
  let state = readTestModeFlag(file);
  function persist(): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ on: state.on, held: state.held }), 'utf8');
    renameSync(tmp, file);
  }
  return {
    get: () => state.on,
    held: () => state.held,
    set(next) {
      state = { on: next, held: state.held };
      persist();
    },
    setHeld(keys) {
      state = { on: state.on, held: [...keys] };
      persist();
    },
  };
}

/** 파일이 없거나 깨졌으면 꺼진 것으로 본다 — Test Mode는 예외 모드라 기본은 "입력함"이다. 켜진 상태는 기동 로그와 금고 화면이 알린다 */
export function readTestModeFlag(file: string): TestModeState {
  if (!existsSync(file)) return { on: false, held: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { on?: unknown; held?: unknown } | null;
    const held = parsed?.held;
    return {
      on: parsed?.on === true,
      held: Array.isArray(held) ? held.filter((k): k is string => typeof k === 'string') : [],
    };
  } catch {
    return { on: false, held: [] };
  }
}

/** 테스트용 — 디스크 없이 */
export function createMemoryTestMode(initial = false, initialHeld: ReadonlyArray<string> = []): TestMode {
  let on = initial;
  let heldKeys: ReadonlyArray<string> = [...initialHeld];
  return {
    get: () => on,
    held: () => heldKeys,
    set: (next) => { on = next; },
    setHeld: (keys) => { heldKeys = [...keys]; },
  };
}
