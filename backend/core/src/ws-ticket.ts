/**
 * WS 채널의 접속표 (ABR-022). 계정의 앱이 게이트웨이에서 받아 WS 채널(api/src/ws-channel.ts)에 들고 온다.
 *
 * 게이트웨이가 계정 키를 확인하고 계정 id를 붙여 보낸 요청에만 발급한다 (api/src/http.ts). 이 서버만 만들고 이 서버만
 * 확인하므로 앱에게는 불투명한 문자열이다: `wt1.<payload>.<HMAC>`, 60초, 한 번만 쓴다. 서명 키는 `AUTORO_STATE_KEY`에서
 * HKDF로 끌어낸다 — 파일이 하나 더 생기지 않는다. 모양은 폐기한 금고 접속표(ABR-020)에서 물려받았다.
 */

import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const TICKET_TTL_MS = 60_000;

/** 접속표 서명 키. 저장 로그인 키와 같은 뿌리에서 갈라 쓴다 */
export function deriveWsTicketKey(stateKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', stateKey, Buffer.alloc(0), 'autoro-browser/ws-ticket/v1', 32));
}

function sign(key: Buffer, payloadSeg: string): string {
  return createHmac('sha256', key).update(payloadSeg, 'ascii').digest('base64url');
}

export function issueWsTicket(key: Buffer, client: string, nowMs: number): { readonly ticket: string; readonly expiresAt: number } {
  const exp = nowMs + TICKET_TTL_MS;
  const payloadSeg = Buffer.from(JSON.stringify({ v: 1, customer_id: client, nonce: randomBytes(16).toString('hex'), exp }), 'utf8').toString('base64url');
  return { ticket: `wt1.${payloadSeg}.${sign(key, payloadSeg)}`, expiresAt: exp };
}

export type WsTicketVerdict =
  | { readonly ok: true; readonly client: string }
  | { readonly ok: false; readonly reason: 'malformed' | 'bad_signature' | 'expired' | 'reused' };

/**
 * 접속표 확인. 통과하면 그 자리에서 쓴 것으로 표시한다 — 한 장으로 연결 둘을 열 수 없다.
 * `used`는 nonce → 만료 시각이고, 만료된 것은 여기서 치운다
 */
export function verifyWsTicket(ticket: unknown, key: Buffer, nowMs: number, used: Map<string, number>): WsTicketVerdict {
  for (const [nonce, exp] of used) if (exp <= nowMs) used.delete(nonce);
  if (typeof ticket !== 'string') return { ok: false, reason: 'malformed' };
  const parts = ticket.split('.');
  if (parts.length !== 3 || parts[0] !== 'wt1') return { ok: false, reason: 'malformed' };
  const [, payloadSeg, sigSeg] = parts as [string, string, string];
  const given = Buffer.from(sigSeg, 'utf8');
  const expected = Buffer.from(sign(key, payloadSeg), 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'bad_signature' };
  let payload: { v?: unknown; customer_id?: unknown; nonce?: unknown; exp?: unknown };
  try {
    payload = JSON.parse(Buffer.from(payloadSeg, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const { v, customer_id: client, nonce, exp } = payload ?? {};
  if (v !== 1 || typeof client !== 'string' || typeof nonce !== 'string' || typeof exp !== 'number' || !Number.isInteger(exp)) return { ok: false, reason: 'malformed' };
  if (exp <= nowMs) return { ok: false, reason: 'expired' };
  if (used.has(nonce)) return { ok: false, reason: 'reused' };
  used.set(nonce, exp);
  return { ok: true, client };
}
