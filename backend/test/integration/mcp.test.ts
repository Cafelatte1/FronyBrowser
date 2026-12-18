/**
 * MCP 입구 E2E — 실제 SDK 클라이언트와 buildMcpServer를 메모리 전송으로 왕복. 브라우저는 가짜 target.
 * 도구 목록(vault_unlock·vault_handoff 미노출), egress 스크럽까지 확인한다. 실제 HTTP 서버 프로세스는 http.test.ts가 본다.
 */

import { createMemoryAudit, createSessionStore, createVaultStore, fail } from '@autoro/core';
import { describe, expect, it } from 'vitest';
import { GUIDE, INSTRUCTIONS, buildMcpServer, createHandlers, localResult } from '@autoro/api';
import { fakeTarget, fakeVaults } from '../helpers/fakes.js';
import { connectInMemory } from '../helpers/mcp-client.js';

const SECRET_PHONE = '01012345678';
const AGENT = 'groceries';

const vaults = fakeVaults({ 'profile.personal.phone': { type: 'phone', value: SECRET_PHONE, grant: false } }, 'test');

/** 페이지가 입력값을 본문에 되비추는 최악 케이스 — egress가 가려야 한다 */
const { target } = fakeTarget({
  url: 'https://shop.com',
  tree: `- textbox "휴대폰" [ref=1:e1]\n- text "확인: 010-1234-5678"`,
});

const audit = createMemoryAudit();
const handlers = createHandlers({
  vaults,
  sessions: createSessionStore({ ttlMs: 60_000 }),
  targets: new Map([['browser', target]]),
  audit,
});

/** 연결마다 서버를 새로 만든다 — McpServer 하나는 전송 하나에만 붙는다. 핸들러(세션 스토어)는 공유한다 */
const connect = (client = 'test') => connectInMemory(buildMcpServer({ handlers, vaults, audit, version: '0.0.0-test' }, { client }));

describe('MCP 입구', () => {
  it('도구 목록에 vault_unlock·vault_handoff가 없다', async () => {
    const s = await connect();
    const tools = (await s.client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain('fill_field');
    expect(tools).toContain('vault_list');
    expect(tools).toContain('stored_login_clear');
    expect(tools).not.toContain('vault_unlock');
    expect(tools).not.toContain('vault_handoff');
    await s.close();
  });

  it('에이전트가 읽는 문자열은 모두 영어이고, 특정 서비스·사이트를 부르지 않는다 (FWL-039, ABR-041)', async () => {
    const s = await connect();
    const { tools } = await s.client.listTools();
    const instructions = s.client.getInstructions() ?? '';
    const guide = await s.text('help');
    const texts = [instructions, guide, ...tools.map((t) => `${t.description ?? ''}\n${JSON.stringify(t.inputSchema)}`)];
    const banned = /FronyShopping|AutoroShopping|AutoroBrowser|Grok|begin_checkout|Kurly|Coupang|Coupay|Kyobo|KCP|playbook/i;
    for (const t of texts) expect(t).not.toMatch(banned);
    for (const t of texts) expect(t).not.toMatch(/[가-힣]/);
    expect(guide).toContain('key_not_found');
    for (const t of [instructions, guide]) {
      expect(t).not.toMatch(/vault_locked|operator|public/);
      expect(t).not.toMatch(/check_cart|open_transaction|record_purchase/);
    }
    // 소비자가 이름으로 의존하는 계약 (2026-09-06 frozen)
    const byName = new Map(tools.map((t) => [t.name, t]));
    const props = (n: string) => Object.keys((byName.get(n)?.inputSchema as { properties?: object }).properties ?? {});
    expect(props('session_begin')).toEqual(expect.arrayContaining(['origin', 'agent', 'traceId', 'kind']));
    expect(props('session_begin')).not.toContain('onApproval'); // 승인 채널은 없다 — 쓰지 않는 필드는 보이지 않는다 (ABR-031)
    expect(props('session_end')).toContain('loggedIn');
    expect(props('fill_field')).toEqual(expect.arrayContaining(['ref', 'value', 'grant', 'keypad']));
    await s.close();
  });

  it('instructions는 512자 안에서 help를 먼저 부르라 하고, help는 마크다운 text 블록 하나로 모든 툴을 말한다 (ABR-039)', async () => {
    const s = await connect();
    const instructions = s.client.getInstructions() ?? '';
    expect(instructions.length).toBeLessThanOrEqual(512);
    expect(instructions).toContain('Call help first');
    const { tools } = await s.client.listTools();
    const result = await s.client.callTool({ name: 'help', arguments: {} });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content).toHaveLength(1);
    expect(content[0]?.type).toBe('text');
    expect(result.structuredContent).toBeUndefined();
    expect(() => JSON.parse(content[0]?.text ?? '')).toThrow();
    for (const t of tools) if (t.name !== 'help') expect(content[0]?.text, t.name).toContain(`\`${t.name}\``);
    // 설명은 2KB를 넘지 않는다 — Claude Code는 2KB에서 자른다
    for (const t of tools) expect(Buffer.byteLength(t.description ?? ''), t.name).toBeLessThanOrEqual(2048);
    await s.close();
  });

  it('일하는 툴의 설명은 언제 쓰는지로 시작하고, help의 설명은 사람이 칠 말 없이 주로 쓰는 툴 다섯을 댄다 (ABR-040, ABR-041)', async () => {
    const s = await connect();
    const { tools } = await s.client.listTools();
    // 도구 검색이 사람의 말을 이름·설명에 맞춰 고른다 — 동사만인 이름(click, fill …)은 무엇을 하는지 말하지 않는다
    for (const old of ['click', 'fill', 'navigate', 'select', 'scroll', 'wait']) expect(tools.map((t) => t.name)).not.toContain(old);
    const help = tools.find((t) => t.name === 'help')?.description ?? '';
    expect(help).toMatch(/^Call it first/);
    expect(help).toContain('questions about this service itself');
    const prose = tools.reduce((d, t) => d.replaceAll(t.name, ''), help);
    expect(prose).not.toMatch(/[가-힣]|sign|login|vault|payment|password|website|browser/i);
    const named = tools.filter((t) => t.name !== 'help' && help.includes(t.name)).map((t) => t.name);
    expect(named.sort()).toEqual(['click_element', 'fill_field', 'open_url', 'page_tree', 'session_begin']);
    for (const t of tools) if (t.name !== 'help') expect(t.description ?? '', t.name).toMatch(/^Use it /);
    await s.close();
  });

  it('session_begin은 agent를 필수로 받고, session_list도 agent로 찾는다 (ABR-014)', async () => {
    const s = await connect();
    const { tools } = await s.client.listTools();
    const schema = (n: string) => tools.find((t) => t.name === n)?.inputSchema as { properties?: object; required?: string[] };
    expect(schema('session_begin').required).toContain('agent');
    expect(schema('session_list').properties).toHaveProperty('agent');
    expect(await s.text('help')).toContain('agent_session_open');
    await s.close();
  });

  it('session_begin은 browser·headless를 받지 않는다 — 옛 스키마로 보낸 호출도 거절되지 않고 열린다 (ABR-013)', async () => {
    const s = await connect();
    const { tools } = await s.client.listTools();
    const begin = tools.find((t) => t.name === 'session_begin');
    const props = (begin?.inputSchema as { properties?: object }).properties ?? {};
    expect(props).not.toHaveProperty('browser');
    expect(props).not.toHaveProperty('headless');
    const begun = await s.call<{ ok: boolean; sessionId: string }>('session_begin', { agent: AGENT, origin: 'https://shop.com', browser: 'chrome', headless: true });
    expect(begun.ok).toBe(true);
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
  });

  it('session_begin → fill 왕복 — 응답 어디에도 값이 없다', async () => {
    const s = await connect();
    const begun = await s.call<{ ok: boolean; sessionId: string }>('session_begin', { agent: AGENT, origin: 'https://shop.com' });
    expect(begun.ok).toBe(true);
    const filled = await s.text('fill_field', { sessionId: begun.sessionId, ref: '1:e1', value: '{{vault:profile.personal.phone}}' });
    expect(JSON.parse(filled)).toMatchObject({ ok: true, filledFrom: 'profile.personal.phone', len: 11 });
    expect(filled).not.toContain(SECRET_PHONE);
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
  });

  it('페이지가 값을 본문에 되비춰도 egress가 [REDACTED:key]로 가리고 scrub_hit을 남긴다', async () => {
    const s = await connect();
    const begun = await s.call<{ sessionId: string }>('session_begin', { agent: AGENT, origin: 'https://shop.com' });
    const snap = await s.text('page_tree', { sessionId: begun.sessionId });
    expect(snap).not.toContain('010-1234-5678'); // variants 하이픈 변형까지 매칭
    expect(snap).toContain('[REDACTED:profile.personal.phone]');
    expect(audit.records.some((r) => r.evt === 'scrub_hit' && r.key === 'profile.personal.phone')).toBe(true);
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
  });

  it('navigate의 URL에 값이 있으면 scrub_hit은 URL 대신 origin만 남긴다 (규칙 5, ABR-034)', async () => {
    const leaky = `https://shop.com/find?tel=${SECRET_PHONE}`;
    const { target: t } = fakeTarget({ url: leaky, tree: '' });
    const a = createMemoryAudit();
    const h = createHandlers({ vaults, sessions: createSessionStore({ ttlMs: 60_000 }), targets: new Map([['browser', t]]), audit: a });
    const s = await connectInMemory(buildMcpServer({ handlers: h, vaults, audit: a, version: '0.0.0-test' }, { client: 'test' }));
    const begun = await s.call<{ sessionId: string }>('session_begin', { agent: AGENT, origin: 'https://shop.com' });
    const nav = await s.text('open_url', { sessionId: begun.sessionId, url: leaky });
    expect(nav).toContain('[REDACTED:profile.personal.phone]');
    expect(a.records.find((r) => r.evt === 'scrub_hit')).toMatchObject({ handler: 'navigate', key: 'profile.personal.phone', origin: 'https://shop.com' });
    expect(JSON.stringify(a.records)).not.toContain(SECRET_PHONE);
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
  });

  it('다른 계정은 이 계정의 금고를 보지 못하고, 금고 키 fill은 vault_not_open이다 (ABR-019)', async () => {
    const s = await connect('other-account');
    expect(await s.call('vault_list')).toEqual({ ok: true, vaultOpen: false, testMode: false, keys: [], next: expect.stringContaining('No vault is open') });
    const begun = await s.call<{ ok: boolean; sessionId: string }>('session_begin', { agent: AGENT, origin: 'https://shop.com' });
    expect(begun.ok).toBe(true);
    const filled = await s.call<{ ok: boolean; error: { code: string } }>('fill_field', { sessionId: begun.sessionId, ref: '1:e1', value: '{{vault:profile.personal.phone}}' });
    expect(filled.error.code).toBe('vault_not_open');
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
  });

  it('sessionId를 잃어도 session_list → session_status로 이어받는다 (FWL-008)', async () => {
    const s = await connect();
    const begun = await s.call<{ sessionId: string }>('session_begin', { agent: AGENT, origin: 'https://shop.com' });

    const listed = await s.call<{ ok: boolean; sessions: Array<{ sessionId: string; ttlRemainingMs: number }> }>('session_list', { agent: AGENT });
    expect(listed.ok).toBe(true);
    const found = listed.sessions.find((x) => x.sessionId === begun.sessionId);
    expect(found).toBeDefined();
    expect(found!.ttlRemainingMs).toBeGreaterThan(0);

    const status = await s.call('session_status', { sessionId: begun.sessionId });
    expect(status).toMatchObject({ ok: true, url: 'https://shop.com', pages: [{ index: 0, current: true }], snapshotGen: 1 });
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
  });
});

/** npm 로컬 모드 (ABR-049) — 같은 핸들러, 다른 안내. 금고가 없으니 vault_list와 fill_field의 금고 인자가 보이지 않는다 */
describe('MCP 입구 — 로컬 모드', () => {
  const connectLocal = () => connectInMemory(buildMcpServer({ handlers, vaults: createVaultStore(), audit, version: '0.0.0-test', local: true }, { client: 'local' }));

  it('vault_list가 없고, fill_field는 평문만 받는다', async () => {
    const s = await connectLocal();
    const { tools } = await s.client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('vault_list');
    expect(names).toEqual(expect.arrayContaining(['help', 'session_begin', 'open_url', 'page_tree', 'click_element', 'fill_field', 'stored_login_clear']));
    const fill = tools.find((t) => t.name === 'fill_field');
    expect(Object.keys((fill?.inputSchema as { properties: object }).properties).sort()).toEqual(['ref', 'sessionId', 'value']);
    await s.close();
  });

  it('안내는 서버 모드와 같은 한도를 지키고, 금고·서버·grant를 말하지 않는다', async () => {
    const s = await connectLocal();
    const { tools } = await s.client.listTools();
    const instructions = s.client.getInstructions() ?? '';
    expect(instructions.length).toBeLessThanOrEqual(512);
    expect(instructions).toContain('Call help first');
    const guide = await s.text('help');
    // 공유 절은 guide.md에서 그대로 끼워 넣는다
    expect(guide).not.toContain('<!-- shared');
    expect(guide).toContain('## Reading the page');
    for (const t of tools) if (t.name !== 'help') expect(guide, t.name).toContain(`\`${t.name}\``);
    for (const t of tools) expect(Buffer.byteLength(t.description ?? ''), t.name).toBeLessThanOrEqual(2048);
    for (const t of tools) if (t.name !== 'help') expect(t.description ?? '', t.name).toMatch(/^Use it /);
    const local = [instructions, guide.replace(/## Reading the page[\s\S]*?\n## /, '## '), ...['session_begin', 'fill_field', 'click_element'].map((n) => tools.find((t) => t.name === n)?.description ?? '')];
    for (const t of local) expect(t).not.toMatch(/vault|grant|keypad|on the server|testMode|dryRun/i);
    for (const t of local) expect(t).not.toMatch(/[가-힣]|FronyShopping|AutoroBrowser|Coupang|Kurly/);
    await s.close();
  });

  it('서버를 말하는 오류의 next는 로컬의 문장으로 바뀐다', async () => {
    const s = await connectLocal();
    const begun = await s.call<{ ok: boolean; sessionId: string }>('session_begin', { agent: 'local-agent', origin: 'https://shop.com' });
    const filled = await s.call<{ ok: boolean; error: { code: string; next: string } }>('fill_field', { sessionId: begun.sessionId, ref: '1:e1', value: '{{vault:profile.personal.phone}}' });
    expect(filled.error.code).toBe('vault_not_open');
    expect(filled.error.next).toContain('Chrome window');
    await s.call('session_end', { sessionId: begun.sessionId });
    await s.close();
    const down = localResult(fail('browser_unavailable', 'browser unavailable'));
    expect(!down.ok && down.error.next).toMatch(/not installed on this computer/);
    expect(!down.ok && down.error.next).not.toMatch(/server/);
    expect(localResult(fail('stale_ref', 'x'))).toEqual(fail('stale_ref', 'x'));
  });

  it('서버 모드의 문자열은 그대로다', async () => {
    const server = await connect();
    const local = await connectLocal();
    const [a, b] = [(await server.client.listTools()).tools, (await local.client.listTools()).tools];
    for (const t of b) {
      if (['session_begin', 'fill_field', 'click_element'].includes(t.name)) continue;
      expect(t.description, t.name).toBe(a.find((x) => x.name === t.name)?.description);
    }
    expect(server.client.getInstructions()).toBe(INSTRUCTIONS);
    expect(await server.text('help')).toBe(GUIDE);
    await server.close();
    await local.close();
  });
});
