/**
 * 금고 파일과 재시작 인계 파일 (ABR-024, FronyBrowser v0의 vault.dpapi와 FWL-042를 가져왔다).
 *
 * 금고 파일은 AES-256-GCM 블롭 하나다 (cipher.ts). 키는 scrypt(암호문구)이고 그 솔트를 기동 키(`AUTORO_STATE_KEY`)에서
 * 끌어내므로, 런처의 기동 키만으로도, 암호문구만으로도 열리지 않는다 — 데이터 폴더의 백업만 가져간 쪽은 암호문구를
 * 대입해 볼 수도 없다. 처음에는 FronyBrowser v0처럼 DPAPI(사용자 범위)였지만, 이전 홈서버에서는 ssh 세션에서도 S4U
 * 예약 작업에서도 "Access is denied"로 실패했다 (2026-10-16 실측, ABR-027). S4U는 암호 없이 로그온해서 사용자 마스터
 * 키를 풀지 못한다. 기기 범위 DPAPI는 그 기기의 아무 프로세스나 풀 수 있어 쓰지 않는다.
 *
 * 풀면 `{ v: 1, entries: { <키>: { value, site, type, grant, label } } }`이고, 읽을 때 쓸 때와 같은 규칙으로 다시
 * 검사한다 (vault.ts:vaultEntry). type·grant·label이 없는 항목(v0.9.1까지)은 키 이름의 기본값을 얻는다.
 * 암호문구는 어디에도 저장하지 않는다 — 서버 메모리에 열려 있는 동안만 있다.
 *
 * 인계 파일은 배포 재시작을 넘겨 금고를 연 채로 두려고 있다. 떠 있는 프로세스가 요청을 받으면 암호문구와 금고가 잠길
 * 시각을 기동 키에서 끌어낸 키로 감싼 파일을 남기고, 다음 프로세스가 기동 때 읽자마자 지운다. 잠길 시각을 함께 넘기므로
 * 배포가 잠금을 미루지 못한다 (ABR-029, FronyBrowser v0의 FWL-042와 같다). 10분이 지난 인계는 버린다 — 실패한 배포 뒤에
 * 남은 파일이 다음 주에 살아나면 안 된다.
 */

import { hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { aesGcm } from './cipher.js';
import type { VaultEntry, VaultEntryInput } from './vault.js';
import { vaultEntry } from './vault.js';

/**
 * 금고 파일의 키. `stateKey`는 `deriveStateKey`의 결과다. scrypt라서 한 번에 ~100ms 걸리고, 그만큼 대입이 느리다.
 * 기동 키가 바뀌면 금고 파일은 다시 열리지 않는다 — 파일을 지우고 키를 다시 넣는다
 */
export function deriveVaultFileKey(stateKey: Buffer, passphrase: string): Buffer {
  const salt = Buffer.from(hkdfSync('sha256', stateKey, Buffer.alloc(0), 'autoro-browser/vault/v1', 32));
  return scryptSync(passphrase, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function handoffKey(stateKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', stateKey, Buffer.alloc(0), 'autoro-browser/vault-handoff/v1', 32));
}

/** 임시 파일 + rename — 쓰는 도중 죽어도 앞의 파일이 남는다 */
function writeAtomic(path: string, blob: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(tmp, blob);
  renameSync(tmp, path);
}

/** 암호문구나 기동 키가 틀리거나, 내용이 규칙에 맞지 않으면 던진다. 메시지에 값은 없다 */
export function readVaultFile(path: string, passphrase: string, stateKey: Buffer): Map<string, VaultEntry> {
  const raw: unknown = JSON.parse(aesGcm.unprotect(readFileSync(path), deriveVaultFileKey(stateKey, passphrase)).toString('utf8'));
  const { v, entries } = (raw ?? {}) as { v?: unknown; entries?: unknown };
  if (v !== 1 || typeof entries !== 'object' || entries === null) throw new Error('vault file: unknown format');
  const out = new Map<string, VaultEntry>();
  for (const [key, e] of Object.entries(entries)) {
    const { value, site, type, grant, label } = (e ?? {}) as Record<string, unknown>;
    const wellTyped = typeof value === 'string' && (site === null || typeof site === 'string')
      && (type === undefined || typeof type === 'string') && (grant === undefined || typeof grant === 'boolean')
      && (label === undefined || typeof label === 'string');
    const entry = wellTyped ? vaultEntry(key, value as string, { site, type, grant, label } as VaultEntryInput) : null;
    if (entry === null) throw new Error('vault file: malformed entry');
    out.set(key, entry);
  }
  return out;
}

export function writeVaultFile(path: string, passphrase: string, entries: ReadonlyMap<string, VaultEntry>, stateKey: Buffer): void {
  const plain = JSON.stringify({
    v: 1,
    entries: Object.fromEntries([...entries].map(([k, e]) => [k, { value: e.value, site: e.site, type: e.type, grant: e.grant, label: e.label }])),
  });
  writeAtomic(path, aesGcm.protect(Buffer.from(plain, 'utf8'), deriveVaultFileKey(stateKey, passphrase)));
}

export const HANDOFF_MAX_AGE_MS = 10 * 60_000;

/** lockAt — 넘기는 금고가 잠길 시각 (epoch ms) */
export function writeVaultHandoff(path: string, passphrase: string, nowMs: number, stateKey: Buffer, lockAt: number): void {
  writeAtomic(path, aesGcm.protect(Buffer.from(JSON.stringify({ passphrase, issuedAt: nowMs, lockAt }), 'utf8'), handoffKey(stateKey)));
}

/**
 * 파일이 있으면 무조건 지운다 — 읽혔든 깨졌든 두 번 쓰이지 않는다. 쓸 수 없는 인계는 null.
 * lockAt이 null이면 잠길 시각이 없던 프로세스(v0.10.2까지)가 남긴 인계다 — 받는 쪽이 새로 시간을 준다
 */
export function consumeVaultHandoff(path: string, nowMs: number, stateKey: Buffer): { readonly passphrase: string; readonly lockAt: number | null } | null {
  if (!existsSync(path)) return null;
  let blob: Buffer;
  try {
    blob = readFileSync(path);
  } finally {
    try { unlinkSync(path); } catch { /* 이미 없다 */ }
  }
  try {
    const { passphrase, issuedAt, lockAt } = JSON.parse(aesGcm.unprotect(blob, handoffKey(stateKey)).toString('utf8')) as { passphrase?: unknown; issuedAt?: unknown; lockAt?: unknown };
    if (typeof passphrase !== 'string' || typeof issuedAt !== 'number' || nowMs - issuedAt > HANDOFF_MAX_AGE_MS) return null;
    return { passphrase, lockAt: typeof lockAt === 'number' ? lockAt : null };
  } catch {
    return null;
  }
}
