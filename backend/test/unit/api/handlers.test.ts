/**
 * 핸들러 통합 테스트 — 브라우저 없이 가짜 ActionTarget으로.
 * fill 경로의 정책·금고·감사·응답 규칙(값 미반환)을 검증한다.
 */

import type { Ref, SessionId } from '@autoro/core';
import type { GlyphSet, TestMode } from '@autoro/core';
import { SPRITE_KEYPAD_GLYPHS, createMemoryAudit, createMemoryTestMode, createSessionStore } from '@autoro/core';
import { describe, expect, it } from 'vitest';
import { TargetError } from '@autoro/app';
import { createHandlers } from '@autoro/api';
import { fakeTarget, fakeVaults } from '../../helpers/fakes.js';
import { freshGrant } from '../../helpers/fakes.js';
import type { FakeTargetOptions } from '../../helpers/fakes.js';

const GRANT_KEY = 'test-grant-key';

const ENTRIES = {
  'profile.personal.phone': { type: 'phone', value: '01012345678', grant: false },
  'card.personal.number': { type: 'card', value: '1234567812345678', grant: false, site: null },
  'shop.login.password': { type: 'text', value: 'shop-pw!', grant: false },
  'shop.payment.pinnumber': { type: 'text', value: '1234', grant: true },
  'shop.keypad.pin': { type: 'text', value: '739105', grant: false },
  'shop.keypad.broken': { type: 'text', value: 'ab-cd', grant: false },
  'shop.keypad.grantpin': { type: 'text', value: '5678', grant: true },
  'shop.keypad.sprite': { type: 'text', value: '4951', grant: false },
  'other.login.password': { type: 'text', value: 'other-pw!', grant: false, site: 'https://other.com' },
  'google.login.password': { type: 'text', value: 'google-pw!', grant: false, site: 'https://accounts.google.com' },
  'passport.personal.number': { type: 'text', value: 'M12345678', grant: false, site: null },
} as const;

const KEYPAD = { digitSelector: "img.kpd[aria-label='{digit}']" };
const SPRITE = { keySelector: 'a.pad-key', cellSelector: 'span[class^=pad-pos-]', resolver: 'sprite-template' } as const;

function setup(over: FakeTargetOptions = {}, now?: () => number, testMode?: TestMode, keypadTemplates?: (name: string) => GlyphSet | undefined) {
  const state = fakeTarget({ url: 'https://shop.com/checkout', ...over });
  const audit = createMemoryAudit();
  const handlers = createHandlers({
    vaults: fakeVaults({ ...ENTRIES }),
    sessions: createSessionStore({ ttlMs: 60_000, ...(now ? { now } : {}) }),
    targets: new Map([['browser', state.target]]),
    audit,
    grantKey: GRANT_KEY,
    ...(testMode !== undefined ? { testMode } : {}),
    ...(keypadTemplates ? { keypadTemplates } : {}),
  });
  return { handlers, audit, state };
}

const caller = { client: 'frony' };
const AGENT = 'groceries';
const ref = '1:e1' as Ref;

async function begin(handlers: ReturnType<typeof createHandlers>, origin = 'https://shop.com') {
  const r = await handlers.session_begin(caller, { agent: AGENT, origin });
  if (!r.ok) throw new Error('begin failed');
  return r.sessionId;
}

describe('fill', () => {
  it('플레이스홀더를 치환해 입력하고, 응답에는 키 이름과 길이만 담는다', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:profile.personal.phone}}');
    expect(r).toEqual({ ok: true, filledFrom: 'profile.personal.phone', len: 11 });
    expect(state.filled[0]?.value).toBe('01012345678'); // 브라우저로는 실제 값
    const fillLog = audit.records.find((x) => x.evt === 'fill');
    expect(fillLog).toMatchObject({ key: 'profile.personal.phone', len: 11, origin: 'https://shop.com' });
    expect(JSON.stringify(fillLog)).not.toContain('01012345678'); // 감사 로그에 값 없음 (규칙 5)
  });

  it('어느 프레임 origin이든 채운다 — origin 규칙 없음 (FWL-055)', async () => {
    const { handlers, audit, state } = setup({ frameOrigin: 'https://pay.pg.com' });
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:card.personal.number}}');
    expect(r).toEqual({ ok: true, filledFrom: 'card.personal.number', len: 16 });
    expect(state.filled[0]?.value).toBe('1234567812345678');
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ key: 'card.personal.number', origin: 'https://pay.pg.com' });
  });

  it('금고에 없는 키는 key_not_found + policy_denied(vault_missing)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:no.such.key}}');
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('key_not_found');
    expect(state.filled).toHaveLength(0);
    expect(audit.records.some((x) => x.evt === 'policy_denied' && x.rule === 'vault_missing')).toBe(true);
  });

  it('다른 사이트의 키는 origin_not_permitted + policy_denied(site_mismatch) — 아무것도 입력하지 않는다 (ABR-020)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:other.login.password}}');
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('origin_not_permitted');
    expect(state.filled).toHaveLength(0);
    expect(audit.records.find((x) => x.evt === 'policy_denied')).toMatchObject({ rule: 'site_mismatch', key: 'other.login.password' });
    expect(JSON.stringify(audit.records)).not.toContain('other-pw!');
  });

  it('세션이 다른 사이트여도 값이 들어갈 프레임이 키의 사이트면 넣는다 — 쇼핑몰 세션의 Google 로그인 화면 (ABR-020)', async () => {
    const { handlers, state } = setup({ url: 'https://accounts.google.com/signin', frameOrigin: 'https://accounts.google.com' });
    const sid = await begin(handlers);
    expect(await handlers.fill(caller, sid, ref, '{{vault:google.login.password}}')).toEqual({ ok: true, filledFrom: 'google.login.password', len: 10 });
    expect(state.filled[0]?.value).toBe('google-pw!');
    // 프레임 origin을 읽을 수 없는 프레임('null')에는 넣지 않는다
    const opaque = setup({ frameOrigin: 'null' });
    const sid2 = await begin(opaque.handlers);
    const r = await opaque.handlers.fill(caller, sid2, ref, '{{vault:google.login.password}}');
    expect(r.ok ? 'filled' : r.error.code).toBe('origin_not_permitted');
    expect(opaque.state.filled).toHaveLength(0);
  });

  it('사이트가 없는 키는 어느 사이트에서나 넣는다 — Personal·Card·Passport (ABR-028)', async () => {
    const { handlers, state } = setup({ url: 'https://air.example/booking', frameOrigin: 'https://pg.example' });
    const sid = await begin(handlers, 'https://air.example');
    expect(await handlers.fill(caller, sid, ref, '{{vault:passport.personal.number}}')).toEqual({ ok: true, filledFrom: 'passport.personal.number', len: 9 });
    expect(state.filled[0]?.value).toBe('M12345678');
    const sited = await handlers.fill(caller, sid, ref, '{{vault:other.login.password}}');
    expect(sited.ok ? 'filled' : sited.error.code).toBe('origin_not_permitted');
  });

  it('키의 사이트는 등록 가능 도메인으로 본다 — 서브도메인 세션에도, 다른 도메인 PG 프레임에도 들어간다 (ABR-020)', async () => {
    const { handlers, state } = setup({ url: 'https://login.shop.com/', frameOrigin: 'https://pay.pg.com' });
    const sid = await begin(handlers, 'https://login.shop.com');
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.payment.pinnumber}}', freshGrant(GRANT_KEY, { session_id: String(sid) }));
    expect(r).toEqual({ ok: true, filledFrom: 'shop.payment.pinnumber', len: 4 });
    expect(state.filled[0]?.value).toBe('1234');
  });

  describe('사이트가 있는 키는 값이 들어갈 프레임의 사이트로 판단한다 — 세션의 사이트가 아니다 (ABR-045)', () => {
    const LOGIN = '{{vault:shop.login.password}}';

    it('다른 도메인 프레임에는 로그인 키를 넣지 않는다 — 세션이 그 사이트여도', async () => {
      const { handlers, audit, state } = setup({ frameOrigin: 'https://evil.example' });
      const sid = await begin(handlers);
      const r = await handlers.fill(caller, sid, ref, LOGIN);
      expect(r.ok ? 'filled' : r.error.code).toBe('origin_not_permitted');
      expect(state.filled).toHaveLength(0);
      expect(audit.records.find((x) => x.evt === 'policy_denied')).toMatchObject({ rule: 'site_mismatch', key: 'shop.login.password', origin: 'https://evil.example' });
      expect(JSON.stringify(audit.records)).not.toContain('shop-pw!');
    });

    it('페이지가 다른 도메인으로 넘어간 뒤에는 로그인 키를 넣지 않는다 — 세션 origin은 그대로라도', async () => {
      const { handlers, state } = setup({ url: 'https://evil.example/login' });
      const sid = await begin(handlers);
      const r = await handlers.fill(caller, sid, ref, LOGIN);
      expect(r.ok ? 'filled' : r.error.code).toBe('origin_not_permitted');
      expect(state.filled).toHaveLength(0);
    });

    it('자기 사이트의 프레임에는 로그인 키를 넣는다 — 서브도메인도', async () => {
      const { handlers, state } = setup({ frameOrigin: 'https://login.shop.com' });
      const sid = await begin(handlers);
      expect(await handlers.fill(caller, sid, ref, LOGIN)).toEqual({ ok: true, filledFrom: 'shop.login.password', len: 8 });
      expect(state.filled[0]?.value).toBe('shop-pw!');
    });

    it('grant 키는 세션이 그 사이트면 다른 도메인 결제 프레임에도 넣는다 — 세션도 프레임도 다른 사이트면 넣지 않는다', async () => {
      const { handlers, state } = setup({ frameOrigin: 'https://pay.pg.com' });
      const sid = await begin(handlers);
      const r = await handlers.fill(caller, sid, ref, '{{vault:shop.payment.pinnumber}}', freshGrant(GRANT_KEY, { session_id: String(sid) }));
      expect(r).toEqual({ ok: true, filledFrom: 'shop.payment.pinnumber', len: 4 });
      expect(state.filled[0]?.value).toBe('1234');

      const away = setup({ url: 'https://air.example/booking', frameOrigin: 'https://pay.pg.com' });
      const sid2 = await begin(away.handlers, 'https://air.example');
      const r2 = await away.handlers.fill(caller, sid2, ref, '{{vault:shop.payment.pinnumber}}', freshGrant(GRANT_KEY, { session_id: String(sid2) }));
      expect(r2.ok ? 'filled' : r2.error.code).toBe('origin_not_permitted');
      expect(away.state.filled).toHaveLength(0);
    });
  });

  it('플레이스홀더 없는 평문은 그대로 입력된다', async () => {
    const { handlers, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '서울시 강남구');
    expect(r).toEqual({ ok: true, filledFrom: null, len: 7 });
    expect(state.filled[0]?.value).toBe('서울시 강남구');
  });
});

describe('fill + pay grant (FWL-022, 규칙 13)', () => {
  const PIN = '{{vault:shop.payment.pinnumber}}';

  it('grant 없이는 채우지 않는다 — grant_required + grant_denied(missing)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, PIN);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('grant_required');
    expect(state.filled).toHaveLength(0); // 브라우저에 아무것도 안 갔다
    expect(audit.records.some((x) => x.evt === 'grant_denied' && x.reason === 'missing')).toBe(true);
  });

  it('유효한 grant면 채우고, 감사에 grant:true와 grant의 거래가 남는다 (토큰 자체는 안 남는다)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });
    const r = await handlers.fill(caller, sid, ref, PIN, token);
    expect(r).toEqual({ ok: true, filledFrom: 'shop.payment.pinnumber', len: 4 });
    expect(state.filled[0]?.value).toBe('1234');
    const fillLog = audit.records.find((x) => x.evt === 'fill');
    expect(fillLog).toMatchObject({ key: 'shop.payment.pinnumber', grant: true, txn: 'txn-1' });
    expect(JSON.stringify(audit.records)).not.toContain(token);
  });

  it('위조·재사용·타세션 grant는 전부 grant_invalid — 이유는 감사에만 남는다', async () => {
    const cases: ReadonlyArray<[string, (sid: string) => string, string]> = [
      ['다른 키로 서명', (sid) => freshGrant('wrong-key', { session_id: sid }), 'bad_signature'],
      ['다른 세션', () => freshGrant(GRANT_KEY, { session_id: 'sess-other' }), 'session_mismatch'],
      ['만료', (sid) => {
        const iat = Math.floor(Date.now() / 1000) - 600;
        return freshGrant(GRANT_KEY, { session_id: sid, iat, exp: iat + 300 });
      }, 'expired'],
      ['쓰레기', () => 'garbage', 'malformed'],
    ];
    for (const [label, make, reason] of cases) {
      const { handlers, audit, state } = setup();
      const sid = await begin(handlers);
      const r = await handlers.fill(caller, sid, ref, PIN, make(String(sid)));
      if (r.ok) throw new Error(`should fail: ${label}`);
      expect(r.error.code, label).toBe('grant_invalid');
      expect(r.error.message, label).toBe('pay grant rejected'); // 이유를 호출자에게 알리지 않는다
      expect(state.filled, label).toHaveLength(0);
      expect(audit.records.some((x) => x.evt === 'grant_denied' && x.reason === reason), label).toBe(true);
    }
  });

  it('같은 grant를 두 번 쓰면 두 번째는 거부된다 — 1회용', async () => {
    const { handlers, audit } = setup();
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });
    expect((await handlers.fill(caller, sid, ref, PIN, token)).ok).toBe(true);
    const second = await handlers.fill(caller, sid, ref, PIN, token);
    if (second.ok) throw new Error('should fail');
    expect(second.error.code).toBe('grant_invalid');
    expect(audit.records.some((x) => x.evt === 'grant_denied' && x.reason === 'reused')).toBe(true);
  });

  it('grant 플래그가 꺼진 키는 grant 없이 그대로 채워진다 — grant는 예외 경로다', async () => {
    const { handlers, audit } = setup();
    const sid = await begin(handlers);
    expect((await handlers.fill(caller, sid, ref, '{{vault:profile.personal.phone}}')).ok).toBe(true);
    expect(audit.records.find((x) => x.evt === 'fill')).not.toHaveProperty('grant');
  });

  it('행위가 실패하면 grant는 태워지지 않는다 — 실패한 fill 하나가 결제를 막으면 안 된다 (FWL-033)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });

    state.failNext('element_not_actionable');
    const first = await handlers.fill(caller, sid, ref, PIN, token);
    if (first.ok) throw new Error('should fail');
    expect(first.error.code).toBe('element_not_actionable');

    // 같은 grant로 다시 — 태워지지 않았으므로 통과해야 한다
    expect(await handlers.fill(caller, sid, ref, PIN, token)).toEqual({
      ok: true,
      filledFrom: 'shop.payment.pinnumber',
      len: 4,
    });
    // 성공한 뒤에야 1회용이 된다
    const third = await handlers.fill(caller, sid, ref, PIN, token);
    if (third.ok) throw new Error('should fail');
    expect(third.error.code).toBe('grant_invalid');
    expect(audit.records.some((x) => x.evt === 'grant_denied' && x.reason === 'reused')).toBe(true);
  });
});

describe('fill — 보안 키패드 (FWL-033)', () => {
  it('keypad 키는 값을 채우지 않고 서버가 숫자 버튼을 누른다 — 값은 어디에도 안 남는다', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.pin}}', undefined, KEYPAD);
    expect(r).toEqual({ ok: true, filledFrom: 'shop.keypad.pin', len: 6 });
    expect(state.filled).toHaveLength(0); // fill intent는 나가지 않는다
    expect(state.intents).toEqual([
      { kind: 'keypad', ref, digitSelector: "img.kpd[aria-label='{digit}']", value: '739105' },
    ]);
    const fillLog = audit.records.find((x) => x.evt === 'fill');
    expect(fillLog).toMatchObject({ key: 'shop.keypad.pin', mode: 'keypad', len: 6 });
    expect(JSON.stringify(fillLog)).not.toContain('739105'); // 감사 로그에 값 없음 (규칙 5)
    expect(JSON.stringify(r)).not.toContain('739105');
  });

  it('같은 키라도 keypad를 안 주면 평범한 text fill이다 — 모드는 호출자가 고른다 (FWL-055)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    expect((await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.pin}}')).ok).toBe(true);
    expect(state.filled[0]?.value).toBe('739105');
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ mode: 'text' });
  });

  it('keypad.template은 서버의 템플릿으로 풀려 인텐트에 실린다; 없는 이름·나쁜 이름은 bad_request (FWL-073)', async () => {
    const { handlers, audit, state } = setup({}, undefined, undefined, (name) => (name === 'site-a' ? SPRITE_KEYPAD_GLYPHS : undefined));
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.sprite}}', undefined, { ...SPRITE, template: 'site-a' });
    expect(r.ok).toBe(true);
    expect(state.intents[0]).toMatchObject({ kind: 'keypad_sprite', glyphs: SPRITE_KEYPAD_GLYPHS, value: '4951' });
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ template: 'site-a', resolver: 'sprite-template' });

    const missing = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.sprite}}', undefined, { ...SPRITE, template: 'site-b' });
    if (missing.ok) throw new Error('should fail');
    expect(missing.error.code).toBe('bad_request');
    expect(missing.error.message).toContain('site-b');
    const bad = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.sprite}}', undefined, { ...SPRITE, template: '../x' });
    if (bad.ok) throw new Error('should fail');
    expect(bad.error.code).toBe('bad_request');
    expect(state.intents).toHaveLength(1); // 실패한 둘은 브라우저까지 가지 않았다

    // 템플릿을 배선하지 않은 서버에서 template을 대면 전부 bad_request
    const plain = setup();
    const psid = await begin(plain.handlers);
    expect((await plain.handlers.fill(caller, psid, ref, '{{vault:shop.keypad.sprite}}', undefined, { ...SPRITE, template: 'site-a' })).ok).toBe(false);
    // template 없는 스프라이트 fill은 그대로 내장 템플릿이다 — 인텐트에 glyphs가 없다
    expect((await plain.handlers.fill(caller, psid, ref, '{{vault:shop.keypad.sprite}}', undefined, SPRITE)).ok).toBe(true);
    expect('glyphs' in (plain.state.intents[0] as object)).toBe(false);
  });

  it('keypad: true는 keypad_auto 인텐트로 간다 — 셀렉터 없이 서버가 찾고, 감사에는 resolver: auto (ABR-032)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.pin}}', undefined, true);
    expect(r).toEqual({ ok: true, filledFrom: 'shop.keypad.pin', len: 6 });
    expect(state.intents.at(-1)).toEqual({ kind: 'keypad_auto', ref, value: '739105' });
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ key: 'shop.keypad.pin', mode: 'keypad', resolver: 'auto', len: 6 });
    const bad = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.broken}}', undefined, true);
    if (bad.ok) throw new Error('should fail');
    expect(bad.error.code).toBe('bad_request');
  });

  it('스프라이트 키패드 키는 keypad_sprite 인텐트로 간다 — 감사에 resolver, 값은 없다 (FWL-038)', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.sprite}}', undefined, SPRITE);
    expect(r).toEqual({ ok: true, filledFrom: 'shop.keypad.sprite', len: 4 });
    expect(state.intents).toEqual([
      { kind: 'keypad_sprite', ref, keySelector: 'a.pad-key', cellSelector: 'span[class^=pad-pos-]', resolver: 'sprite-template', value: '4951' },
    ]);
    expect(state.filled).toHaveLength(0);
    const fillLog = audit.records.find((x) => x.evt === 'fill');
    expect(fillLog).toMatchObject({ key: 'shop.keypad.sprite', mode: 'keypad', resolver: 'sprite-template', len: 4 });
    expect(JSON.stringify(fillLog)).not.toContain('4951');
    // 숫자 규칙은 스프라이트 키패드에도 같다
    const bad = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.sprite}}{{vault:profile.personal.phone}}', undefined, SPRITE);
    if (bad.ok) throw new Error('should fail');
    expect(bad.error.code).toBe('bad_request');
  });

  it('text 키의 fill 감사에는 mode:text가 남는다', async () => {
    const { handlers, audit } = setup();
    const sid = await begin(handlers);
    expect((await handlers.fill(caller, sid, ref, '{{vault:profile.personal.phone}}')).ok).toBe(true);
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ mode: 'text' });
  });

  it('숫자가 아닌 금고 값은 bad_request — 브라우저에 아무것도 안 간다', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.broken}}', undefined, KEYPAD);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('bad_request');
    expect(state.intents).toHaveLength(0);
    const denied = audit.records.find((x) => x.evt === 'policy_denied');
    expect(denied).toMatchObject({ key: 'shop.keypad.broken', rule: 'keypad_digits_only' });
    expect(JSON.stringify(audit.records)).not.toContain('ab-cd');
  });

  it('키패드에 여러 키를 이어붙이면 bad_request — 자릿수 대응이 없다', async () => {
    const { handlers, state } = setup();
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.pin}}{{vault:profile.personal.phone}}', undefined, KEYPAD);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('bad_request');
    expect(state.intents).toHaveLength(0);
  });
});

describe('fill — Test Mode (FWL-035)', () => {
  const PIN = '{{vault:shop.payment.pinnumber}}';

  it('켜져 있으면 grant 검증·소모까지 하고 입력만 건너뛴다 — 응답은 dryRun으로 알리고 감사에는 dry:true (ABR-030)', async () => {
    const { handlers, audit, state } = setup({}, undefined, createMemoryTestMode(true));
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });
    const r = await handlers.fill(caller, sid, ref, PIN, token);
    expect(r).toEqual({ ok: true, filledFrom: 'shop.payment.pinnumber', len: 4, dryRun: true });
    expect(await handlers.vault_list(caller)).toMatchObject({ vaultOpen: true, testMode: true });
    expect(state.filled).toHaveLength(0);
    expect(state.intents.filter((i) => i.kind === 'fill' || i.kind === 'keypad')).toHaveLength(0);
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ key: 'shop.payment.pinnumber', grant: true, dry: true });
    // grant는 소모됐다 — 같은 토큰은 두 번째에 거부
    const second = await handlers.fill(caller, sid, ref, PIN, token);
    if (second.ok) throw new Error('should fail');
    expect(second.error.code).toBe('grant_invalid');
  });

  it('키패드 grant 키는 키패드를 읽기만 한다 — dry 인텐트로 가고, 누르는 인텐트는 없다 (ABR-032)', async () => {
    const { handlers, audit, state } = setup({}, undefined, createMemoryTestMode(true));
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.grantpin}}', token, KEYPAD);
    expect(r).toEqual({ ok: true, filledFrom: 'shop.keypad.grantpin', len: 4, dryRun: true });
    expect(state.intents.filter((i) => i.kind === 'keypad')).toEqual([{ kind: 'keypad', ref, digitSelector: "img.kpd[aria-label='{digit}']", value: '5678', dry: true }]);
    expect(audit.records.find((x) => x.evt === 'fill')).toMatchObject({ mode: 'keypad', dry: true });
    const auto = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.grantpin}}', freshGrant(GRANT_KEY, { session_id: String(sid), txn_id: 'txn-2' }), true);
    expect(auto).toEqual({ ok: true, filledFrom: 'shop.keypad.grantpin', len: 4, dryRun: true });
    expect(state.intents.at(-1)).toEqual({ kind: 'keypad_auto', ref, value: '5678', dry: true });
  });

  it('리허설에서 키패드를 못 읽으면 keypad_unresolved이고 grant는 남는다 — 실결제 전에 판독 실패가 드러난다 (ABR-032)', async () => {
    const { handlers, state } = setup({}, undefined, createMemoryTestMode(true));
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });
    state.failNext('keypad_unresolved');
    const r = await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.grantpin}}', token, true);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('keypad_unresolved');
    expect((await handlers.fill(caller, sid, ref, '{{vault:shop.keypad.grantpin}}', token, true)).ok).toBe(true);
  });

  it('켜져 있어도 grant 없으면 여전히 grant_required, 위조면 grant_invalid', async () => {
    const { handlers } = setup({}, undefined, createMemoryTestMode(true));
    const sid = await begin(handlers);
    const none = await handlers.fill(caller, sid, ref, PIN);
    if (none.ok) throw new Error('should fail');
    expect(none.error.code).toBe('grant_required');
    const forged = await handlers.fill(caller, sid, ref, PIN, freshGrant('wrong-key', { session_id: String(sid) }));
    if (forged.ok) throw new Error('should fail');
    expect(forged.error.code).toBe('grant_invalid');
  });

  it('grant가 필요 없는 키는 Test Mode와 무관하게 채워진다 — 스위치는 결제 키만 덮는다', async () => {
    const { handlers, audit, state } = setup({}, undefined, createMemoryTestMode(true));
    const sid = await begin(handlers);
    expect((await handlers.fill(caller, sid, ref, '{{vault:profile.personal.phone}}')).ok).toBe(true);
    expect(state.filled[0]?.value).toBe('01012345678');
    expect(audit.records.find((x) => x.evt === 'fill')).not.toHaveProperty('dry');
  });

  it('보류한 키는 key_held로 멈춘다 — 아무것도 입력하지 않고, Test Mode가 꺼지면 보류는 듣지 않는다 (FWL-056)', async () => {
    const testMode = createMemoryTestMode(true, ['profile.personal.phone']);
    const { handlers, audit, state } = setup({}, undefined, testMode);
    const sid = await begin(handlers);
    const r = await handlers.fill(caller, sid, ref, '{{vault:profile.personal.phone}}');
    expect(r.ok ? 'filled' : r.error.code).toBe('key_held');
    expect(state.filled).toHaveLength(0);
    expect(audit.records.find((x) => x.evt === 'policy_denied')).toMatchObject({ rule: 'key_held', key: 'profile.personal.phone' });
    testMode.set(false);
    expect((await handlers.fill(caller, sid, ref, '{{vault:profile.personal.phone}}')).ok).toBe(true);
  });

  it('꺼져 있으면 평소대로 입력한다', async () => {
    const { handlers, state } = setup({}, undefined, createMemoryTestMode(false));
    const sid = await begin(handlers);
    const token = freshGrant(GRANT_KEY, { session_id: String(sid) });
    expect((await handlers.fill(caller, sid, ref, PIN, token)).ok).toBe(true);
    expect(state.filled[0]?.value).toBe('1234');
  });
});

describe('세션 이어받기 (FWL-008)', () => {
  it('session_list — 자기 세션만, 타겟 origin·남은 TTL이 보인다', async () => {
    const { handlers } = setup();
    const sid = await begin(handlers);
    await handlers.navigate(caller, sid, 'https://shop.com/cart');

    const mine = await handlers.session_list(caller, { agent: AGENT });
    if (!mine.ok) throw new Error('should succeed');
    expect(mine.sessions).toHaveLength(1);
    expect(mine.sessions[0]).toMatchObject({ sessionId: sid, origin: 'https://shop.com', kind: 'browser' });
    expect(mine.sessions[0]!.ttlRemainingMs).toBeGreaterThan(0);

    const others = await handlers.session_list({ client: 'other-device' }, { agent: AGENT });
    if (!others.ok) throw new Error('should succeed');
    expect(others.sessions).toHaveLength(0);
  });

  it('session_status — 현재 URL·페이지 수·스냅샷 세대까지 준다', async () => {
    const { handlers } = setup();
    const sid = await begin(handlers);
    const r = await handlers.session_status(caller, sid);
    if (!r.ok) throw new Error('should succeed');
    expect(r).toMatchObject({ sessionId: sid, url: 'https://shop.com/checkout', pages: [{ index: 0, url: 'https://shop.com/checkout', current: true }], snapshotGen: 1 });
  });

  it('session_status — 다른 클라이언트 세션은 session_not_found', async () => {
    const { handlers } = setup();
    const sid = await begin(handlers);
    const r = await handlers.session_status({ client: 'other-device' }, sid);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('session_not_found');
  });
});

describe('세션 TTL', () => {
  it('sweep_expired — 만료 세션의 브라우저를 닫고 session_end(ttl)를 남긴다; 접근할 때마다 TTL이 연장된다', async () => {
    let t = 1_000_000;
    const { handlers, audit, state } = setup({}, () => t);
    const sid = await begin(handlers);
    t += 50_000;
    expect((await handlers.page_tree(caller, sid)).ok).toBe(true); // 접근 → 연장
    t += 50_000; // 최초 발급 기준으론 만료, 연장 기준으론 아직
    await handlers.sweep_expired();
    expect(state.closed).toHaveLength(0);
    t += 60_000;
    await handlers.sweep_expired();
    expect(state.closed).toEqual([sid]);
    expect(audit.records.find((x) => x.evt === 'session_end')).toMatchObject({ sid, origin: 'https://shop.com', reason: 'ttl' });
    expect((await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' })).ok).toBe(true); // 리스도 풀렸다
  });

  it('wait의 timeoutMs는 1ms~30s로 묶인다 — 0은 Playwright에서 무제한이다', async () => {
    const { handlers, state } = setup();
    const sid = await begin(handlers);
    await handlers.wait(caller, sid, ref, 0);
    await handlers.wait(caller, sid, ref, 999_999);
    const waits = state.intents.filter((i) => i.kind === 'wait').map((i) => (i as { timeoutMs: number }).timeoutMs);
    expect(waits).toEqual([1, 30_000]);
  });
});

describe('로그인 쿠키 재저장 (FWL-026)', () => {
  it('session_end은 loggedIn=true일 때만 persist — false·생략은 저장하지 않는다', async () => {
    const { handlers, audit, state } = setup();
    const a = await begin(handlers);
    await handlers.session_end(caller, a, true);
    const b = await begin(handlers);
    await handlers.session_end(caller, b, false);
    const c = await begin(handlers);
    await handlers.session_end(caller, c);
    expect(state.closeCalls).toEqual([
      { id: a, persist: true },
      { id: b, persist: false },
      { id: c, persist: false },
    ]);
    // 감사에는 불리언 또는 null만 남는다
    expect(audit.records.filter((x) => x.evt === 'session_end').map((x) => x.loggedIn)).toEqual([true, false, null]);
  });

  it('sweep_expired로 닫히는 세션은 persist하지 않는다 — 단언 없는 종료다', async () => {
    let t = 1_000_000;
    const { handlers, state } = setup({}, () => t);
    const sid = await begin(handlers);
    t += 120_000;
    await handlers.sweep_expired();
    expect(state.closeCalls).toEqual([{ id: sid, persist: false }]);
  });
});

describe('세션 경계', () => {
  it('다른 클라이언트의 세션 id로는 접근할 수 없다', async () => {
    const { handlers } = setup();
    const sid = await begin(handlers);
    const r = await handlers.page_tree({ client: 'other-device' }, sid);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('session_not_found');
  });

});

describe('세션 = origin 하나 (FWL-017)', () => {
  it('같은 에이전트의 두 번째 begin은 이전 세션을 닫고 이어받는다 — session_end reason replaced (FWL-036)', async () => {
    const { target, closed } = fakeTarget();
    const audit = createMemoryAudit();
    const handlers = createHandlers({
      vaults: fakeVaults(), sessions: createSessionStore({ ttlMs: 60_000 }), targets: new Map([['browser', target]]), audit,
    });
    const first = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' });
    if (!first.ok) throw new Error('first begin failed');
    const second = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' });
    expect(second.ok).toBe(true);
    expect(closed).toContain(first.sessionId);
    const end = audit.records.find((r) => r.evt === 'session_end' && r.sid === first.sessionId);
    expect(end?.['reason']).toBe('replaced');
    expect((await handlers.session_status(caller, first.sessionId as SessionId)).ok).toBe(false);
    // 같은 계정의 다른 에이전트는 여전히 막힌다
    const other = await handlers.session_begin(caller, { agent: 'laptop', origin: 'https://shop.com' });
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error.code).toBe('lease_conflict');
  });

  it('begin이 리스를 잡는다 — 같은 계정 다른 에이전트의 두 번째 begin은 lease_conflict, end 후 재획득', async () => {
    const { handlers, audit } = setup();
    const a = await begin(handlers);
    const r = await handlers.session_begin(caller, { agent: 'laptop', origin: 'https://shop.com' });
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('lease_conflict');
    expect(audit.records.find((x) => x.evt === 'session_begin')).toMatchObject({ origin: 'https://shop.com', kind: 'browser', agent: AGENT });
    await handlers.session_end(caller, a);
    expect((await handlers.session_begin(caller, { agent: 'laptop', origin: 'https://shop.com' })).ok).toBe(true);
  });

  it('다른 계정은 같은 origin에 따로 세션을 연다 — 컨텍스트가 계정마다 따로다 (ABR-019)', async () => {
    const { handlers, state } = setup();
    const a = await begin(handlers);
    const b = await handlers.session_begin({ client: 'other-account' }, { agent: AGENT, origin: 'https://shop.com' });
    if (!b.ok) throw new Error('other account begin failed');
    expect(b.sessionId).not.toBe(a);
    expect(state.opened).toEqual([
      expect.objectContaining({ origin: 'https://shop.com', client: 'frony' }),
      expect.objectContaining({ origin: 'https://shop.com', client: 'other-account' }),
    ]);
    // 서로의 세션은 보이지도 닫히지도 않는다
    expect((await handlers.session_end({ client: 'other-account' }, a)).ok).toBe(false);
    expect((await handlers.session_status(caller, a)).ok).toBe(true);
  });

  it('머신의 여유가 없으면 session_limit — 재시도할 수 있고 세션도 브라우저도 만들지 않는다', async () => {
    const { target, opened } = fakeTarget();
    const handlers = createHandlers({
      vaults: fakeVaults(), sessions: createSessionStore({ ttlMs: 60_000 }), targets: new Map([['browser', target]]), audit: createMemoryAudit(),
      hasRoom: () => false,
    });
    const r = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' });
    if (r.ok) throw new Error('should fail');
    expect(r.error).toMatchObject({ code: 'session_limit', retriable: true });
    expect(opened).toEqual([]);
    expect(await handlers.session_list(caller, { agent: AGENT })).toEqual({ ok: true, sessions: [] });
  });

  it('origin이 없거나 정확한 origin이 아니면 bad_request', async () => {
    const { handlers } = setup();
    for (const origin of [undefined, '', 'shop.com', 'https://shop.com/cart', 'ftp://shop.com']) {
      const r = await handlers.session_begin(caller, { agent: AGENT, origin: origin as string });
      if (r.ok) throw new Error(`should fail: ${origin}`);
      expect(r.error.code).toBe('bad_request');
    }
  });

  it('IP 리터럴 origin은 정확히 같아야 한다 — baseDomain이 IP를 접어 다른 IP를 같은 사이트로 보지 않게', async () => {
    const { handlers } = setup();
    const sid = await begin(handlers, 'http://127.0.0.1:8080');
    expect((await handlers.navigate(caller, sid, 'http://127.0.0.1:8080/cart')).ok).toBe(true);
    expect((await handlers.navigate(caller, sid, 'http://10.0.0.1:8080/')).ok).toBe(false);
    expect((await handlers.navigate(caller, sid, 'http://127.0.0.1:9420/')).ok).toBe(false);
  });

  it('navigate는 세션의 사이트 안에서만 — 서브도메인은 되고, 다른 사이트는 origin_not_permitted + policy_denied 감사 (FWL-069)', async () => {
    const { handlers, audit } = setup();
    const sid = await begin(handlers);
    expect((await handlers.navigate(caller, sid, 'https://shop.com/cart')).ok).toBe(true);
    expect((await handlers.navigate(caller, sid, 'https://product.shop.com/item/1')).ok).toBe(true); // 같은 사이트의 다른 서브도메인
    expect((await handlers.navigate(caller, sid, 'http://shop.com/')).ok).toBe(false); // 스킴이 다르면 다른 사이트다
    expect((await handlers.navigate(caller, sid, 'https://shop.com:8443/')).ok).toBe(false); // 포트가 다르면 다른 서비스다
    const r = await handlers.navigate(caller, sid, 'https://other.com/');
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('origin_not_permitted');
    expect(audit.records.some((x) => x.evt === 'policy_denied' && x.rule === 'session_origin')).toBe(true);
  });

  it('요청한 kind의 타겟으로 라우팅된다 — 브라우저 타겟은 건드리지 않는다 (FWL-037)', async () => {
    const browser = fakeTarget();
    const stub = fakeTarget({ url: 'https://stub.example/' });
    const handlers = createHandlers({
      vaults: fakeVaults(),
      sessions: createSessionStore({ ttlMs: 60_000 }),
      targets: new Map([['browser', browser.target], ['stub', stub.target]]),
      audit: createMemoryAudit(),
    });
    const r = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://stub.example', kind: 'stub' });
    if (!r.ok) throw new Error(r.error.code);
    expect(stub.opened[0]).toEqual({ origin: 'https://stub.example', client: 'frony', kind: 'stub' });
    expect(browser.opened).toHaveLength(0);
    const sid = r.sessionId as SessionId;
    expect((await handlers.page_tree(caller, sid)).ok).toBe(true);
    expect((await handlers.click(caller, sid, '1:e1' as Ref)).ok).toBe(true);
    expect(browser.intents).toHaveLength(0);
    expect(stub.intents.length).toBeGreaterThan(0);
    expect(await handlers.session_status(caller, sid)).toMatchObject({ kind: 'stub', origin: 'https://stub.example' });
    expect((await handlers.session_status(caller, sid)) as object).not.toHaveProperty('browser');
  });

  it('등록되지 않은 kind로 session_begin하면 bad_request (FWL-037)', async () => {
    const { handlers } = setup();
    const r = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://stub.example', kind: 'stub' });
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('bad_request');
  });

  it('browser 타겟이 없으면 기동을 거부한다', () => {
    expect(() => createHandlers({
      vaults: fakeVaults(),
      sessions: createSessionStore({ ttlMs: 60_000 }),
      targets: new Map(),
      audit: createMemoryAudit(),
    })).toThrow(/kind "browser"/);
  });
});

describe('에이전트 소유 (ABR-014) — 한 클라이언트를 여러 에이전트가 나눠 쓴다', () => {
  it('agent가 없거나 비었거나 65자면 bad_request — session_begin도 session_list도', async () => {
    const { handlers } = setup();
    for (const agent of [undefined, '', '   ', 'a'.repeat(65)]) {
      const b = await handlers.session_begin(caller, { origin: 'https://shop.com', agent: agent as string });
      if (b.ok) throw new Error(`begin should fail: ${agent}`);
      expect(b.error).toMatchObject({ code: 'bad_request', message: 'agent must be a name of 1 to 64 characters' });
      const l = await handlers.session_list(caller, { agent: agent as string });
      if (l.ok) throw new Error(`list should fail: ${agent}`);
      expect(l.error.code).toBe('bad_request');
    }
    expect((await handlers.session_begin(caller, { origin: 'https://shop.com', agent: 'a'.repeat(64) })).ok).toBe(true);
  });

  it('열린 세션이 있는 에이전트가 다른 origin에 begin하면 agent_session_open — 열린 origin과 sessionId를 알린다', async () => {
    const { handlers } = setup();
    const sid = await begin(handlers);
    const r = await handlers.session_begin(caller, { origin: 'https://other.com', agent: AGENT });
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('agent_session_open');
    expect(r.error.retriable).toBe(false);
    expect(r.error.message).toContain('https://shop.com');
    expect(r.error.message).toContain(sid);
  });

  it('다른 에이전트가 쥔 origin은 lease_conflict — 메시지가 쥔 에이전트를 부른다', async () => {
    const { handlers } = setup();
    await begin(handlers);
    const r = await handlers.session_begin(caller, { origin: 'https://shop.com', agent: 'laptop' });
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('lease_conflict');
    expect(r.error.message).toBe('origin held by agent "groceries"');
  });

  it('거절된 begin도 감사에 남는다 — 응답 유실과 거절을 가를 수 있게 (ABR-031)', async () => {
    const { handlers, audit } = setup();
    await begin(handlers);
    await handlers.session_begin(caller, { origin: 'https://other.com', agent: AGENT });
    await handlers.session_begin(caller, { origin: 'https://shop.com', agent: 'laptop' });
    const refused = audit.records.filter((x) => x.evt === 'action_failed' && x.kind === 'session_begin');
    expect(refused).toMatchObject([
      { sid: null, origin: 'https://other.com', code: 'agent_session_open', agent: AGENT },
      { sid: null, origin: 'https://shop.com', code: 'lease_conflict', agent: 'laptop' },
    ]);
  });

  it('session_list는 이름을 댄 에이전트의 세션만 돌려준다', async () => {
    const { handlers } = setup();
    const mine = await begin(handlers);
    const theirs = await handlers.session_begin(caller, { origin: 'https://other.com', agent: 'laptop' });
    if (!theirs.ok) throw new Error('other agent begin failed');
    const list = await handlers.session_list(caller, { agent: AGENT });
    if (!list.ok) throw new Error('should succeed');
    expect(list.sessions.map((x) => x.sessionId)).toEqual([mine]);
  });

  it('session_begin 감사에는 agent가 남고 profile은 없다 — 앞뒤 공백은 걷힌다', async () => {
    const { handlers, audit } = setup();
    expect((await handlers.session_begin(caller, { origin: 'https://shop.com', agent: '  groceries  ' })).ok).toBe(true);
    const log = audit.records.find((x) => x.evt === 'session_begin');
    expect(log).toMatchObject({ agent: 'groceries', kind: 'browser' });
    expect(log).not.toHaveProperty('profile');
  });
});

describe('저장 로그인 힌트 (FWL-046) — 서버는 주입 여부만 알리고 로그인 판단은 에이전트가 한다', () => {
  function setup(over: FakeTargetOptions = {}) {
    const state = fakeTarget({ url: 'https://shop.com/', ...over });
    const audit = createMemoryAudit();
    const handlers = createHandlers({
      vaults: fakeVaults(),
      sessions: createSessionStore({ ttlMs: 60_000 }),
      targets: new Map([['browser', state.target]]),
      audit,
    });
    return { handlers, audit, state };
  }

  async function sessionCount(handlers: ReturnType<typeof createHandlers>): Promise<number> {
    const list = await handlers.session_list(caller, { agent: AGENT });
    return list.ok ? list.sessions.length : -1;
  }

  it('저장 컨텍스트를 주입했으면 storedLogin:true — begin에서 페이지로 이동하지 않는다', async () => {
    const { handlers, state } = setup({ storedLogin: true });
    const r = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' });
    if (!r.ok) throw new Error('should open');
    expect(r.storedLogin).toBe(true);
    expect(state.visited).toEqual([]);
  });

  it('저장 컨텍스트가 없으면 storedLogin:false — 세션은 열린다', async () => {
    const { handlers, state } = setup();
    const r = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' });
    if (!r.ok) throw new Error('should open');
    expect(r.storedLogin).toBe(false);
    expect(state.closed).toEqual([]);
    expect(await sessionCount(handlers)).toBe(1);
  });
});

describe('감사 로그로 세션 재구성 (FWL-030)', () => {
  it('실패한 click은 action_failed로 남는다 — 코드와 ref만', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    state.failNext('element_not_actionable');
    const r = await handlers.click(caller, sid, ref);
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('element_not_actionable');
    expect(audit.records.find((x) => x.evt === 'action_failed')).toMatchObject({
      sid,
      kind: 'click',
      ref: '1:e1',
      code: 'element_not_actionable',
    });
    expect(audit.records.some((x) => x.evt === 'click')).toBe(false); // 성공 이벤트는 없다
  });

  it('실패한 navigate도 남는다 — 어디서 멈췄는지가 보여야 한다', async () => {
    const { handlers, audit, state } = setup();
    const sid = await begin(handlers);
    state.failNext('navigation_failed');
    const r = await handlers.navigate(caller, sid, 'https://shop.com/cart');
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('navigation_failed');
    expect(audit.records.find((x) => x.evt === 'action_failed')).toMatchObject({
      kind: 'navigate',
      code: 'navigation_failed',
      origin: 'https://shop.com',
    });
  });

  it('세션 시작 실패도 남는다 — 원인 분류까지, 응답에는 원인이 안 나간다 (FWL-063)', async () => {
    const { handlers, audit } = setup({ openError: new TargetError('browser_unavailable', 'not_installed') });
    const r = await handlers.session_begin(caller, { agent: AGENT, origin: 'https://shop.com' });
    if (r.ok) throw new Error('should fail');
    expect(r.error.code).toBe('browser_unavailable');
    expect(r.error.message).toBe('browser_unavailable'); // 호스트 사정은 호출자에게 알리지 않는다
    const log = audit.records.find((x) => x.evt === 'action_failed' && (x as { kind?: string }).kind === 'session_begin');
    expect(log).toMatchObject({
      code: 'browser_unavailable',
      reason: 'not_installed', // 운영자는 이걸 보고 Chrome을 설치할지 디스플레이를 붙일지 안다
      origin: 'https://shop.com',
    });
    expect(log).not.toHaveProperty('profile');
  });

  it('page_tree는 세대와 페이지 수를 남긴다 — 트리 본문은 남기지 않는다', async () => {
    const { handlers, audit } = setup({ tree: '- textbox "비밀번호" [ref=1:e1]' });
    const sid = await begin(handlers);
    expect((await handlers.page_tree(caller, sid)).ok).toBe(true);
    const log = audit.records.find((x) => x.evt === 'page_tree');
    expect(log).toMatchObject({ sid, generation: 1, pages: 1 });
    expect(JSON.stringify(log)).not.toContain('비밀번호'); // 규칙 5
  });

  it('성공한 click 감사에는 누른 요소의 role이 실린다', async () => {
    const { handlers, audit } = setup();
    const sid = await begin(handlers);
    expect((await handlers.click(caller, sid, ref)).ok).toBe(true);
    expect(audit.records.find((x) => x.evt === 'click')).toMatchObject({ ref: '1:e1', role: 'button' });
  });

  it('wait도 감사에 남는다 — ref와 실제로 적용된 timeoutMs', async () => {
    const { handlers, audit } = setup();
    const sid = await begin(handlers);
    await handlers.wait(caller, sid, ref, 0);
    expect(audit.records.find((x) => x.evt === 'wait')).toMatchObject({ ref: '1:e1', timeoutMs: 1 });
  });
});

describe('vault_list', () => {
  it('이름·타입·grant·사이트만 싣는다 — 값도 길이도 없다', async () => {
    const { handlers } = setup();
    const r = await handlers.vault_list(caller);
    if (!r.ok) throw new Error('vault_list failed');
    // 카드번호는 값도 길이도 나가지 않는다 — 여기가 뚫리면 프로젝트 전체가 무의미하다
    expect(r.keys.find((k) => k.name === 'card.personal.number')).toEqual({ name: 'card.personal.number', type: 'card', grant: false, site: null });
    expect(r.keys.find((k) => k.name === 'shop.payment.pinnumber')).toEqual({ name: 'shop.payment.pinnumber', type: 'text', grant: true, site: 'https://shop.com' });
    expect(r.keys.find((k) => k.name === 'other.login.password')?.site).toBe('https://other.com');
    for (const k of r.keys) expect(Object.keys(k).sort()).toEqual(['grant', 'name', 'site', 'type']);
    expect(JSON.stringify(r)).not.toContain('1234567812345678');
    // grant: false를 '허용 안 됨'으로 읽고 로그인을 건너뛴 에이전트가 있었다 — 답이 직접 말한다 (ABR-048)
    expect(r.next).toContain('grant is not a permission');
  });

  it('금고는 호출 계정의 것만 보인다 — 금고가 없는 계정은 vaultOpen false, 키 없음 (ABR-019)', async () => {
    const { handlers } = setup();
    const mine = await handlers.vault_list(caller);
    if (!mine.ok) throw new Error('vault_list failed');
    expect(mine.vaultOpen).toBe(true);
    const other = await handlers.vault_list({ client: 'other-account' });
    expect(other).toEqual({ ok: true, vaultOpen: false, testMode: false, keys: [], next: expect.stringContaining('No vault is open') });
  });
});

describe('stored_login_clear (ABR-019)', () => {
  it('호출 계정과 origin으로 지우고, 지웠는지를 돌려주며 감사에 남긴다', async () => {
    const calls: Array<[string, string]> = [];
    const audit = createMemoryAudit();
    const handlers = createHandlers({
      vaults: fakeVaults(), sessions: createSessionStore({ ttlMs: 60_000 }), targets: new Map([['browser', fakeTarget().target]]), audit,
      clearStoredLogin: (client, origin) => {
        calls.push([client, origin]);
        return true;
      },
    });
    expect(await handlers.stored_login_clear(caller, 'https://shop.com')).toEqual({ ok: true, cleared: true });
    expect(calls).toEqual([['frony', 'https://shop.com']]);
    expect(audit.records.find((r) => r.evt === 'stored_login_clear')).toMatchObject({ client: 'frony', origin: 'https://shop.com', cleared: true });
  });

  it('정확한 origin이 아니면 bad_request — 아무것도 지우지 않는다', async () => {
    let called = false;
    const handlers = createHandlers({
      vaults: fakeVaults(), sessions: createSessionStore({ ttlMs: 60_000 }), targets: new Map([['browser', fakeTarget().target]]), audit: createMemoryAudit(),
      clearStoredLogin: () => (called = true),
    });
    for (const bad of ['https://shop.com/login', 'shop.com', 'file:///c:/x']) {
      const r = await handlers.stored_login_clear(caller, bad);
      expect(r.ok ? null : r.error.code).toBe('bad_request');
    }
    expect(called).toBe(false);
  });
});

describe('브라우저 기본 대화상자 (ABR-036)', () => {
  const CONFIRM = { type: 'confirm', message: '선택한 상품을 삭제하시겠습니까?', answer: 'dismissed' } as const;

  it('click은 acceptDialog를 어댑터에 넘기고, 서버가 답한 창을 응답에 싣는다 — 감사에는 종류와 답만', async () => {
    const { handlers, audit, state } = setup({ dialogs: [CONFIRM] });
    const sid = await begin(handlers);
    const r = await handlers.click(caller, sid, ref, true);
    expect(state.intents.at(-1)).toEqual({ kind: 'click', ref, acceptDialog: true });
    expect(r).toEqual({ ok: true, url: 'https://shop.com/checkout', dialogs: [CONFIRM] });
    const logged = audit.records.filter((x) => x.evt === 'dialog');
    expect(logged).toEqual([expect.objectContaining({ type: 'confirm', answer: 'dismissed' })]);
    expect(JSON.stringify(logged)).not.toContain('삭제하시겠습니까'); // 문구는 사이트 글이다 — 감사에는 싣지 않는다 (규칙 5)
    // 한 번 알린 창은 다음 응답에 다시 나오지 않는다
    expect(await handlers.click(caller, sid, ref)).toEqual({ ok: true, url: 'https://shop.com/checkout' });
    expect(state.intents.at(-1)).toEqual({ kind: 'click', ref });
  });

  it('호출 사이에 뜬 창은 다음 page_tree가 알린다', async () => {
    const { handlers } = setup({ dialogs: [{ ...CONFIRM, type: 'alert', message: '최소 주문금액은 15,000원입니다' }] });
    const sid = await begin(handlers);
    const r = await handlers.page_tree(caller, sid);
    expect(r).toMatchObject({ ok: true, dialogs: [{ type: 'alert', message: '최소 주문금액은 15,000원입니다', answer: 'dismissed' }] });
  });
});
