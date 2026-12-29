/**
 * HTTP 입구 (ABR-019). 경로는 넷이다:
 *   POST /mcp       — MCP streamable-http, 무상태. Frony 게이트웨이만 들어온다: `X-Gateway-Secret`가 `AB_SECRET_KEY`와 같고
 *                     `X-Customer-Id`가 UUID일 때만 연다. 그 계정 id가 호출자다 — 이 서버는 계정 키를 직접 보지 않는다
 *   GET  /ws/ticket — WS 채널의 접속표 (ABR-022). 게이트웨이 확인은 /mcp와 같다. 채널 자체는 ws-channel.ts다
 *   GET  /health    — 무인증, 상태만. 터널은 /health를 내보내지 않으므로 서버 기기 안에서만 닿는다
 *   /vault, /vault/* — 운영자 금고의 화면과 관리 (ABR-024, ABR-025, vault-admin.ts). 터널이 넘기지 않고, Cloudflare를
 *                     거친 요청은 서버도 받지 않는다. 루프백에서는 서버 기기 안의 CLI(`npm run vault`)와 deploy.ps1이, 테일넷에서는
 *                     WS 채널의 포트로 금고 화면(vaultPage)이 닿는다
 *
 * 루프백에만 바인드한다 (규칙 10) — 밖에서 오는 길은 Cloudflare 터널이 루프백으로 넘기는 /mcp와 /ws/ticket뿐이다.
 * 세션 상태는 session_begin이 들고 있으므로 MCP 전송 세션은 두지 않는다. GET 스트림도 열지 않는다 — 서버가 먼저
 * 보낼 알림이 없고, 405를 주면 클라이언트는 POST만 쓴다 (FronyShopping과 같다).
 */

import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { issueWsTicket } from '@autoro/core';
import type { McpDeps } from './mcp/server.js';
import { buildMcpServer } from './mcp/server.js';
import type { VaultAdmin, VaultAdminFailure, VaultAdminResult, VaultItem } from './vault-admin.js';
import { consoleFile } from './vault-console.js';

export type HttpDeps = McpDeps & {
  /** 게이트웨이와 나눈 비밀 (`AB_SECRET_KEY`) */
  readonly gatewaySecret: string;
  /** WS 채널의 접속표 발급 (ABR-022). 없으면 채널이 꺼져 있고 /ws/ticket은 404다 */
  readonly wsTicket?: {
    /** 앱이 connect할 주소 — 테일넷의 ws://<host>:<port>/ws */
    readonly url: string;
    /** 터널을 거치는 같은 채널 — 테일넷 밖 클라우드 앱용 wss://…/ws (ABR-037). 없으면 응답에서 빠진다 */
    readonly publicUrl?: string;
    readonly ticketKey: Buffer;
  };
  /** 운영자 금고의 관리 (ABR-024). 없으면 금고가 꺼져 있고 /vault/*는 404다 */
  readonly vaultAdmin?: VaultAdmin;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sameSecret(given: string | string[] | undefined, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const NOT_FOUND = { ok: false, error: { code: 'bad_request', message: 'not found', retriable: false } } as const;

const VAULT_STATUS: Record<VaultAdminFailure, number> = {
  no_vault: 404, not_found: 404, wrong_passphrase: 401, weak_passphrase: 400, bad_entry: 400, locked: 409, slow_down: 429,
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw.length === 0 ? undefined : JSON.parse(raw));
      } catch (e) {
        reject(e instanceof Error ? e : new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

export function createHttpServer(deps: HttpDeps): Server {
  return createServer((req, res) => {
    void route(deps, req, res).catch(() => {
      // 예외 메시지는 싣지 않는다 — 값이 섞일 수 있다 (규칙 5)
      if (!res.headersSent) json(res, 500, { ok: false, error: { code: 'timeout', message: 'internal (details suppressed)', retriable: true } });
    });
  });
}

async function route(deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://internal').pathname;

  if (req.method === 'GET' && path === '/health') {
    json(res, 200, { ok: true, service: 'FronyBrowser', version: deps.version });
    return;
  }

  if (path === '/vault' || path.startsWith('/vault/')) {
    await vaultRoute(deps.vaultAdmin, req, res, path, {});
    return;
  }

  if (path !== '/mcp' && path !== '/ws/ticket') {
    json(res, 404, NOT_FOUND);
    return;
  }
  const customerId = req.headers['x-customer-id'];
  if (!sameSecret(req.headers['x-gateway-secret'], deps.gatewaySecret) || typeof customerId !== 'string' || !UUID.test(customerId)) {
    json(res, 401, { ok: false, error: { code: 'unauthorized', message: 'FronyBrowser is reached through the Frony gateway (api.frony.app/mcp/frony/browser) with an account key', retriable: false } });
    return;
  }
  // 계정 id는 소문자로 고정한다 — 같은 계정이 대소문자만 다르게 와도 세션·저장 로그인 폴더가 갈라지지 않게
  const client = customerId.toLowerCase();

  if (path === '/ws/ticket') {
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET', 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'bad_request', message: 'GET only', retriable: false } }));
      return;
    }
    if (deps.wsTicket === undefined) {
      json(res, 404, { ok: false, error: { code: 'bad_request', message: 'the WebSocket channel is off on this server', retriable: false } });
      return;
    }
    const { ticket, expiresAt } = issueWsTicket(deps.wsTicket.ticketKey, client, Date.now());
    // 응답에 루트 상대 경로를 싣지 않는다 — 게이트웨이가 그런 링크에 계정 키를 붙여 되돌려 준다
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, ticket, url: deps.wsTicket.url, ...(deps.wsTicket.publicUrl !== undefined ? { publicUrl: deps.wsTicket.publicUrl } : {}), expiresAt }));
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: this server is stateless and answers POST only' }, id: null }));
    return;
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = buildMcpServer(deps, { client });
  await server.connect(transport);
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await transport.handleRequest(req, res, await readBody(req));
}

/**
 * 테일넷 리스너(WS 채널의 포트)에 온 평범한 HTTP 요청 가운데 금고 몫을 맡는다 (ABR-025). host는 그 리스너의 `IP:포트`다
 */
export function vaultPage(admin: VaultAdmin | undefined, host: string): (req: IncomingMessage, res: ServerResponse) => boolean {
  return (req, res) => {
    const path = new URL(req.url ?? '/', 'http://internal').pathname;
    if (path !== '/vault' && !path.startsWith('/vault/')) return false;
    void vaultRoute(admin, req, res, path, { tailnetHost: host }).catch(() => {
      if (!res.headersSent) json(res, 500, { ok: false, error: { code: 'timeout', message: 'internal (details suppressed)', retriable: true } });
    });
    return true;
  };
}

const VAULT_WRITES = ['/vault/unlock', '/vault/set', '/vault/grant', '/vault/rm', '/vault/reset', '/vault/test-mode', '/vault/sign-in', '/vault/handoff'];

/**
 * 쓰는 경로의 본문을 읽어 금고 관리로 넘긴다. 모양이 틀리면 null(400).
 *   unlock {passphrase} · set {passphrase, entries: [{key, value, site?, type?, grant?, label?}]} · grant {passphrase, key, grant}
 *   rm {passphrase, key | keys} · reset {} · test-mode {on?, held?} · sign-in {platform, provider | null, site?} · handoff {}
 * reset과 test-mode, sign-in은 암호문구를 받지 않는다 (vault-admin.ts)
 */
function vaultWrite(admin: VaultAdmin, path: string, body: Record<string, unknown>): VaultAdminResult | null {
  const isText = (v: unknown): v is string => typeof v === 'string';
  const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 200 && v.every(isText);
  if (path === '/vault/handoff') return admin.handoff();
  if (path === '/vault/reset') return admin.reset();
  if (path === '/vault/test-mode') {
    const { on, held } = body;
    if ((on !== undefined && typeof on !== 'boolean') || (held !== undefined && !isTexts(held)) || (on === undefined && held === undefined)) return null;
    return admin.setTestMode({ ...(on !== undefined ? { on } : {}), ...(held !== undefined ? { held } : {}) });
  }
  if (path === '/vault/sign-in') {
    const { platform, provider, site } = body;
    if (!isText(platform)) return null;
    if (provider === null) return admin.setSignIn(platform, null);
    return isText(provider) && isText(site) ? admin.setSignIn(platform, { provider, site }) : null;
  }
  const { passphrase, key, keys, grant, entries } = body;
  if (!isText(passphrase)) return null;
  if (path === '/vault/unlock') return admin.unlock(passphrase);
  if (path === '/vault/grant') return isText(key) && typeof grant === 'boolean' ? admin.grant(passphrase, key, grant) : null;
  if (path === '/vault/rm') return isText(key) ? admin.rm(passphrase, [key]) : isTexts(keys) ? admin.rm(passphrase, keys) : null;
  // set — 화면은 그룹 하나를, CLI는 한 개를 보낸다
  if (!Array.isArray(entries) || entries.length > 50) return null;
  const items: VaultItem[] = [];
  for (const e of entries as unknown[]) {
    const { key: k, value, site, type, grant: g, label } = (e ?? {}) as Record<string, unknown>;
    if (!isText(k) || !isText(value) || !(site === undefined || site === null || isText(site))) return null;
    if (!(type === undefined || isText(type)) || !(g === undefined || typeof g === 'boolean') || !(label === undefined || isText(label))) return null;
    items.push({ key: k, value, site: site ?? null, ...(type !== undefined ? { type } : {}), ...(g !== undefined ? { grant: g } : {}), ...(label !== undefined ? { label } : {}) });
  }
  return admin.set(passphrase, items);
}

/**
 * 운영자 금고의 화면과 관리 경로 (ABR-024, ABR-025). 요청에는 암호문구와 값이 실려 오지만 응답에는 어느 쪽도 싣지 않는다.
 * Cloudflare는 넘기는 모든 요청에 cf-ray·cf-connecting-ip를 붙이고 밖의 호출자는 그것을 뗄 수 없다 — 터널 규칙이
 * 넓어지더라도 이 경로는 밖에 열리지 않는다 (규칙 10).
 * 테일넷 리스너는 브라우저가 닿는 곳이라, 사용자가 연 다른 사이트의 페이지도 이 주소로 요청을 보낼 수 있다. 그래서 Host가 이
 * 리스너 주소가 아니면(DNS 리바인딩) 받지 않고, Origin이 붙어 오면 이 화면이어야 하며, 쓰는 요청은 JSON이어야 한다 — text/plain
 * POST는 CORS 사전 확인 없이 날아온다. 재시작 인계는 같은 기기의 deploy.ps1 몫이라 테일넷에서는 없다
 */
async function vaultRoute(admin: VaultAdmin | undefined, req: IncomingMessage, res: ServerResponse, path: string, where: { readonly tailnetHost?: string }): Promise<void> {
  if (req.headers['cf-ray'] !== undefined || req.headers['cf-connecting-ip'] !== undefined) {
    json(res, 404, NOT_FOUND);
    return;
  }
  if (where.tailnetHost !== undefined) {
    const origin = req.headers.origin;
    if (req.headers.host !== where.tailnetHost || (origin !== undefined && origin !== `http://${where.tailnetHost}`)) {
      json(res, 403, { ok: false, error: { code: 'bad_request', message: `open the vault page at http://${where.tailnetHost}/vault`, retriable: false } });
      return;
    }
    if (path === '/vault/handoff') {
      json(res, 404, NOT_FOUND);
      return;
    }
  }
  if (admin === undefined) {
    json(res, 404, { ok: false, error: { code: 'bad_request', message: 'the vault is off on this server (no AUTORO_VAULT_ACCOUNT)', retriable: false } });
    return;
  }
  // 화면 (ABR-026) — /vault는 index.html, /vault/ui/<파일>은 vault-console/의 정적 파일. 스크립트·스타일·글꼴은 이 서버의 것만
  if (path === '/vault' || path.startsWith('/vault/ui/')) {
    const file = consoleFile(path === '/vault' ? 'index.html' : path.slice('/vault/ui/'.length));
    if (req.method !== 'GET' || file === undefined) {
      json(res, file === undefined ? 404 : 405, file === undefined ? NOT_FOUND : { ok: false, error: { code: 'bad_request', message: 'GET only', retriable: false } });
      return;
    }
    res.writeHead(200, {
      'content-type': file.type,
      'cache-control': 'no-cache',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    res.end(file.body);
    return;
  }
  if (path === '/vault/status') {
    if (req.method !== 'GET') {
      json(res, 405, { ok: false, error: { code: 'bad_request', message: 'GET only', retriable: false } });
      return;
    }
    json(res, 200, { ok: true, ...admin.status() });
    return;
  }
  if (!VAULT_WRITES.includes(path)) {
    json(res, 404, NOT_FOUND);
    return;
  }
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, error: { code: 'bad_request', message: 'POST only', retriable: false } });
    return;
  }
  if (where.tailnetHost !== undefined && !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    json(res, 415, { ok: false, error: { code: 'bad_request', message: 'JSON only', retriable: false } });
    return;
  }
  const body = (await readBody(req)) as Record<string, unknown> | undefined;
  const result = vaultWrite(admin, path, body ?? {});
  if (result === null) {
    json(res, 400, { ok: false, error: { code: 'bad_entry', message: 'malformed request — see the vault page for the shapes each path takes' } });
    return;
  }
  if (result.ok) json(res, 200, { ok: true });
  else json(res, VAULT_STATUS[result.code], { ok: false, error: { code: result.code, message: result.message } });
}
