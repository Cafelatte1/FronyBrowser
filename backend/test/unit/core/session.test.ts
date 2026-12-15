/**
 * 세션 발급·origin 배타 리스·TTL (5절, 8.5). 판정은 계정(client) 안에서만 한다 (ABR-019).
 */

import { describe, expect, it } from 'vitest';
import { createSessionStore } from '@autoro/core';

function store(opts: { ttlMs?: number; now?: () => number } = {}) {
  return createSessionStore({ ttlMs: opts.ttlMs ?? 60_000, ...(opts.now ? { now: opts.now } : {}) });
}

const HL = { kind: 'browser' } as const;
const SHOP = 'https://shop.com';
const OTHER = 'https://other.com';
const A = 'account-a';
const B = 'account-b';
const as = (agent: string, origin: string) => ({ origin, agent });

describe('session store', () => {
  it('서버가 불투명 id를 발급한다 (규칙 8)', () => {
    const s = store();
    const r = s.begin(A, as('groceries', SHOP), HL);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.session.id).toMatch(/^s_[0-9a-f]{32}$/);
      expect(s.get(r.session.id)).toMatchObject({ client: A, origin: SHOP, agent: 'groceries', kind: 'browser', profile: { kind: 'browser' } });
    }
  });

  describe('에이전트 소유 (ABR-014) — 한 계정을 여러 에이전트가 나눠 쓴다', () => {
    it('같은 에이전트 + 같은 origin → 이어받는다 — 이전 세션은 사라지고 replaced로 돌아온다 (FWL-036)', () => {
      const s = store();
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      const again = s.begin(A, as('groceries', SHOP), HL);
      if (!again.ok) throw new Error('takeover failed');
      expect(again.replaced?.id).toBe(a.session.id);
      expect(again.session.id).not.toBe(a.session.id);
      expect(s.get(a.session.id)).toBeUndefined();
      expect(s.get(again.session.id)).toBeDefined();
    });

    it('같은 에이전트 + 다른 origin → agent_session_open, 열린 세션을 돌려준다', () => {
      const s = store();
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      const r = s.begin(A, as('groceries', OTHER), HL);
      if (r.ok || r.code !== 'agent_session_open') throw new Error('expected agent_session_open');
      expect(r.open.id).toBe(a.session.id);
      expect(r.open.origin).toBe(SHOP);
      expect(s.get(a.session.id)).toBeDefined(); // 거절만 한다 — 열린 세션은 닫지 않는다
    });

    it('다른 에이전트 + 같은 origin → lease_conflict, 점유 세션을 돌려준다', () => {
      const s = store();
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      const r = s.begin(A, as('laptop', SHOP), HL);
      if (r.ok || r.code !== 'lease_conflict') throw new Error('expected lease_conflict');
      expect(r.holder.id).toBe(a.session.id);
      expect(r.holder.agent).toBe('groceries');
      expect(s.get(a.session.id)).toBeDefined();
    });

    it('두 에이전트가 두 origin에 → 둘 다 열린다', () => {
      const s = store();
      expect(s.begin(A, as('groceries', SHOP), HL).ok).toBe(true);
      expect(s.begin(A, as('laptop', OTHER), HL).ok).toBe(true);
    });

    it('end 뒤에는 같은 에이전트가 다른 origin에 begin할 수 있다', () => {
      const s = store();
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      s.end(a.session.id, 'normal');
      expect(s.begin(A, as('groceries', OTHER), HL).ok).toBe(true);
    });
  });

  describe('계정 경계 (ABR-019) — 계정마다 컨텍스트가 따로라 서로의 리스를 보지 않는다', () => {
    it('다른 계정의 같은 에이전트 이름 + 같은 origin → 둘 다 열리고 서로를 이어받지 않는다', () => {
      const s = store();
      const a = s.begin(A, as('groceries', SHOP), HL);
      const b = s.begin(B, as('groceries', SHOP), HL);
      if (!a.ok || !b.ok) throw new Error('begin failed');
      expect(b.replaced).toBeUndefined();
      expect(s.get(a.session.id)).toBeDefined();
    });

    it('다른 계정의 세션은 agent_session_open도 lease_conflict도 만들지 않는다', () => {
      const s = store();
      expect(s.begin(A, as('groceries', SHOP), HL).ok).toBe(true);
      expect(s.begin(B, as('groceries', OTHER), HL).ok).toBe(true);
      expect(s.begin(B, as('laptop', SHOP), HL).ok).toBe(true);
    });

    it('listByClient는 그 계정의 세션만 보인다', () => {
      const s = store();
      const a = s.begin(A, as('groceries', SHOP), HL);
      expect(s.begin(B, as('laptop', OTHER), HL).ok).toBe(true);
      if (!a.ok) throw new Error('begin failed');
      expect(s.listByClient(A).map((x) => x.id)).toEqual([a.session.id]);
    });
  });

  describe('TTL', () => {
    it('1초 TTL 스토어는 1초에 만료된다 — 짧은 TTL도 그대로 지켜진다 (FWL-036)', () => {
      let t = 0;
      const s = store({ ttlMs: 1000, now: () => t });
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      t = 999;
      expect(s.get(a.session.id)).toBeDefined();
      t = 1000;
      expect(s.sweepExpired().map((x) => x.id)).toEqual([a.session.id]);
    });

    it('만료된 자기 세션은 막지 않는다 — 리스도 에이전트 규칙도 풀린다', () => {
      let t = 0;
      const s = store({ ttlMs: 1000, now: () => t });
      expect(s.begin(A, as('groceries', SHOP), HL).ok).toBe(true);
      t = 1000;
      expect(s.begin(A, as('groceries', OTHER), HL).ok).toBe(true);
      expect(s.begin(A, as('laptop', SHOP), HL).ok).toBe(true);
    });

    it('touch는 TTL을 연장한다 — 승인 대기 중 세션이 죽으면 안 된다', () => {
      let t = 0;
      const s = store({ ttlMs: 1000, now: () => t });
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      t = 900;
      s.touch(a.session.id);
      t = 1500; // 최초 만료 시점은 지났지만 touch로 연장됨
      expect(s.get(a.session.id)).toBeDefined();
    });

    it('만료된 세션은 get이 숨기지만 지우지는 않는다 — sweepExpired가 돌려줘야 브라우저가 닫힌다', () => {
      let t = 0;
      const s = store({ ttlMs: 1000, now: () => t });
      const a = s.begin(A, as('groceries', SHOP), HL);
      if (!a.ok) throw new Error('begin failed');
      t = 1000;
      expect(s.get(a.session.id)).toBeUndefined();
      s.touch(a.session.id);
      expect(s.begin(A, as('groceries', OTHER), HL).ok).toBe(true);
      expect(s.sweepExpired().map((x) => x.id)).toEqual([a.session.id]);
    });
  });
});
