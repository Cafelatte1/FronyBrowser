/**
 * 금고 파일과 재시작 인계 파일 (ABR-024, ABR-027).
 */

import { hkdfSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HANDOFF_MAX_AGE_MS, aesGcm, consumeVaultHandoff, deriveStateKey, deriveVaultFileKey, readVaultFile, vaultEntry, writeVaultFile, writeVaultHandoff } from '@autoro/core';
import type { VaultEntry } from '@autoro/core';

const SITE = 'https://www.coupang.com';
const PASS = 'correct horse battery';
const STATE = deriveStateKey('state-key-for-tests');
const entries = new Map<string, VaultEntry>([
  ['coupang.login.id', vaultEntry('coupang.login.id', 'me@example.com', { site: SITE })!],
  ['coupang.pay.pin', vaultEntry('coupang.pay.pin', '739105', { site: SITE })!],
  ['card.personal.password2', vaultEntry('card.personal.password2', '12', { grant: true, label: 'Card password' })!],
]);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'autoro-vault-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('금고 파일', () => {
  it('같은 암호문구로 읽으면 쓴 그대로다 — 파일에는 값이 평문으로 없다', () => {
    const file = join(dir, 'vault.enc');
    writeVaultFile(file, PASS, entries, STATE);
    expect(readVaultFile(file, PASS, STATE)).toEqual(entries);
    expect(readFileSync(file).includes(Buffer.from('me@example.com'))).toBe(false);
  });

  it('암호문구가 다르거나 기동 키가 다르면 읽지 못한다 — 데이터 폴더만으로는 열리지 않는다', () => {
    const file = join(dir, 'vault.enc');
    writeVaultFile(file, PASS, entries, STATE);
    expect(() => readVaultFile(file, 'wrong passphrase', STATE)).toThrow();
    expect(() => readVaultFile(file, PASS, deriveStateKey('another state key'))).toThrow();
  });

  it('플래그가 없는 v0.9.1 항목은 키 이름의 기본값을 얻는다 — 규칙 밖 항목이 있으면 파일을 통째로 거절한다', () => {
    const file = join(dir, 'vault.enc');
    const key = deriveVaultFileKey(STATE, PASS);
    const plant = (body: unknown) => writeFileSync(file, aesGcm.protect(Buffer.from(JSON.stringify(body)), key));
    plant({ v: 1, entries: { 'coupang.pay.pin': { value: '739105', site: SITE } } });
    expect(readVaultFile(file, PASS, STATE).get('coupang.pay.pin')).toEqual({ type: 'text', value: '739105', grant: true, site: SITE, label: '' });
    for (const bad of [
      { v: 2, entries: {} },
      { v: 1, entries: { 'card.personal': { value: '1234', site: null } } },
      { v: 1, entries: { 'coupang.login.id': { value: 'me', site: 'coupang.com' } } },
      { v: 1, entries: { 'coupang.login.id': { value: 'me', site: null } } },
      { v: 1, entries: { 'coupang.login.id': { value: 7, site: SITE } } },
      { v: 1, entries: { 'card.personal.number': { value: '1234', site: null, grant: 'yes' } } },
    ]) {
      plant(bad);
      expect(() => readVaultFile(file, PASS, STATE)).toThrow();
    }
  });
});

describe('재시작 인계', () => {
  it('한 번만 이어받는다 — 읽자마자 지운다', () => {
    const file = join(dir, 'handoff');
    writeVaultHandoff(file, PASS, 1_000, STATE, 9_000);
    expect(readFileSync(file).includes(Buffer.from(PASS))).toBe(false);
    expect(consumeVaultHandoff(file, 2_000, STATE)).toEqual({ passphrase: PASS, lockAt: 9_000 });
    expect(existsSync(file)).toBe(false);
    expect(consumeVaultHandoff(file, 2_000, STATE)).toBeNull();
  });

  it('10분이 지났거나 풀리지 않는 인계는 버리고, 파일도 지운다', () => {
    const file = join(dir, 'handoff');
    writeVaultHandoff(file, PASS, 1_000, STATE, 9_000);
    expect(consumeVaultHandoff(file, 1_000 + HANDOFF_MAX_AGE_MS + 1, STATE)).toBeNull();
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, 'garbage');
    expect(consumeVaultHandoff(file, 1_000, STATE)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('잠길 시각이 없는 인계(v0.10.2까지의 프로세스가 남긴 것)는 lockAt null로 이어받는다', () => {
    const file = join(dir, 'handoff');
    const key = Buffer.from(hkdfSync('sha256', STATE, Buffer.alloc(0), 'autoro-browser/vault-handoff/v1', 32));
    writeFileSync(file, aesGcm.protect(Buffer.from(JSON.stringify({ passphrase: PASS, issuedAt: 1_000 }), 'utf8'), key));
    expect(consumeVaultHandoff(file, 2_000, STATE)).toEqual({ passphrase: PASS, lockAt: null });
  });
});
