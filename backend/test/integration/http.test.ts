/**
 * HTTP 입구 (ABR-019) — 실제 엔트리(backend/api/src/main.ts)를 자식 프로세스로 띄우고 게이트웨이처럼 붙는다.
 * 게이트웨이 비밀과 계정 id 검사, 무상태 POST 전용, WS 채널의 접속표, 비밀 없는 기동 거부, server_start 감사를 본다.
 * 세션도 WS 연결도 열지 않는다 — 서버는 늘 Google Chrome을 띄우고, 브라우저 동작은 다른 통합 테스트가 본다.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'patchright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectHttp, freePort, startServer } from '../helpers/mcp-client.js';
import type { RunningServer } from '../helpers/mcp-client.js';

const SECRET = 'gateway-secret-for-tests';
const STATE_KEY = 'state-key-for-tests';
const ACCOUNT = '6f1c2b0e-8a7d-4c3b-9e2f-1a2b3c4d5e6f';
const gateway = (customerId: string, secret = SECRET) => ({ 'x-gateway-secret': secret, 'x-customer-id': customerId });

describe('HTTP 서버 프로세스', () => {
  let dataDir: string;
  let server: RunningServer;
  let wsPort: number;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'autoro-http-'));
    wsPort = await freePort();
    server = await startServer({
      AUTORO_DATA_DIR: dataDir, AB_SECRET_KEY: SECRET, AUTORO_STATE_KEY: STATE_KEY, AUTORO_COUPANG_PW: 'hunter22',
      AUTORO_WS_HOST: '127.0.0.1', AUTORO_WS_PORT: String(wsPort), AUTORO_WS_PUBLIC_URL: 'wss://autoro-browser.example/ws',
      AUTORO_WS_CAPS: '5c0e7d2a-1b3f-4a6e-9c8d-2f4b6a8c0e1d=2',
    });
  }, 30_000);

  afterAll(async () => {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('/health는 인증 없이 답한다 — 상태만 싣는다', async () => {
    const r = await fetch(`${server.baseUrl}/health`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, service: 'FronyBrowser' });
  });

  it('게이트웨이 비밀이 없거나 틀리거나, 계정 id가 없거나 UUID가 아니면 401', async () => {
    const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } };
    const cases: Array<Record<string, string>> = [
      { 'x-customer-id': ACCOUNT },
      gateway(ACCOUNT, 'wrong'),
      gateway(ACCOUNT, `${SECRET}x`),
      { 'x-gateway-secret': SECRET },
      gateway('not-a-uuid'),
    ];
    for (const headers of cases) {
      const r = await fetch(`${server.baseUrl}/mcp`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: init }),
      });
      expect(r.status).toBe(401);
    }
  });

  it('GET·DELETE는 405 — 무상태라 POST만 받는다', async () => {
    for (const method of ['GET', 'DELETE']) {
      const r = await fetch(`${server.baseUrl}/mcp`, { method, headers: gateway(ACCOUNT) });
      expect(r.status).toBe(405);
    }
  });

  it('맞는 비밀과 계정이면 MCP로 붙는다 — 도구 목록과 그 계정의 금고 상태', async () => {
    const s = await connectHttp(server.baseUrl, gateway(ACCOUNT));
    const tools = (await s.client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['session_begin', 'session_end', 'stored_login_clear', 'vault_list']));
    expect(s.client.getServerVersion()?.version).toBe(JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version);
    // AUTORO_VAULT_ACCOUNT가 없으니 어느 계정의 금고도 열려 있지 않다 — 런처 환경의 AUTORO_<플랫폼>_PW는 금고가 아니다
    expect(await s.call('vault_list')).toEqual({ ok: true, vaultOpen: false, testMode: false, keys: [], next: expect.stringContaining('No vault is open') });
    expect(await s.call('stored_login_clear', { origin: 'https://shop.example' })).toEqual({ ok: true, cleared: false });
    await s.close();
  });

  it('/ws/ticket은 게이트웨이를 거친 GET에만 접속표를 준다 — 계정 id를 담고, 캐시하지 않는다', async () => {
    expect((await fetch(`${server.baseUrl}/ws/ticket`, { headers: { 'x-customer-id': ACCOUNT } })).status).toBe(401);
    expect((await fetch(`${server.baseUrl}/ws/ticket`, { method: 'POST', headers: gateway(ACCOUNT) })).status).toBe(405);
    const r = await fetch(`${server.baseUrl}/ws/ticket`, { headers: gateway(ACCOUNT.toUpperCase()) });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = await r.json() as { ok: boolean; ticket: string; url: string; expiresAt: number };
    // url은 테일넷의 앱, publicUrl은 터널을 거치는 클라우드 앱 (ABR-037)
    expect(body).toMatchObject({ ok: true, url: `ws://127.0.0.1:${wsPort}/ws`, publicUrl: 'wss://autoro-browser.example/ws' });
    const payload = JSON.parse(Buffer.from(body.ticket.split('.')[1]!, 'base64url').toString('utf8'));
    expect(payload.customer_id).toBe(ACCOUNT);
    expect(body.expiresAt - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it('WS 채널은 접속표 없는 연결을 받지 않는다', async () => {
    await expect(chromium.connect(`ws://127.0.0.1:${wsPort}/ws`, { timeout: 10_000 })).rejects.toThrow(/401/);
    expect(readFileSync(join(dataDir, 'audit.jsonl'), 'utf8')).toContain('"evt":"ws_refused"');
  });

  it('server_start를 감사에 남기고, 모르는 AUTORO_ 이름은 알리되 값은 찍지 않는다', () => {
    const audit = readFileSync(join(dataDir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"evt":"server_start"');
    expect(server.output()).toContain('AUTORO_COUPANG_PW');
    expect(server.output()).not.toContain('hunter22');
    expect(server.output()).not.toContain(SECRET);
    expect(server.output()).not.toContain(STATE_KEY);
  });
});

it('AB_SECRET_KEY나 AUTORO_STATE_KEY가 없거나 WS 채널 주소가 테일넷 밖이면 뜨지 않는다 — 값은 출력하지 않는다', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'autoro-http-'));
  try {
    const envs: Array<Record<string, string>> = [{ AUTORO_STATE_KEY: STATE_KEY }, { AB_SECRET_KEY: SECRET }];
    // WS 채널을 테일넷 밖 주소로 열려 하면 뜨지 않는다 (규칙 10)
    for (const host of ['0.0.0.0', '192.168.0.10']) envs.push({ AB_SECRET_KEY: SECRET, AUTORO_STATE_KEY: STATE_KEY, AUTORO_WS_HOST: host });
    // 상한 목록과 공개 주소도 틀리면 뜨지 않는다 — 조용히 무시하면 상한 없는 계정이 된다 (ABR-037)
    for (const bad of [{ AUTORO_WS_CAPS: 'not-a-uuid=2' }, { AUTORO_WS_CAPS: '5c0e7d2a-1b3f-4a6e-9c8d-2f4b6a8c0e1d=0' }, { AUTORO_WS_PUBLIC_URL: 'http://autoro-browser.example/ws' }] as Array<Record<string, string>>) {
      envs.push({ AB_SECRET_KEY: SECRET, AUTORO_STATE_KEY: STATE_KEY, AUTORO_WS_HOST: '127.0.0.1', ...bad });
    }
    for (const env of envs) {
      const s = await startServer({ AUTORO_DATA_DIR: dataDir, ...env });
      expect(await s.exited).toBe(1);
      expect(s.output()).not.toContain(STATE_KEY);
      expect(s.output()).not.toContain(SECRET);
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
