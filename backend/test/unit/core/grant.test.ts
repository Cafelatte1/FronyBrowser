/**
 * pay grant 검증 (FWL-022, 규칙 13).
 *
 * 이 파일이 지키는 것: 위조·재사용·만료·세션 도용이 전부 거부되는가.
 * 하나라도 통과하면 "돌이킬 수 없는 행위의 열쇠"가 grant 없이 열린다.
 */

import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { markGrantUsed, verifyPayGrant } from '@autoro/core';
import type { PayGrantPayload } from '@autoro/core';
import { signPayGrant } from '../../helpers/fakes.js';

const KEY = 'shared-secret-between-shopping-and-browser';
const SID = 'sess-abc';
const NOW = 1_800_000_000_000; // ms

function payload(over: Partial<PayGrantPayload> = {}): PayGrantPayload {
  const iat = Math.floor(NOW / 1000);
  return { v: 1, txn_id: 'txn-1', session_id: SID, iat, exp: iat + 300, ...over };
}

function ctx(over: { sessionId?: string; nowMs?: number; used?: Set<string> } = {}) {
  return { sessionId: over.sessionId ?? SID, nowMs: over.nowMs ?? NOW, used: over.used ?? new Set<string>() };
}

describe('verifyPayGrant', () => {
  it('유효한 토큰은 통과하고 payload를 그대로 돌려준다', () => {
    const p = payload();
    const r = verifyPayGrant(signPayGrant(p, KEY), KEY, ctx());
    expect(r).toEqual({ ok: true, payload: p });
  });

  it('1회용 — markGrantUsed로 표시한 토큰은 reused', () => {
    const token = signPayGrant(payload(), KEY);
    const c = ctx();
    expect(verifyPayGrant(token, KEY, c).ok).toBe(true);
    markGrantUsed(c.used, token);
    expect(verifyPayGrant(token, KEY, c)).toEqual({ ok: false, reason: 'reused' });
  });

  it('검증만으로는 태우지 않는다 — 실패한 행위가 grant를 날리면 안 된다 (FWL-033)', () => {
    const token = signPayGrant(payload(), KEY);
    const c = ctx();
    expect(verifyPayGrant(token, KEY, c).ok).toBe(true);
    expect(c.used.size).toBe(0);
    expect(verifyPayGrant(token, KEY, c).ok).toBe(true);
  });

  it('payload를 건드리면 bad_signature — 금액·세션을 바꿔치기할 수 없다', () => {
    const token = signPayGrant(payload(), KEY);
    const [, , sig] = token.split('.') as [string, string, string];
    const forged = Buffer.from(JSON.stringify(payload({ exp: 9_999_999_999 })), 'utf8').toString('base64url');
    expect(verifyPayGrant(`pg1.${forged}.${sig}`, KEY, ctx())).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('서명을 건드리면 bad_signature — 길이가 달라도 던지지 않는다', () => {
    const [, seg, sig] = signPayGrant(payload(), KEY).split('.') as [string, string, string];
    expect(verifyPayGrant(`pg1.${seg}.${sig.slice(0, -1)}A`, KEY, ctx())).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyPayGrant(`pg1.${seg}.AAAA`, KEY, ctx())).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyPayGrant(`pg1.${seg}.`, KEY, ctx())).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('다른 키로 서명된 토큰은 bad_signature', () => {
    const token = signPayGrant(payload(), 'another-secret');
    expect(verifyPayGrant(token, KEY, ctx())).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('exp가 지났으면 expired — 경계(exp == now)도 거부한다', () => {
    const p = payload();
    const token = signPayGrant(p, KEY);
    expect(verifyPayGrant(token, KEY, ctx({ nowMs: p.exp * 1000 }))).toEqual({ ok: false, reason: 'expired' });
    expect(verifyPayGrant(token, KEY, ctx({ nowMs: p.exp * 1000 - 1 })).ok).toBe(true);
  });

  it('다른 세션에서 재생하면 session_mismatch', () => {
    const token = signPayGrant(payload(), KEY);
    expect(verifyPayGrant(token, KEY, ctx({ sessionId: 'sess-other' }))).toEqual({
      ok: false,
      reason: 'session_mismatch',
    });
  });

  it('모르는 필드는 무시한다 — 발급자가 자기 감사용 값을 실어도 계약은 깨지지 않는다 (FWL-072)', () => {
    const seg = Buffer.from(JSON.stringify({ ...payload(), max_total: 23400, note: 'issuer-only' }), 'utf8').toString('base64url');
    const sig = createHmac('sha256', KEY).update(seg, 'ascii').digest('base64url');
    expect(verifyPayGrant(`pg1.${seg}.${sig}`, KEY, ctx()).ok).toBe(true);
  });

  it('형식이 아니면 malformed — 서명이 맞아도 payload가 계약을 안 지키면 거부', () => {
    for (const junk of ['', 'garbage', 'pg1.only-two', 'pg1.a.b.c', 'pg2.a.b']) {
      expect(verifyPayGrant(junk, KEY, ctx()), junk).toEqual({ ok: false, reason: 'malformed' });
    }
    // 서명은 유효하지만 본문이 계약 위반인 것들
    for (const bad of [
      'not json',
      JSON.stringify({ v: 2, txn_id: 't', session_id: SID, iat: 1, exp: 9_999_999_999 }),
      JSON.stringify({ v: 1, session_id: SID, iat: 1, exp: 9_999_999_999 }),
      JSON.stringify({ v: 1, txn_id: 't', session_id: SID, iat: 1.5, exp: 9_999_999_999 }),
      JSON.stringify([1, 2, 3]),
    ]) {
      const seg = Buffer.from(bad, 'utf8').toString('base64url');
      const sig = createHmac('sha256', KEY).update(seg, 'ascii').digest('base64url');
      expect(verifyPayGrant(`pg1.${seg}.${sig}`, KEY, ctx()), bad).toEqual({ ok: false, reason: 'malformed' });
    }
  });

  describe('철자를 바꾼 토큰 (ABR-045)', () => {
    const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    /** 같은 서명 바이트로 디코딩되는 다른 철자들 — Node의 base64url 디코더가 전부 받아들인다 */
    function respellings(token: string): Array<[string, string]> {
      const [, seg, sig] = token.split('.') as [string, string, string];
      const last = sig.at(-1) as string;
      // 32바이트 서명의 43번째 글자는 아래 2비트가 남는다 — 그 비트만 바꾼 글자
      const trailing = `${sig.slice(0, -1)}${B64URL[B64URL.indexOf(last) ^ 1]}`;
      return [
        ['패딩', `pg1.${seg}.${sig}=`],
        ['남는 비트', `pg1.${seg}.${trailing}`],
        ['공백', `pg1.${seg}.${sig.slice(0, 10)} ${sig.slice(10)}`],
        ['줄바꿈', `pg1.${seg}.${sig}\n`],
      ];
    }

    it('쓴 grant는 패딩·남는 비트·공백으로 다시 적어도 통과하지 않는다', () => {
      const token = signPayGrant(payload(), KEY);
      const c = ctx();
      expect(verifyPayGrant(token, KEY, c).ok).toBe(true);
      markGrantUsed(c.used, token);
      const sig = Buffer.from(token.split('.')[2] as string, 'base64url');
      for (const [label, variant] of respellings(token)) {
        // 전제: 같은 서명 바이트다 — 아니면 이 테스트는 bad_signature를 보고 있을 뿐이다
        expect(Buffer.from(variant.split('.')[2] as string, 'base64url').equals(sig), label).toBe(true);
        expect(verifyPayGrant(variant, KEY, c), label).toEqual({ ok: false, reason: 'malformed' });
      }
      expect(verifyPayGrant(token, KEY, c)).toEqual({ ok: false, reason: 'reused' });
    });

    it('정규형이 아닌 토큰은 쓰기 전에도 malformed — payload 세그먼트도 마찬가지다', () => {
      const token = signPayGrant(payload(), KEY);
      for (const [label, variant] of respellings(token)) {
        expect(verifyPayGrant(variant, KEY, ctx()), label).toEqual({ ok: false, reason: 'malformed' });
      }
      const [, seg, sig] = token.split('.') as [string, string, string];
      expect(verifyPayGrant(`pg1. ${seg}.${sig}`, KEY, ctx())).toEqual({ ok: false, reason: 'malformed' });
    });

    it('1회용은 서명 바이트로 기록한다 — 다른 철자로 표시해도 정규형 토큰이 reused가 된다', () => {
      const token = signPayGrant(payload(), KEY);
      const c = ctx();
      markGrantUsed(c.used, (respellings(token)[0] as [string, string])[1]);
      expect(verifyPayGrant(token, KEY, c)).toEqual({ ok: false, reason: 'reused' });
    });

    it('정규형 토큰은 한 번 통과하고, 새로 발급한 grant는 그대로 통과한다', () => {
      const c = ctx();
      const token = signPayGrant(payload(), KEY);
      expect(verifyPayGrant(token, KEY, c).ok).toBe(true);
      markGrantUsed(c.used, token);
      expect(verifyPayGrant(token, KEY, c)).toEqual({ ok: false, reason: 'reused' });
      expect(verifyPayGrant(signPayGrant(payload({ txn_id: 'txn-2' }), KEY), KEY, c).ok).toBe(true);
    });
  });

  it('거부된 토큰은 used에 쌓이지 않는다 — 유효해지면 한 번은 쓸 수 있어야 한다', () => {
    const used = new Set<string>();
    const p = payload();
    const token = signPayGrant(p, KEY);
    expect(verifyPayGrant(token, KEY, ctx({ sessionId: 'sess-other', used })).ok).toBe(false);
    expect(used.size).toBe(0);
    expect(verifyPayGrant(token, KEY, ctx({ used })).ok).toBe(true);
  });
});
