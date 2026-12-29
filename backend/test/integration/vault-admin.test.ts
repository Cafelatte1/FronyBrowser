/**
 * 운영자 금고 (ABR-024) — 실제 엔트리를 자식 프로세스로 띄우고 금고 파일을 쓴다.
 * 루프백의 /vault/*로 넣은 값이 금고 계정의 MCP에만 보이는지, Cloudflare를 거친 요청을 받지 않는지,
 * 배포 재시작을 인계로 넘기는지 본다. 테일넷 리스너(WS 채널의 포트)의 금고 화면은 루프백 주소로 연다 (ABR-025).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectHttp, freePort, startServer } from '../helpers/mcp-client.js';
import type { RunningServer } from '../helpers/mcp-client.js';

const SECRET = 'gateway-secret-for-tests';
const STATE_KEY = 'state-key-for-tests';
const ACCOUNT = '7a1d3e5b-2c4f-4b6a-8d0e-1f3a5c7e9b2d';
const OTHER = '6f1c2b0e-8a7d-4c3b-9e2f-1a2b3c4d5e6f';
const PASS = 'correct horse battery';
const PW = 'hunter22-secret';
const SITE = 'https://www.coupang.com';
const gateway = (customerId: string) => ({ 'x-gateway-secret': SECRET, 'x-customer-id': customerId });

describe('운영자 금고 (서버 프로세스)', () => {
  let dataDir: string;
  let server: RunningServer;
  let wsPort: number;
  const start = () => startServer({
    AUTORO_DATA_DIR: dataDir, AB_SECRET_KEY: SECRET, AUTORO_STATE_KEY: STATE_KEY, AUTORO_VAULT_ACCOUNT: ACCOUNT.toUpperCase(),
    AUTORO_WS_HOST: '127.0.0.1', AUTORO_WS_PORT: String(wsPort),
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${server.baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const status = async () => (await fetch(`${server.baseUrl}/vault/status`)).json() as Promise<Record<string, unknown>>;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'autoro-vault-'));
    wsPort = await freePort();
    server = await start();
  }, 30_000);

  afterAll(async () => {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('set이 금고 파일을 만들고 연다 — 응답에도 파일에도 값이 평문으로 없다', async () => {
    expect(await status()).toEqual({ ok: true, account: ACCOUNT, exists: false, open: false, lockAt: null, ttlMs: 30 * 86_400_000, keys: [], testMode: { on: false, held: [] }, signIn: [] });
    const r = await post('/vault/set', { passphrase: PASS, entries: [{ key: 'coupang.login.password', value: PW, site: SITE }] });
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain(PW);
    expect(await status()).toEqual({
      ok: true, account: ACCOUNT, exists: true, open: true, lockAt: expect.any(Number), ttlMs: 30 * 86_400_000,
      keys: [{ name: 'coupang.login.password', type: 'text', grant: false, site: SITE, label: '' }],
      testMode: { on: false, held: [] },
      signIn: [],
    });
    expect(readFileSync(join(dataDir, 'vault.enc')).includes(Buffer.from(PW))).toBe(false);
  }, 30_000);

  it('금고 계정의 MCP에만 열린다 — 다른 계정은 vaultOpen false', async () => {
    const mine = await connectHttp(server.baseUrl, gateway(ACCOUNT));
    expect(await mine.call('vault_list')).toEqual({ ok: true, vaultOpen: true, testMode: false, keys: [{ name: 'coupang.login.password', type: 'text', grant: false, site: SITE }], next: expect.stringContaining('grant is not a permission') });
    await mine.close();
    const other = await connectHttp(server.baseUrl, gateway(OTHER));
    expect(await other.call('vault_list')).toEqual({ ok: true, vaultOpen: false, testMode: false, keys: [], next: expect.stringContaining('No vault is open') });
    await other.close();
  });

  it('테일넷 리스너의 금고 화면 — 이 주소의 Host·Origin과 JSON만 받고, 인계는 없다 (ABR-025)', async () => {
    const page = `http://127.0.0.1:${wsPort}`;
    const html = await fetch(`${page}/vault`);
    expect(html.status).toBe(200);
    const csp = html.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(await html.text()).toContain('<script type="module" src="/vault/ui/main.js">');
    // 화면의 파일은 vault-console/의 목록에서만 나온다 — 그 밖의 경로는 404
    const js = await fetch(`${page}/vault/ui/main.js`);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect((await fetch(`${page}/vault/ui/ds/fonts/Pretendard-Regular.woff2`)).headers.get('content-type')).toBe('font/woff2');
    for (const path of ['/vault/ui/nope.js', '/vault/ui/', '/vault/ui/ds']) expect((await fetch(`${page}${path}`)).status).toBe(404);
    // 경로 순회는 정리되기 전의 경로 그대로 보낸다 — 금고 경로에서 빠져나가면 WS 포트의 426이고, 어느 쪽이든 파일은 나가지 않는다
    for (const path of ['/vault/ui/../../package.json', '/vault/ui/%2e%2e/%2e%2e/package.json', '/vault/ui/..%2f..%2fpackage.json']) {
      const got = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        request({ host: '127.0.0.1', port: wsPort, path }, (r) => {
          let body = '';
          r.setEncoding('utf8').on('data', (d: string) => (body += d)).on('end', () => resolve({ status: r.statusCode ?? 0, body }));
        }).on('error', reject).end();
      });
      expect(got.status).not.toBe(200);
      expect(got.body).not.toContain('fronybrowser');
    }

    const set = (headers: Record<string, string>, body: string) => fetch(`${page}/vault/set`, { method: 'POST', headers, body });
    const entry = JSON.stringify({ passphrase: PASS, entries: [{ key: 'coupang.login.id', value: 'me@example.com', site: SITE }] });
    expect((await set({ 'content-type': 'application/json', origin: 'https://evil.example' }, entry)).status).toBe(403);
    expect((await set({ 'content-type': 'text/plain' }, entry)).status).toBe(415);
    expect((await fetch(`${page}/vault/handoff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);
    // DNS 리바인딩 — 다른 이름으로 이 주소에 닿은 요청
    const rebound = await new Promise<number>((resolve, reject) => {
      request(`${page}/vault/status`, { headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode ?? 0); }).on('error', reject).end();
    });
    expect(rebound).toBe(403);
    // 업그레이드도 금고도 아닌 요청은 여전히 426
    expect((await fetch(`${page}/`)).status).toBe(426);

    const r = await set({ 'content-type': 'application/json', origin: page }, entry);
    expect(r.status).toBe(200);
    expect((await (await fetch(`${page}/vault/status`)).json() as { keys: Array<{ name: string }> }).keys.map((k) => k.name)).toEqual(['coupang.login.password', 'coupang.login.id']);
  }, 30_000);

  it('grant 토글·여러 키 지우기·Test Mode — Personal 키는 사이트 없이 (ABR-028)', async () => {
    const card = { key: 'card.personal.password2', value: '12', type: 'text', grant: true, label: 'Card password' };
    expect((await post('/vault/set', { passphrase: PASS, entries: [card, { key: 'profile.personal.phone', value: '010-1234-5678', type: 'phone' }] })).status).toBe(200);
    expect((await post('/vault/grant', { passphrase: PASS, key: 'card.personal.password2', grant: false })).status).toBe(200);
    const keys = (await status())['keys'] as Array<{ name: string; grant: boolean; site: string | null; label: string }>;
    expect(keys.find((k) => k.name === 'card.personal.password2')).toMatchObject({ grant: false, site: null, label: 'Card password' });
    expect((await post('/vault/grant', { passphrase: PASS, key: 'nope.personal.x', grant: true })).status).toBe(404);
    expect((await post('/vault/rm', { passphrase: PASS, keys: ['card.personal.password2', 'profile.personal.phone'] })).status).toBe(200);
    expect((await post('/vault/test-mode', { on: true, held: ['coupang.login.id'] })).status).toBe(200);
    expect((await post('/vault/test-mode', { on: 'yes' })).status).toBe(400);
    expect(await status()).toMatchObject({ testMode: { on: true, held: ['coupang.login.id'] } });
    const mine = await connectHttp(server.baseUrl, gateway(ACCOUNT));
    expect(await mine.call('vault_list')).toMatchObject({ vaultOpen: true, testMode: true }); // 에이전트도 리허설인 줄 안다 (ABR-030)
    await mine.close();
  }, 30_000);

  it('고른 로그인 제공자를 금고 계정의 에이전트에게만 알리고, 재시작을 넘긴다 (ABR-051)', async () => {
    expect((await post('/vault/sign-in', { platform: 'x', provider: 'google', site: 'https://x.com' })).status).toBe(200);
    expect((await post('/vault/sign-in', { platform: 'x', provider: 'google' })).status).toBe(400);
    expect((await post('/vault/sign-in', { platform: 'x', provider: 'google', site: 'https://x.com' }, { 'cf-ray': '8f00000000000000-ICN' })).status).toBe(404);
    const mine = await connectHttp(server.baseUrl, gateway(ACCOUNT));
    expect(await mine.call('vault_list')).toMatchObject({ signInWith: [{ site: 'https://x.com', provider: 'google' }], next: expect.stringContaining("provider's button") });
    await mine.close();
    const other = await connectHttp(server.baseUrl, gateway(OTHER));
    expect(await other.call('vault_list')).not.toHaveProperty('signInWith');
    await other.close();
  }, 30_000);

  it('Cloudflare를 거친 요청은 경로가 없는 것처럼 404 — 틀린 암호문구는 401', async () => {
    for (const headers of [{ 'cf-ray': '8f00000000000000-ICN' }, { 'cf-connecting-ip': '203.0.113.7' }] as Array<Record<string, string>>) {
      expect((await fetch(`${server.baseUrl}/vault/status`, { headers })).status).toBe(404);
      expect((await post('/vault/unlock', { passphrase: PASS }, headers)).status).toBe(404);
    }
    expect((await post('/vault/unlock', { passphrase: 'wrong passphrase' })).status).toBe(401);
    // 틀린 직후에는 맞는 암호문구도 3초 동안 받지 않는다
    expect((await post('/vault/unlock', { passphrase: PASS })).status).toBe(429);
    expect((await post('/vault/unlock', {})).status).toBe(400);
    expect((await fetch(`${server.baseUrl}/vault/unlock`)).status).toBe(405);
  }, 30_000);

  it('재시작하면 잠기고, 배포 재시작은 인계로 이어진다 — Test Mode는 파일에 남는다', async () => {
    await server.stop();
    server = await start();
    expect(await status()).toMatchObject({ exists: true, open: false });
    expect((await post('/vault/handoff', {})).status).toBe(409);
    expect((await post('/vault/unlock', { passphrase: PASS })).status).toBe(200);
    expect((await post('/vault/handoff', {})).status).toBe(200);
    await server.stop();
    server = await start();
    expect(await status()).toMatchObject({ open: true, keys: [{ name: 'coupang.login.password' }, { name: 'coupang.login.id' }] });
    expect(server.output()).toContain('금고를 인계받아 열었다');
    expect(server.output()).toContain('TEST MODE 켜짐');
    expect(await status()).toMatchObject({ signIn: [{ platform: 'x', provider: 'google', site: 'https://x.com' }] });
    expect(await status()).toMatchObject({ testMode: { on: true, held: ['coupang.login.id'] } });
    const audit = readFileSync(join(dataDir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"source":"handoff"');
    expect(audit).not.toContain(PW);
    expect(audit).not.toContain(PASS);
    expect(server.output()).not.toContain(PASS);
  }, 60_000);

  it('reset은 암호문구 없이 금고 파일을 지운다 — 테일넷에서도 JSON이면 된다', async () => {
    const page = `http://127.0.0.1:${wsPort}`;
    const r = await fetch(`${page}/vault/reset`, { method: 'POST', headers: { 'content-type': 'application/json', origin: page }, body: '{}' });
    expect(r.status).toBe(200);
    expect(await status()).toMatchObject({ exists: false, open: false, keys: [] });
    expect(existsSync(join(dataDir, 'vault.enc'))).toBe(false);
    expect(readFileSync(join(dataDir, 'audit.jsonl'), 'utf8')).toContain('"evt":"vault_reset"');
  }, 30_000);
});

it('AUTORO_VAULT_ACCOUNT가 없으면 금고가 꺼져 /vault/*는 404, UUID가 아니면 뜨지 않는다', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'autoro-vault-'));
  try {
    const off = await startServer({ AUTORO_DATA_DIR: dataDir, AB_SECRET_KEY: SECRET, AUTORO_STATE_KEY: STATE_KEY });
    const r = await fetch(`${off.baseUrl}/vault/status`);
    expect(r.status).toBe(404);
    expect(JSON.stringify(await r.json())).toContain('AUTORO_VAULT_ACCOUNT');
    await off.stop();
    const bad = await startServer({ AUTORO_DATA_DIR: dataDir, AB_SECRET_KEY: SECRET, AUTORO_STATE_KEY: STATE_KEY, AUTORO_VAULT_ACCOUNT: 'frony' });
    expect(await bad.exited).toBe(1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
