/**
 * 금고. 값은 열려 있는 동안 이 프로세스 메모리에 있고, 디스크에는 암호화한 금고 파일로만 있다 (vault-file.ts).
 *
 * 금고는 계정마다 하나다 (ABR-019). 값이 들어오는 곳은 운영자 계정(`AUTORO_VAULT_ACCOUNT`)의 금고 파일 하나다
 * (ABR-024, 사용자 결정 2026-10-16) — 다른 계정의 금고는 열리지 않고, 그 계정의 금고 키 fill은 vault_not_open이다.
 * 열린 금고는 정한 시각에 저절로 닫힌다 (ABR-029) — 조회할 때 시각을 본다. 기본 30일은 setTimeout의 상한(약 24.8일)을
 * 넘어서, 타이머로 걸면 곧바로 터진다.
 *
 * 키 이름은 `그룹.대상.항목` 세 조각이다 (FronyBrowser v0의 규칙, ABR-028). 그룹은 금고 화면 레일의 한 줄로, 플랫폼
 * (`coupang.login.id`)이거나 Personal·Card·Passport(`card.personal.number`)다.
 *   `<플랫폼>.login.id`        값이 이메일·휴대폰 모양이면 그 타입이다. 사이트가 `ab***@gmail.com`처럼
 *                              가려 그린 ID까지 스크러버가 잡으려면 타입별 변형이 필요하다
 *   `<플랫폼>.login.password`, `<플랫폼>.pay.pin`
 * 이 세 가지는 사이트(origin)가 있어야 하고, fill은 세션이나 값이 들어갈 프레임이 그 사이트일 때만 넣는다. 나머지 키는
 * 사이트가 없으면 어느 사이트에서나 넣는다 — 카드·주소는 쇼핑몰과 PG 프레임마다 출처가 달라 한 곳에 묶을 수 없다
 * (사용자 결정 2026-10-16). 타입은 저장할 때 정한다. grant 플래그(규칙 13)도 키마다 운영자가 정한다 — 화면은 `.pay.pin`과
 * 카드 비밀번호에 켜 두고, 플래그 없이 온 키(CLI)는 `.pay.pin`일 때 켠다.
 */

import type { ValueType } from './variants.js';
import { VALUE_TYPES } from './variants.js';

export type VaultEntry = {
  readonly type: ValueType;
  readonly value: string;
  /** pay grant가 있어야만 채우는 키 (규칙 13) */
  readonly grant: boolean;
  /** 이 값을 넣어도 되는 사이트의 origin. 세션이나 대상 프레임과 등록 가능 도메인이 같아야 쓴다. null이면 어느 사이트든 */
  readonly site: string | null;
  /** 금고 화면에 보이는 이름. 빈 문자열이면 화면이 정한 이름을 쓴다 */
  readonly label: string;
};

export interface Vault {
  /** 키 이름·타입·grant·사이트·라벨만. 값도 길이도 나가지 않는다 */
  list(): ReadonlyArray<{ name: string; type: ValueType; grant: boolean; site: string | null; label: string }>;
  get(key: string): VaultEntry | undefined;
  /** 스크러버가 매칭에 쓸 값들 */
  live(): ReadonlyMap<string, VaultEntry>;
}

export function createVault(entries: ReadonlyMap<string, VaultEntry>): Vault {
  const map = new Map(entries);
  return {
    list: () => [...map].map(([name, e]) => ({ name, type: e.type, grant: e.grant, site: e.site, label: e.label })),
    get: (key) => map.get(key),
    live: () => map,
  };
}

/** 계정 id → 그 계정의 열린 금고. 없으면 금고가 열려 있지 않은 것이다 (vault_not_open) */
export interface VaultStore {
  /** 잠길 시각이 지났으면 그때 값을 지우고 없다고 답한다 */
  of(client: string): Vault | undefined;
  /** 금고가 열렸다 — 그 계정의 금고를 통째로 바꾼다. lockAt(epoch ms)에 저절로 닫히고, 없으면 drop할 때까지 열려 있다 */
  put(client: string, entries: ReadonlyMap<string, VaultEntry>, lockAt?: number): void;
  /** 그 계정의 값을 지운다 */
  drop(client: string): void;
}

export function createVaultStore(now: () => number = Date.now): VaultStore {
  const vaults = new Map<string, { readonly vault: Vault; readonly lockAt: number }>();
  return {
    of(client) {
      const open = vaults.get(client);
      if (open === undefined) return undefined;
      if (now() < open.lockAt) return open.vault;
      vaults.delete(client);
      return undefined;
    },
    put: (client, entries, lockAt = Infinity) => void vaults.set(client, { vault: createVault(entries), lockAt }),
    drop: (client) => void vaults.delete(client),
  };
}

export const VAULT_KEY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){2}$/;
/** 사이트가 있어야 하는 키 — 로그인과 결제 PIN */
const SITE_BOUND = /\.(login\.id|login\.password|pay\.pin)$/;
export const VAULT_VALUE_MAX = 1024;
export const VAULT_LABEL_MAX = 80;
const TYPES: ReadonlySet<string> = new Set(VALUE_TYPES);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE = /^01[0-9]{8,9}$/;

function idType(value: string): ValueType {
  if (EMAIL.test(value)) return 'email';
  if (MOBILE.test(value.replace(/[\s-]/g, ''))) return 'phone';
  return 'text';
}

/** 정확한 http(s) origin인가 — 경로·쿼리가 붙으면 아니다 */
export function isSiteOrigin(s: string): boolean {
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === s;
  } catch {
    return false;
  }
}

export type VaultEntryInput = {
  readonly site?: string | null;
  readonly type?: string;
  readonly grant?: boolean;
  readonly label?: string;
};

/**
 * 키 이름·값과 그 플래그로 금고 항목을 만든다. 규칙을 어기면 null — 이름이 규칙 밖이거나, 값이 비었거나 너무 길거나,
 * 사이트가 origin이 아니거나 로그인·PIN 키에 사이트가 없거나, 타입을 모르거나, 라벨이 너무 길다.
 * `.login.id`의 타입은 값 모양이 정한다. 나머지는 준 타입(없으면 text)이다
 */
export function vaultEntry(key: string, value: string, input: VaultEntryInput = {}): VaultEntry | null {
  const site = input.site ?? null;
  const label = input.label ?? '';
  const type = key.endsWith('.login.id') ? idType(value) : input.type ?? 'text';
  if (!VAULT_KEY_NAME.test(key) || value.length < 1 || value.length > VAULT_VALUE_MAX) return null;
  if (site === null ? SITE_BOUND.test(key) : !isSiteOrigin(site)) return null;
  if (!TYPES.has(type) || label.length > VAULT_LABEL_MAX) return null;
  return { type: type as ValueType, value, grant: input.grant ?? key.endsWith('.pay.pin'), site, label };
}
