/**
 * WS 채널의 접속표 (ABR-022).
 */

import { describe, expect, it } from 'vitest';
import { deriveStateKey, deriveWsTicketKey, issueWsTicket, verifyWsTicket } from '@autoro/core';

const ticketKey = deriveWsTicketKey(deriveStateKey('test-state-key'));
const NOW = 1_800_000_000_000;
const CLIENT = '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90';

describe('접속표', () => {
  it('발급한 계정으로 한 번만 통과한다', () => {
    const used = new Map<string, number>();
    const { ticket, expiresAt } = issueWsTicket(ticketKey, CLIENT, NOW);
    expect(ticket.startsWith('wt1.')).toBe(true);
    expect(expiresAt).toBe(NOW + 60_000);
    expect(verifyWsTicket(ticket, ticketKey, NOW + 1000, used)).toEqual({ ok: true, client: CLIENT });
    expect(verifyWsTicket(ticket, ticketKey, NOW + 2000, used)).toEqual({ ok: false, reason: 'reused' });
  });

  it('60초가 지나면 만료다 — 경계값도 만료', () => {
    const { ticket } = issueWsTicket(ticketKey, CLIENT, NOW);
    expect(verifyWsTicket(ticket, ticketKey, NOW + 60_000, new Map())).toEqual({ ok: false, reason: 'expired' });
  });

  it('다른 키로 서명했거나 내용을 바꾸면 bad_signature', () => {
    const { ticket } = issueWsTicket(deriveWsTicketKey(deriveStateKey('other')), CLIENT, NOW);
    expect(verifyWsTicket(ticket, ticketKey, NOW, new Map())).toEqual({ ok: false, reason: 'bad_signature' });
    const [, payload, sig] = issueWsTicket(ticketKey, CLIENT, NOW).ticket.split('.');
    const forged = Buffer.from(Buffer.from(payload!, 'base64url').toString('utf8').replace(CLIENT, '00000000-0000-0000-0000-000000000000')).toString('base64url');
    expect(verifyWsTicket(`wt1.${forged}.${sig}`, ticketKey, NOW, new Map())).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('모양이 틀리면 malformed — 폐기한 금고 접속표(vt1)도', () => {
    for (const t of [undefined, 7, '', 'wt1.a', 'vt1.a.b', 'wt1.a.b.c']) {
      expect(verifyWsTicket(t, ticketKey, NOW, new Map())).toEqual({ ok: false, reason: 'malformed' });
    }
  });

  it('쓴 표시는 만료 뒤에 치워진다', () => {
    const used = new Map<string, number>();
    verifyWsTicket(issueWsTicket(ticketKey, CLIENT, NOW).ticket, ticketKey, NOW, used);
    expect(used.size).toBe(1);
    verifyWsTicket('x', ticketKey, NOW + 61_000, used);
    expect(used.size).toBe(0);
  });
});
