/**
 * 계정별 금고 (ABR-019). 값은 이 프로세스 메모리에만 있고, 계정 하나의 금고는 그 계정에만 보인다.
 * 키 이름은 그룹.대상.항목이고, 로그인·PIN 키에만 사이트가 있어야 한다 (ABR-024, ABR-028).
 */

import { describe, expect, it } from 'vitest';
import { createVault, createVaultStore, vaultEntry } from '@autoro/core';
import type { VaultEntry } from '@autoro/core';

const ENTRIES = new Map<string, VaultEntry>([
  ['shop.login.id', { type: 'email', value: 'me@example.com', grant: false, site: 'https://shop.com', label: '' }],
  ['shop.pay.pin', { type: 'text', value: '739105', grant: true, site: 'https://shop.com', label: 'PIN' }],
]);

describe('createVault', () => {
  it('list()는 이름·타입·grant·사이트·라벨만 싣는다 — 값도 길이도 없다', () => {
    const list = createVault(ENTRIES).list();
    expect(list).toEqual([
      { name: 'shop.login.id', type: 'email', grant: false, site: 'https://shop.com', label: '' },
      { name: 'shop.pay.pin', type: 'text', grant: true, site: 'https://shop.com', label: 'PIN' },
    ]);
    const raw = JSON.stringify(list);
    expect(raw).not.toContain('me@example.com');
    expect(raw).not.toContain('739105');
    for (const k of list) expect(Object.keys(k).sort()).toEqual(['grant', 'label', 'name', 'site', 'type']);
  });

  it('get·live는 값을 돌려준다 — 프로세스 안에서만 쓰인다', () => {
    const vault = createVault(ENTRIES);
    expect(vault.get('shop.pay.pin')?.value).toBe('739105');
    expect(vault.get('nope')).toBeUndefined();
    expect(vault.live().get('shop.login.id')?.value).toBe('me@example.com');
  });
});

describe('createVaultStore', () => {
  it('금고를 보내지 않은 계정은 금고가 없다 — vault_not_open의 근거', () => {
    expect(createVaultStore().of('account-a')).toBeUndefined();
  });

  it('한 계정의 금고는 그 계정에만 보이고, drop하면 통째로 사라진다', () => {
    const store = createVaultStore();
    store.put('account-a', ENTRIES);
    expect(store.of('account-a')?.get('shop.pay.pin')?.value).toBe('739105');
    expect(store.of('account-b')).toBeUndefined();
    store.drop('account-a');
    expect(store.of('account-a')).toBeUndefined();
  });

  it('lockAt이 되면 저절로 닫힌다 — 시계가 돌아가도 다시 열리지 않는다 (ABR-029)', () => {
    const clock = { t: 1_000 };
    const store = createVaultStore(() => clock.t);
    store.put('account-a', ENTRIES, 2_000);
    clock.t = 1_999;
    expect(store.of('account-a')?.get('shop.pay.pin')?.value).toBe('739105');
    clock.t = 2_000;
    expect(store.of('account-a')).toBeUndefined();
    clock.t = 1_000;
    expect(store.of('account-a')).toBeUndefined();
  });

  it('put은 그 계정의 금고를 통째로 바꾼다 — 금고에서 지운 키가 남지 않는다', () => {
    const store = createVaultStore();
    store.put('account-a', ENTRIES);
    store.put('account-a', new Map([['shop.login.id', ENTRIES.get('shop.login.id')!]]));
    expect(store.of('account-a')?.get('shop.pay.pin')).toBeUndefined();
  });
});

describe('vaultEntry', () => {
  const SITE = 'https://www.coupang.com';

  it('이름만 오면 기본값이다 — PIN만 grant, 타입은 text, ID는 값 모양으로 타입이 갈린다', () => {
    expect(vaultEntry('coupang.pay.pin', '123456', { site: SITE })).toEqual({ type: 'text', value: '123456', grant: true, site: SITE, label: '' });
    expect(vaultEntry('coupang.login.password', 'pw!', { site: SITE })).toEqual({ type: 'text', value: 'pw!', grant: false, site: SITE, label: '' });
    expect(vaultEntry('coupang.login.id', 'me@example.com', { site: SITE })?.type).toBe('email');
    expect(vaultEntry('coupang.login.id', '010-1234-5678', { site: SITE })?.type).toBe('phone');
    expect(vaultEntry('coupang.login.id', 'flash', { site: SITE, type: 'card' })?.type).toBe('text');
  });

  it('타입·grant·라벨은 준 대로다 — 운영자가 PIN의 grant를 끌 수도, 카드 비밀번호에 켤 수도 있다 (ABR-028)', () => {
    expect(vaultEntry('card.personal.number', '1234-5678-1234-5678', { type: 'card', label: 'Card number' }))
      .toEqual({ type: 'card', value: '1234-5678-1234-5678', grant: false, site: null, label: 'Card number' });
    expect(vaultEntry('card.personal.password2', '12', { grant: true })?.grant).toBe(true);
    expect(vaultEntry('coupang.pay.pin', '123456', { site: SITE, grant: false })?.grant).toBe(false);
  });

  it('사이트는 로그인·PIN 키에만 있어야 한다 — 나머지는 없으면 어느 사이트든', () => {
    for (const key of ['coupang.login.id', 'coupang.login.password', 'coupang.pay.pin']) expect(vaultEntry(key, 'v')).toBeNull();
    expect(vaultEntry('profile.personal.phone', '010-1234-5678', { type: 'phone' })?.site).toBeNull();
    expect(vaultEntry('kurly.member.no', '42', { site: 'https://www.kurly.com' })?.site).toBe('https://www.kurly.com');
  });

  it('규칙 밖이면 null — 키 이름, 빈 값·긴 값, origin이 아닌 사이트, 모르는 타입, 긴 라벨', () => {
    for (const key of ['Coupang.login.id', 'coupang.login', 'coupang.login.id.x', '.login.id', 'coupang..id', 'coupang.login.-id']) {
      expect(vaultEntry(key, 'v', { site: SITE })).toBeNull();
    }
    expect(vaultEntry('coupang.login.id', '', { site: SITE })).toBeNull();
    expect(vaultEntry('coupang.login.id', 'x'.repeat(1025), { site: SITE })).toBeNull();
    for (const site of ['https://www.coupang.com/', 'www.coupang.com', 'ftp://coupang.com', 'https://www.coupang.com/login']) {
      expect(vaultEntry('coupang.login.id', 'v', { site })).toBeNull();
      expect(vaultEntry('profile.personal.phone', 'v', { site })).toBeNull();
    }
    expect(vaultEntry('profile.personal.phone', 'v', { type: 'ssn' })).toBeNull();
    expect(vaultEntry('profile.personal.phone', 'v', { label: 'x'.repeat(81) })).toBeNull();
  });
});
