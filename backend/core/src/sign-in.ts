/**
 * 플랫폼이 어느 로그인 제공자로 로그인하는가 (ABR-051). 금고 화면에서 플랫폼 그룹마다 고르고, vault_list가 에이전트에게
 * 알린다 — 제공자로 가입한 사이트에는 넣을 ID·비밀번호가 없어서, 고르지 않으면 에이전트가 없는 키를 찾다 멈춘다.
 * 제공자의 ID·비밀번호는 여기가 아니라 금고의 `<provider>.login.*`에 있다. 비밀이 아니라 평문 JSON이고 재시작을 넘긴다.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isSiteOrigin } from './vault.js';

/** 금고 화면의 OAuth 섹션이 가진 제공자 */
const PROVIDERS: ReadonlySet<string> = new Set(['google', 'apple', 'kakao', 'naver']);
const PLATFORM = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type SignIn = { readonly platform: string; readonly provider: string; readonly site: string };

export interface SignInStore {
  list(): ReadonlyArray<SignIn>;
  /** 그 플랫폼의 선택을 바꾼다 */
  set(choice: SignIn): void;
  /** 그 플랫폼의 선택을 지운다 — 자기 ID·비밀번호로 로그인한다. 이름이 없으면 전부 지운다 */
  clear(platform?: string): void;
}

export function isSignIn(v: { readonly platform?: unknown; readonly provider?: unknown; readonly site?: unknown }): v is SignIn {
  return typeof v.platform === 'string' && PLATFORM.test(v.platform) && !PROVIDERS.has(v.platform)
    && typeof v.provider === 'string' && PROVIDERS.has(v.provider)
    && typeof v.site === 'string' && isSiteOrigin(v.site);
}

/** file이 없으면 메모리에만 둔다 (테스트용). 파일이 없거나 깨졌으면 고른 것이 없는 것으로 본다 */
export function createSignInStore(file?: string): SignInStore {
  let choices = file === undefined ? [] : read(file);
  function save(next: ReadonlyArray<SignIn>): void {
    choices = next;
    if (file === undefined) return;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(choices), 'utf8');
    renameSync(tmp, file);
  }
  return {
    list: () => choices,
    set: ({ platform, provider, site }) => save([...choices.filter((c) => c.platform !== platform), { platform, provider, site }]),
    clear: (platform) => save(platform === undefined ? [] : choices.filter((c) => c.platform !== platform)),
  };
}

function read(file: string): ReadonlyArray<SignIn> {
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter((c: unknown) => isSignIn((c ?? {}) as object)) as SignIn[] : [];
  } catch {
    return [];
  }
}
