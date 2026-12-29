/**
 * 운영자 금고의 관리 (ABR-024). 금고는 계정 하나의 것이고, 암호문구를 증명한 요청만 금고를 연다.
 * 실제 서버 프로세스는 integration/vault-admin.test.ts가 본다.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryAudit, createMemoryTestMode, createSignInStore, createVaultStore, deriveStateKey } from '@autoro/core';
import type { VaultStore } from '@autoro/core';
import { createVaultAdmin } from '@autoro/api';

const ACCOUNT = '7a1d3e5b-2c4f-4b6a-8d0e-1f3a5c7e9b2d';
const OTHER = '6f1c2b0e-8a7d-4c3b-9e2f-1a2b3c4d5e6f';
const SITE = 'https://www.coupang.com';
const PASS = 'correct horse battery';
const PW = 'hunter22-secret';
const STATE = deriveStateKey('state-key-for-tests');
const TTL = 30 * 86_400_000;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'autoro-vault-admin-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** clock — 프로세스 둘(인계)이 같은 시계를 보게 넘긴다. 금고 저장소도 그 시계로 잠긴다 */
function setup(vaults?: VaultStore, testMode = createMemoryTestMode(), clock = { t: Date.now() }) {
  const audit = createMemoryAudit();
  const store = vaults ?? createVaultStore(() => clock.t);
  const admin = createVaultAdmin({
    account: ACCOUNT, vaultFile: join(dir, 'vault.enc'), handoffFile: join(dir, 'vault-handoff.enc'), vaults: store, audit, stateKey: STATE, testMode, signIn: createSignInStore(), ttlMs: TTL, now: () => clock.t,
  });
  return { admin, vaults: store, audit, clock, testMode };
}

describe('createVaultAdmin', () => {
  it('첫 set이 금고 파일을 만들고 금고 계정의 금고만 연다', () => {
    const { admin, vaults } = setup();
    expect(admin.unlock(PASS)).toMatchObject({ ok: false, code: 'no_vault' });
    expect(admin.set(PASS, [{ key: 'coupang.login.password', value: PW, site: SITE }])).toEqual({ ok: true });
    expect(existsSync(join(dir, 'vault.enc'))).toBe(true);
    expect(vaults.of(ACCOUNT)?.get('coupang.login.password')).toEqual({ type: 'text', value: PW, grant: false, site: SITE, label: '' });
    expect(vaults.of(OTHER)).toBeUndefined();
  });

  it('새 금고는 8자 미만 암호문구를 받지 않고, 규칙 밖 항목은 bad_entry', () => {
    const { admin } = setup();
    expect(admin.set('short', [{ key: 'coupang.login.id', value: 'me', site: SITE }])).toMatchObject({ ok: false, code: 'weak_passphrase' });
    expect(admin.set(PASS, [{ key: 'coupang.pay', value: '1234', site: SITE }])).toMatchObject({ ok: false, code: 'bad_entry' });
    expect(admin.set(PASS, [{ key: 'coupang.login.password', value: PW }])).toMatchObject({ ok: false, code: 'bad_entry' });
    expect(admin.set(PASS, [{ key: 'coupang.login.id', value: 'me', site: 'www.coupang.com' }])).toMatchObject({ ok: false, code: 'bad_entry' });
    expect(existsSync(join(dir, 'vault.enc'))).toBe(false);
  });

  it('틀린 암호문구는 unlock·set·rm 모두 wrong_passphrase — 열린 금고와 파일은 그대로다', () => {
    const { admin, vaults, clock } = setup();
    admin.set(PASS, [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }]);
    for (const attempt of [() => admin.unlock('wrong pass'), () => admin.set('wrong pass', [{ key: 'coupang.pay.pin', value: '123456', site: SITE }]), () => admin.rm('wrong pass', ['coupang.login.id']), () => admin.grant('wrong pass', 'coupang.login.id', true)]) {
      expect(attempt()).toMatchObject({ ok: false, code: 'wrong_passphrase' });
      clock.t += 3_000;
    }
    expect(vaults.of(ACCOUNT)?.list().map((k) => k.name)).toEqual(['coupang.login.id']);
  });

  it('틀린 암호문구 뒤 3초는 맞는 암호문구도 받지 않는다 — 테일넷에서 대입을 늦춘다 (ABR-025)', () => {
    const { admin, clock } = setup();
    admin.set(PASS, [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }]);
    expect(admin.unlock('wrong pass')).toMatchObject({ code: 'wrong_passphrase' });
    clock.t += 2_999;
    for (const r of [admin.unlock(PASS), admin.set(PASS, [{ key: 'coupang.pay.pin', value: '123456', site: SITE }]), admin.rm(PASS, ['coupang.login.id']), admin.grant(PASS, 'coupang.login.id', true)]) {
      expect(r).toMatchObject({ ok: false, code: 'slow_down' });
    }
    clock.t += 1;
    expect(admin.unlock(PASS)).toEqual({ ok: true });
  });

  it('재시작하면 잠기고 unlock이 다시 연다. rm은 파일과 열린 금고에서 함께 지운다', () => {
    setup().admin.set(PASS, [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }]);
    const { admin, vaults } = setup();
    expect(admin.status()).toEqual({ account: ACCOUNT, exists: true, open: false, lockAt: null, ttlMs: TTL, keys: [], testMode: { on: false, held: [] }, signIn: [] });
    expect(admin.unlock(PASS)).toEqual({ ok: true });
    admin.set(PASS, [{ key: 'coupang.pay.pin', value: '739105', site: SITE }]);
    expect(admin.rm(PASS, ['coupang.login.id'])).toEqual({ ok: true });
    expect(admin.rm(PASS, ['coupang.login.id'])).toMatchObject({ ok: false, code: 'not_found' });
    expect(vaults.of(ACCOUNT)?.list()).toEqual([{ name: 'coupang.pay.pin', type: 'text', grant: true, site: SITE, label: '' }]);
    expect(setup().admin.unlock(PASS)).toEqual({ ok: true });
  });

  it('status는 이름·타입·grant·사이트만 — 값도 암호문구도 감사 로그에 없다', () => {
    const { admin, audit } = setup();
    admin.set(PASS, [{ key: 'coupang.login.password', value: PW, site: SITE }]);
    admin.unlock('wrong pass');
    const status = JSON.stringify(admin.status());
    expect(status).toContain('coupang.login.password');
    expect(status).not.toContain(PW);
    const log = JSON.stringify(audit.records);
    expect(log).not.toContain(PW);
    expect(log).not.toContain(PASS);
    expect(audit.records.map((r) => [r.evt, r.ok])).toEqual([['vault_set', true], ['vault_unlock', false]]);
    expect(audit.records[0]).toMatchObject({ keys: ['coupang.login.password'] });
    expect(audit.records.every((r) => r.client === ACCOUNT)).toBe(true);
  });

  it('여러 키를 한 번에 쓴다 — 하나라도 틀리면 아무것도 쓰지 않는다. 항목 없는 set은 빈 금고를 만든다 (ABR-026)', () => {
    const { admin, vaults } = setup();
    expect(admin.set(PASS, [])).toEqual({ ok: true });
    expect(existsSync(join(dir, 'vault.enc'))).toBe(true);
    expect(vaults.of(ACCOUNT)?.list()).toEqual([]);
    const bad = admin.set(PASS, [{ key: 'coupang.login.id', value: 'me', site: SITE }, { key: 'coupang.pay.pin', value: '1', site: 'coupang.com' }]);
    expect(bad).toMatchObject({ ok: false, code: 'bad_entry' });
    expect(bad.ok ? '' : bad.message).toContain('coupang.pay.pin');
    expect(vaults.of(ACCOUNT)?.list()).toEqual([]);
    expect(admin.set(PASS, [{ key: 'coupang.login.id', value: 'me', site: SITE }, { key: 'coupang.login.password', value: PW, site: SITE }])).toEqual({ ok: true });
    expect(vaults.of(ACCOUNT)?.list().map((k) => k.name)).toEqual(['coupang.login.id', 'coupang.login.password']);
  });

  it('인계는 열린 금고만 남기고, 다음 프로세스가 한 번 이어받는다', () => {
    const first = setup();
    expect(first.admin.handoff()).toMatchObject({ ok: false, code: 'locked' });
    first.admin.set(PASS, [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }]);
    expect(first.admin.handoff()).toEqual({ ok: true });

    const next = setup();
    expect(next.admin.restore()).toBe(1);
    expect(next.vaults.of(ACCOUNT)?.get('coupang.login.id')?.value).toBe('me@example.com');
    expect(next.audit.records[0]).toMatchObject({ evt: 'vault_unlock', ok: true, source: 'handoff' });
    expect(existsSync(join(dir, 'vault-handoff.enc'))).toBe(false);
    expect(setup().admin.restore()).toBeNull();
  });

  it('연 금고는 ttlMs 뒤에 저절로 잠기고, 암호문구를 증명한 요청이 시간을 새로 센다 (ABR-029)', () => {
    const { admin, vaults, clock } = setup();
    admin.set(PASS, [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }]);
    expect(admin.status()).toMatchObject({ open: true, lockAt: clock.t + TTL, ttlMs: TTL });
    clock.t += TTL - 1;
    expect(admin.unlock(PASS)).toEqual({ ok: true });
    expect(admin.status().lockAt).toBe(clock.t + TTL);
    clock.t += TTL - 1;
    expect(vaults.of(ACCOUNT)).toBeDefined();
    clock.t += 1;
    expect(vaults.of(ACCOUNT)).toBeUndefined();
    expect(admin.status()).toMatchObject({ open: false, lockAt: null, keys: [] });
    expect(admin.handoff()).toMatchObject({ ok: false, code: 'locked' });
  });

  it('인계는 잠길 시각을 그대로 넘긴다 — 그 시각이 지난 인계로는 열지 않는다', () => {
    const clock = { t: Date.now() };
    const first = setup(undefined, undefined, clock);
    first.admin.set(PASS, [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }]);
    const lockAt = clock.t + TTL;
    clock.t += TTL / 2;
    first.admin.handoff();
    const next = setup(undefined, undefined, clock);
    expect(next.admin.restore()).toBe(1);
    expect(next.admin.status().lockAt).toBe(lockAt);

    clock.t = lockAt - 60_000;
    next.admin.handoff();
    clock.t = lockAt;
    const late = setup(undefined, undefined, clock);
    expect(late.admin.restore()).toBeNull();
    expect(late.vaults.of(ACCOUNT)).toBeUndefined();
  });

  it('Personal·Card·Passport 키는 사이트 없이, 타입·grant·라벨과 함께 저장된다 (ABR-028)', () => {
    const { admin, vaults } = setup();
    expect(admin.set(PASS, [
      { key: 'card.personal.number', value: '1234-5678-1234-5678', site: null, type: 'card', grant: false, label: 'Card number' },
      { key: 'card.personal.password2', value: '12', type: 'text', grant: true, label: 'Card password' },
    ])).toEqual({ ok: true });
    expect(vaults.of(ACCOUNT)?.list()).toEqual([
      { name: 'card.personal.number', type: 'card', grant: false, site: null, label: 'Card number' },
      { name: 'card.personal.password2', type: 'text', grant: true, site: null, label: 'Card password' },
    ]);
    expect(setup().admin.unlock(PASS)).toEqual({ ok: true }); // 파일에서도 그대로 읽힌다
  });

  it('grant는 값을 두고 플래그만 바꾼다 — 없는 키는 not_found, 감사에는 키와 플래그만', () => {
    const { admin, vaults, audit } = setup();
    admin.set(PASS, [{ key: 'coupang.pay.pin', value: '739105', site: SITE }]);
    expect(admin.grant(PASS, 'coupang.pay.pin', false)).toEqual({ ok: true });
    expect(vaults.of(ACCOUNT)?.get('coupang.pay.pin')).toMatchObject({ value: '739105', grant: false });
    expect(admin.grant(PASS, 'coupang.login.id', true)).toMatchObject({ ok: false, code: 'not_found' });
    const unlocked = setup();
    unlocked.admin.unlock(PASS);
    expect(unlocked.vaults.of(ACCOUNT)?.get('coupang.pay.pin')?.grant).toBe(false);
    expect(audit.records.at(-1)).toMatchObject({ evt: 'vault_grant', key: 'coupang.pay.pin', grant: false, ok: true });
  });

  it('rm은 여러 키를 한 번에 — 하나라도 없으면 아무것도 지우지 않는다 (그룹 지우기)', () => {
    const { admin, vaults } = setup();
    admin.set(PASS, [{ key: 'kurly.login.id', value: 'me', site: 'https://www.kurly.com' }, { key: 'kurly.login.password', value: PW, site: 'https://www.kurly.com' }]);
    expect(admin.rm(PASS, ['kurly.login.id', 'kurly.pay.pin'])).toMatchObject({ ok: false, code: 'not_found' });
    expect(vaults.of(ACCOUNT)?.list()).toHaveLength(2);
    expect(admin.rm(PASS, ['kurly.login.id', 'kurly.login.password'])).toEqual({ ok: true });
    expect(vaults.of(ACCOUNT)?.list()).toEqual([]);
  });

  it('플랫폼의 로그인 제공자를 고르고 바꾸고 푼다 — 암호문구 없이, reset이면 사라진다 (ABR-051)', () => {
    const { admin, audit } = setup();
    expect(admin.setSignIn('x', { provider: 'google', site: 'https://x.com' })).toEqual({ ok: true });
    expect(admin.setSignIn('x', { provider: 'apple', site: 'https://x.com' })).toEqual({ ok: true });
    expect(admin.status().signIn).toEqual([{ platform: 'x', provider: 'apple', site: 'https://x.com' }]);
    for (const [platform, provider, site] of [['x', 'github', 'https://x.com'], ['X', 'google', 'https://x.com'], ['google', 'kakao', 'https://x.com'], ['x', 'google', 'https://x.com/home']] as const) {
      expect(admin.setSignIn(platform, { provider, site })).toMatchObject({ ok: false, code: 'bad_entry' });
    }
    expect(admin.setSignIn('x', null)).toEqual({ ok: true });
    expect(admin.status().signIn).toEqual([]);
    admin.setSignIn('x', { provider: 'google', site: 'https://x.com' });
    admin.reset();
    expect(admin.status().signIn).toEqual([]);
    expect(audit.records.filter((r) => r.evt === 'vault_sign_in').map((r) => (r as unknown as { provider: unknown }).provider)).toEqual(['google', 'apple', null, 'google']);
  });

  it('reset은 암호문구 없이 금고 파일·인계 파일을 지우고 금고를 닫는다 — 다음 set이 새 암호문구로 만든다', () => {
    const { admin, vaults, audit, testMode } = setup();
    admin.set(PASS, [{ key: 'coupang.login.id', value: 'me', site: SITE }]);
    admin.handoff();
    admin.setTestMode({ on: true, held: ['coupang.login.id'] });
    expect(admin.reset()).toEqual({ ok: true });
    expect([testMode.get(), testMode.held()]).toEqual([true, []]);
    expect(existsSync(join(dir, 'vault.enc'))).toBe(false);
    expect(existsSync(join(dir, 'vault-handoff.enc'))).toBe(false);
    expect(vaults.of(ACCOUNT)).toBeUndefined();
    expect(admin.handoff()).toMatchObject({ ok: false, code: 'locked' });
    expect(admin.set('another passphrase', [])).toEqual({ ok: true });
    expect(audit.records.find((r) => r.evt === 'vault_reset')).toMatchObject({ existed: true });
  });

  it('Test Mode는 켜고 끄고 보류 키를 바꾼다 — 키 이름이 아닌 보류는 bad_entry, status에 보인다', () => {
    const { admin, testMode, audit } = setup();
    expect(admin.setTestMode({ on: true, held: ['card.personal.number'] })).toEqual({ ok: true });
    expect(testMode.get()).toBe(true);
    expect(admin.status().testMode).toEqual({ on: true, held: ['card.personal.number'] });
    expect(admin.setTestMode({ held: ['not a key'] })).toMatchObject({ ok: false, code: 'bad_entry' });
    expect(admin.setTestMode({ on: false })).toEqual({ ok: true });
    expect(admin.status().testMode).toEqual({ on: false, held: ['card.personal.number'] });
    expect(audit.records.filter((r) => r.evt === 'vault_test_mode').map((r) => r.on)).toEqual([true, false]);
  });
});
