/**
 * npm 로컬 모드의 엔트리 (ABR-049) — `npx fronybrowser`. Claude Desktop·Cursor·VS Code가 stdio로 띄우는 MCP 서버이고,
 * 사용자의 PC에 Google Chrome 창을 띄운다. 서버 모드(main.ts)의 게이트웨이·계정·금고·pay grant·WS 채널은 없다.
 *
 * 같은 툴과 같은 규칙을 쓴다 — 응답은 전부 scrub을 지나고(규칙 3), 입력값은 직렬화하지 않으며(규칙 1), 브라우저는
 * 언제나 이 프로세스가 빈 프로필로 새로 띄운다(규칙 14). 로그인 유지는 서버와 같은 암호화된 저장 로그인이다(규칙 11) —
 * 키는 처음 실행 때 만들어 데이터 폴더의 state.key에 둔다. 그 PC 계정의 파일을 읽을 수 있으면 풀리는 수준이다 (2026-12-18 오너 결정).
 *
 * stdout은 MCP 프로토콜 전용이다 — 로그는 전부 stderr로 쓴다.
 *
 * 이 파일과 번들(backend/api/dist/npm/fronybrowser.js)은 모두 backend/api/ 아래 두 단계라, guide.md와 package.json을 같은
 * 상대 경로로 찾는다. 이 디렉터리 깊이를 바꾸면 scripts/build-npm.mjs의 출력 위치도 같이 옮긴다.
 *
 * 환경변수:
 *   FRONYBROWSER_DATA_DIR  기본 Windows %LOCALAPPDATA%\fronybrowser, macOS ~/Library/Application Support/fronybrowser,
 *                          그 밖 ~/.local/share/fronybrowser (core/src/paths.ts)
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { clearStorageState, createBrowserPool, createPlaywrightTarget, hasStorageState, mergeStorageStates, persistStorageStates } from '@autoro/app';
import { createAudit, createSessionStore, createVaultStore, deriveClientKey, deriveStateKey, localDataDir } from '@autoro/core';
import { createHandlers } from '../handlers/impl.js';
import { buildMcpServer } from '../mcp/server.js';

/** 로컬에는 계정이 하나뿐이다. 저장 로그인 폴더와 키를 가르는 이름으로만 쓴다 */
const CALLER = { client: 'local' } as const;
const SESSION_TTL_MS = 15 * 60_000;
const BROWSER_IDLE_MS = 5 * 60_000;

/** 저장 로그인의 키 — 처음 실행 때 무작위로 만든다. 두 프로세스가 동시에 처음 뜨면 늦은 쪽은 먼저 만든 키를 읽는다 */
function stateKeyFile(file: string): string {
  try {
    writeFileSync(file, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  return readFileSync(file, 'utf8').trim();
}

async function main(): Promise<void> {
  const dataDir = localDataDir();
  mkdirSync(dataDir, { recursive: true });
  const stateKey = deriveStateKey(stateKeyFile(join(dataDir, 'state.key')));
  const audit = createAudit(join(dataDir, 'audit.jsonl'));
  audit.append({ evt: 'server_start', sid: null, client: null, traceId: null, origin: null, pid: process.pid });

  const sessions = createSessionStore({ ttlMs: SESSION_TTL_MS });
  const pool = createBrowserPool({ idleMs: BROWSER_IDLE_MS, local: true });
  // 금고는 없다 — 비어 있는 스토어를 넘겨 scrub의 경로는 서버와 같게 둔다
  const vaults = createVaultStore();
  const sessionsDir = join(dataDir, 'sessions', CALLER.client);
  const clientKey = deriveClientKey(stateKey, CALLER.client);
  const target = createPlaywrightTarget(pool, {
    hasStoredLogin: (origin) => hasStorageState(sessionsDir, origin),
    storageStateFor: (origin) => {
      try {
        return mergeStorageStates(sessionsDir, clientKey, origin);
      } catch {
        console.error('A stored login could not be decrypted (state.key changed?) — opening without it');
        return undefined;
      }
    },
    persistStorageState: (state, origin) => {
      persistStorageStates(sessionsDir, clientKey, state, undefined, (host, reason) => {
        audit.append({ evt: 'storage_persist_skipped', sid: null, client: CALLER.client, traceId: null, origin: null, host, reason });
      }, origin);
    },
  });
  const handlers = createHandlers({
    vaults,
    sessions,
    targets: new Map([['browser', target]]),
    audit,
    grantKey: null,
    clearStoredLogin: (_client, origin) => clearStorageState(sessionsDir, origin),
  });

  const version = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')).version as string;
  const sweeper = setInterval(() => void handlers.sweep_expired().catch(() => {}), 30_000);
  sweeper.unref();

  const server = buildMcpServer({ handlers, vaults, audit, version, local: true }, CALLER);

  // 클라이언트가 stdin을 닫으면 끝난다. 브라우저 풀을 닫지 않으면 Chrome이 고아로 남는다
  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(sweeper);
    await server.close().catch(() => {});
    await pool.shutdown().catch(() => {});
    process.exit(0);
  };
  process.stdin.on('end', () => void shutdown());
  process.stdin.on('close', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await server.connect(new StdioServerTransport());
  console.error(`FronyBrowser ${version} (local) — data ${dataDir}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
