/**
 * MCP 클라이언트 — integration(같은 프로세스의 서버, 메모리 전송)과 실제 서버 프로세스(HTTP) 테스트가 같이 쓴다.
 * 응답 본문은 JSON 문자열 하나이므로 파싱만 해 준다. 값이 섞여 있는지는 호출측이 본문 문자열로 검사한다.
 */

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export type McpSession = {
  readonly client: Client;
  /** 도구 호출 → 본문 문자열 (스크럽 검사용) */
  text(name: string, args?: Record<string, unknown>): Promise<string>;
  /** 도구 호출 → 파싱된 JSON */
  call<T = Record<string, unknown>>(name: string, args?: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
};

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = fileURLToPath(new URL('../../api/src/main.ts', import.meta.url));

async function open(transport: Transport): Promise<McpSession> {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);

  async function text(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    const t = content.find((c) => c.type === 'text');
    if (!t) throw new Error('no text content');
    return t.text;
  }

  return {
    client,
    text,
    call: async <T,>(name: string, args: Record<string, unknown> = {}) => JSON.parse(await text(name, args)) as T,
    close: () => client.close(),
  };
}

/** 같은 프로세스에서 만든 서버에 메모리 전송으로 붙는다 */
export async function connectInMemory(server: McpServer): Promise<McpSession> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  return open(clientTransport);
}

/** HTTP 서버의 /mcp에 붙는다. headers는 게이트웨이가 붙이는 X-Gateway-Secret·X-Customer-Id */
export async function connectHttp(baseUrl: string, headers: Record<string, string>): Promise<McpSession> {
  return open(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { requestInit: { headers } }));
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export type RunningServer = {
  readonly baseUrl: string;
  readonly child: ChildProcess;
  /** 지금까지의 stdout+stderr — 비밀이 찍히지 않았는지 볼 때 쓴다 */
  output(): string;
  readonly exited: Promise<number | null>;
  stop(): Promise<void>;
};

/**
 * 실제 엔트리(backend/api/src/main.ts)를 자식 프로세스로 띄운다. AUTORO_PORT는 빈 포트로 채운다.
 * 이 프로세스의 AUTORO_ 변수와 AB_SECRET_KEY는 넘기지 않는다 — 결과가 테스트하는 머신의 설정에 따라 달라지면 안 된다.
 * /health가 답하면 돌려주고, 그 전에 끝나면 baseUrl이 있어도 exited가 먼저 풀린다
 */
export async function startServer(env: Record<string, string>): Promise<RunningServer> {
  const port = await freePort();
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AUTORO_') && k !== 'AB_SECRET_KEY')) as Record<string, string>;
  const child = spawn(process.execPath, ['--import', 'tsx', MAIN], {
    cwd: REPO_ROOT,
    env: { ...base, AUTORO_PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (out += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const baseUrl = `http://127.0.0.1:${port}`;
  let done = false;
  void exited.then(() => (done = true));
  for (let i = 0; i < 150 && !done; i++) {
    const up = await fetch(`${baseUrl}/health`).then((r) => r.ok, () => false);
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    baseUrl,
    child,
    output: () => out,
    exited,
    async stop() {
      if (!done) child.kill();
      await exited;
    },
  };
}
