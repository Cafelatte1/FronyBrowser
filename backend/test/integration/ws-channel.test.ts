/**
 * WS 채널 (ABR-022) — 같은 프로세스에서 채널을 열고 patchright 클라이언트로 붙는다. 브라우저는 번들 Chromium을
 * headless로 띄운다 (testLaunch). 접속표가 있어야 붙고, 한 장은 한 번이며, 연결이 끝나면 그 브라우저가 닫힌다.
 */

import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { chromium } from 'patchright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWsChannel } from '@autoro/api';
import { launchBrowserServer } from '@autoro/app';
import { createMemoryAudit, deriveStateKey, deriveWsTicketKey, issueWsTicket } from '@autoro/core';

const CLIENT = '6f1c2b0e-8a7d-4c3b-9e2f-1a2b3c4d5e6f';
const ticketKey = deriveWsTicketKey(deriveStateKey('state-key-for-tests'));
const audit = createMemoryAudit();
let room = true;
let launched = 0;
let closed = 0;
const channel = createWsChannel({
  ticketKey,
  audit,
  hasRoom: () => room,
  launch: async () => {
    const s = await launchBrowserServer({ testLaunch: true });
    launched++;
    return { wsEndpoint: s.wsEndpoint, close: async () => { closed++; await s.close(); } };
  },
});
let url: string;

const ticket = () => issueWsTicket(ticketKey, CLIENT, Date.now()).ticket;
const connectWith = (headers: Record<string, string>) => chromium.connect(url, { headers, timeout: 15_000 });
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 50));
};

beforeAll(async () => {
  await new Promise<void>((r) => channel.server.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${(channel.server.address() as AddressInfo).port}/ws`;
});

afterAll(async () => {
  await channel.shutdown();
});

describe('WS 채널', () => {
  it('접속표를 들고 오면 브라우저 전체를 쓴다 — 끊으면 그 브라우저가 닫힌다', async () => {
    const browser = await connectWith({ 'x-autoro-ticket': ticket() });
    const page = await browser.newPage();
    await page.setContent('<input id="q" value="typed">');
    // MCP 채널이 막는 evaluate와 입력값 읽기가 여기서는 앱의 것이다
    expect(await page.evaluate('document.getElementById("q").value')).toBe('typed');
    await browser.close();
    // ws_close는 브라우저가 다 닫힌 뒤에 남는다
    await until(() => audit.records.some((r) => r.evt === 'ws_close'));
    expect({ launched, closed }).toEqual({ launched: 1, closed: 1 });
    expect(audit.records.filter((r) => r.evt === 'ws_open' || r.evt === 'ws_close').map((r) => [r.evt, r.client])).toEqual([['ws_open', CLIENT], ['ws_close', CLIENT]]);
  }, 30_000);

  it('연결마다 브라우저가 따로다 — 앞 연결의 쿠키가 없다', async () => {
    const a = await connectWith({ 'x-autoro-ticket': ticket() });
    const ctxA = await a.newContext();
    await ctxA.addCookies([{ name: 'sid', value: 'a', domain: 'shop.example', path: '/' }]);
    const b = await connectWith({ 'x-autoro-ticket': ticket() });
    expect(await (await b.newContext()).cookies()).toEqual([]);
    await a.close();
    await b.close();
    await until(() => audit.records.filter((r) => r.evt === 'ws_close').length === 3);
    expect(closed).toBe(3);
  }, 30_000);

  it('접속표가 없거나, 틀리거나, 이미 썼으면 브라우저를 띄우지 않고 거절한다', async () => {
    const before = launched;
    await expect(connectWith({})).rejects.toThrow(/401/);
    await expect(connectWith({ 'x-autoro-ticket': 'wt1.a.b' })).rejects.toThrow(/401/);
    const t = ticket();
    const ok = await connectWith({ 'x-autoro-ticket': t });
    await ok.close();
    await expect(connectWith({ 'x-autoro-ticket': t })).rejects.toThrow(/401/);
    expect(launched).toBe(before + 1);
    expect(audit.records.filter((r) => r.evt === 'ws_refused').map((r) => r['reason'])).toEqual(['malformed', 'bad_signature', 'reused']);
  }, 30_000);

  it('메모리가 모자라면 503 — 접속표는 쓴 것이 된다', async () => {
    room = false;
    try {
      const before = launched;
      await expect(connectWith({ 'x-autoro-ticket': ticket() })).rejects.toThrow(/503/);
      expect(launched).toBe(before);
      expect(audit.records.at(-1)).toMatchObject({ evt: 'ws_refused', client: CLIENT, reason: 'no_room' });
    } finally {
      room = true;
    }
  }, 30_000);

  it('업그레이드가 아닌 요청은 426, /ws 밖의 경로는 404', async () => {
    const r = await fetch(url.replace('ws://', 'http://'));
    expect(r.status).toBe(426);
    await expect(chromium.connect(url.replace('/ws', '/other'), { headers: { 'x-autoro-ticket': ticket() }, timeout: 15_000 })).rejects.toThrow(/404/);
  }, 30_000);
});

describe('WS 채널 — 터널로 연 뒤 (ABR-037)', () => {
  const CAPPED = '5c0e7d2a-1b3f-4a6e-9c8d-2f4b6a8c0e1d';
  const a2 = createMemoryAudit();
  let live = 0;
  const capped = createWsChannel({
    ticketKey,
    audit: a2,
    hasRoom: () => true,
    caps: new Map([[CAPPED, 2]]),
    keepaliveMs: 20,
    launch: async () => {
      const s = await launchBrowserServer({ testLaunch: true });
      live++;
      return { wsEndpoint: s.wsEndpoint, close: async () => { live--; await s.close(); } };
    },
    plainHttp: (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('vault page');
      return true;
    },
  });
  let curl: string;
  const connectAs = (client: string, extra: Record<string, string> = {}) =>
    chromium.connect(curl, { headers: { 'x-autoro-ticket': issueWsTicket(ticketKey, client, Date.now()).ticket, ...extra }, timeout: 15_000 });

  beforeAll(async () => {
    await new Promise<void>((r) => capped.server.listen(0, '127.0.0.1', r));
    curl = `ws://127.0.0.1:${(capped.server.address() as AddressInfo).port}/ws`;
  });
  afterAll(async () => {
    await capped.shutdown();
  });

  it('상한이 있는 계정은 그 수만큼만 동시에 붙고, 넘으면 브라우저를 띄우기 전에 503 — 끊으면 자리가 난다', async () => {
    const one = await connectAs(CAPPED);
    const two = await connectAs(CAPPED);
    await expect(connectAs(CAPPED)).rejects.toThrow(/503/);
    expect(live).toBe(2);
    expect(a2.records.at(-1)).toMatchObject({ evt: 'ws_refused', client: CAPPED, reason: 'account_cap' });
    await one.close();
    await until(() => live === 1);
    const three = await connectAs(CAPPED);
    await Promise.all([two.close(), three.close()]);
    await until(() => live === 0);
  }, 60_000);

  it('상한이 없는 계정은 지금처럼 메모리 하한만 본다', async () => {
    const all = await Promise.all([connectAs(CLIENT), connectAs(CLIENT), connectAs(CLIENT)]);
    expect(live).toBe(3);
    await Promise.all(all.map((b) => b.close()));
    await until(() => live === 0);
  }, 60_000);

  it('Cloudflare를 거쳐 온 요청은 /ws 업그레이드만 받는다 — 같은 포트의 금고 화면에 닿지 않는다', async () => {
    const base = curl.replace('ws://', 'http://').replace('/ws', '');
    expect((await fetch(`${base}/vault`)).status).toBe(200);
    for (const h of [{ 'cf-ray': '8f0000000000-ICN' }, { 'cf-connecting-ip': '203.0.113.7' }] as Array<Record<string, string>>) {
      expect((await fetch(`${base}/vault`, { headers: h })).status).toBe(404);
      expect((await fetch(`${base}/ws`, { headers: h })).status).toBe(404);
    }
    const viaTunnel = await connectAs(CLIENT, { 'cf-ray': '8f0000000000-ICN', 'cf-connecting-ip': '203.0.113.7' });
    await viaTunnel.close();
  }, 30_000);

  it('터널로 온 연결에는 중계기가 ping을 끼우고, 테일넷 연결에는 끼우지 않는다', async () => {
    const port = Number(new URL(curl).port);
    // 핸드셰이크만 하고 아무것도 보내지 않는 앱 — Playwright 서버는 앱이 먼저 말하기 전에는 보내지 않는다
    const afterHandshake = async (extra: Record<string, string>): Promise<Buffer> => {
      const s = connect(port, '127.0.0.1');
      const lines = [
        'GET /ws HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
        `x-autoro-ticket: ${issueWsTicket(ticketKey, CLIENT, Date.now()).ticket}`,
        ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`),
      ];
      s.write(`${lines.join('\r\n')}\r\n\r\n`);
      let got = Buffer.alloc(0);
      s.on('data', (d: Buffer) => (got = Buffer.concat([got, d])));
      for (let i = 0; i < 300 && !got.includes('\r\n\r\n'); i++) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 300));
      s.destroy();
      expect(got.toString('latin1')).toMatch(/^HTTP\/1\.1 101 /);
      return got.subarray(got.indexOf('\r\n\r\n') + 4);
    };
    expect([...(await afterHandshake({ 'cf-ray': '8f0000000000-ICN' })).subarray(0, 4)]).toEqual([0x89, 0x00, 0x89, 0x00]);
    expect((await afterHandshake({})).length).toBe(0);
    await until(() => live === 0);
  }, 60_000);

  it('ping을 받는 Playwright 앱도 그대로 쓴다 — 큰 응답도, 스크린샷도', async () => {
    const b = await connectAs(CLIENT, { 'cf-ray': '8f0000000000-ICN' });
    const page = await b.newPage();
    for (const n of [10, 300, 70_000, 2_000_000]) expect(await page.evaluate(`'x'.repeat(${n})`)).toHaveLength(n);
    await page.setContent('<h1>ping</h1>');
    expect((await page.screenshot()).length).toBeGreaterThan(100);
    await new Promise((r) => setTimeout(r, 300));
    expect(await page.evaluate('1 + 1')).toBe(2);
    expect(b.isConnected()).toBe(true);
    await b.close();
    await until(() => live === 0);
  }, 60_000);
});
