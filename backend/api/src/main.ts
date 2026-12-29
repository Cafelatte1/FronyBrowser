/**
 * 서버 엔트리 (ABR-019). 홈서버의 예약 작업이 런처(git 밖 .cmd)로 띄우는 HTTP MCP 서버다.
 * 에이전트는 Frony 게이트웨이 → Cloudflare 터널 → 루프백의 /mcp로 들어온다 (http.ts). 앱은 같은 길로 /ws/ticket에서
 * 접속표를 받아 테일넷의 WS 채널로 브라우저를 직접 쓴다 (ws-channel.ts).
 *
 * 환경변수 (런처가 넘긴다 — 읽는 곳은 여기와 core/src/settings.ts뿐이다):
 *   AB_SECRET_KEY         필수 — 게이트웨이와 나눈 비밀. 이름은 게이트웨이의 services.secret_env다
 *   AUTORO_STATE_KEY      필수 — 저장 로그인의 키. 계정마다 나눠 쓴다 (core/src/cipher.ts)
 *   AUTORO_GRANT_KEY      pay grant HMAC 키 (계약: docs/pay-grant.md). 없으면 PIN fill은 전부 grant_invalid
 *   AUTORO_PORT           루프백 포트 (기본 9440)
 *   AUTORO_DATA_DIR       기본 Windows %LOCALAPPDATA%\Frony\AutoroBrowser (core/src/paths.ts)
 *   AUTORO_SESSION_TTL    활동 없는 세션의 수명 (기본 15m)
 *   AUTORO_BROWSER_IDLE   쓰이지 않는 브라우저를 닫기까지의 시간 (기본 5m)
 *   AUTORO_WS_HOST        WS 채널을 열 이 기기의 테일넷 IP (ABR-022). 없으면 채널이 꺼진다
 *   AUTORO_WS_PORT        WS 채널 포트 (기본 9441)
 *   AUTORO_WS_PUBLIC_URL  터널이 넘기는 같은 채널의 공개 주소 wss://…/ws (ABR-037). 접속표 응답의 publicUrl이 된다
 *   AUTORO_WS_CAPS        계정별 WS 동시 연결 상한 — <계정 UUID>=<수>,… (ABR-037). 없는 계정은 메모리 하한만 본다
 *   AUTORO_VAULT_ACCOUNT  금고를 여는 계정 id — 운영자 회사의 UUID (ABR-024). 없으면 금고가 꺼진다
 *   AUTORO_VAULT_TTL      금고를 연 뒤 저절로 잠기기까지 (기본 30d, ABR-029)
 */

import { readFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearStorageState, createBrowserPool, createPlaywrightTarget, hasStorageState, launchBrowserServer, mergeStorageStates, persistStorageStates } from '@autoro/app';
import { createAudit, createSessionStore, createSignInStore, createTestMode, createVaultStore, defaultDataDir, deriveClientKey, deriveStateKey, deriveWsTicketKey, parseDuration, parseWsCaps, readGlyphTemplate, readServerSecrets } from '@autoro/core';
import { createHandlers } from './handlers/impl.js';
import { createHttpServer, vaultPage } from './http.js';
import { createVaultAdmin } from './vault-admin.js';
import { createWsChannel } from './ws-channel.js';

/**
 * 새 세션을 받는 가용 메모리 하한 (ABR-019). 세션 하나가 쇼핑몰 페이지에서 Chrome 메모리를 0.4GB쯤 쓰고, 세션 10개에
 * 이전 홈서버(16GB)의 가용 메모리가 6.4GB에서 2.4GB로 떨어졌다(2026-10-09 실측). 같은 기기의 FronyBoard와
 * 수집 파이프라인이 스왑에 같이 빠지지 않게 그 아래로는 새 세션을 받지 않는다
 */
const MIN_FREE_BYTES = 1.5 * 2 ** 30;

/** 테일넷(100.64.0.0/10)이나 루프백의 IPv4 주소인가 */
function tailnetOrLoopback(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  return m !== null && (m[1] === '127' || (m[1] === '100' && Number(m[2]) >= 64 && Number(m[2]) <= 127));
}

async function main(): Promise<void> {
  // 비밀은 읽자마자 환경에서 지운다 — 이 서버가 띄우는 Chrome과 그 하위 프로세스는 물려받지 않는다
  const secrets = readServerSecrets(process.env);
  for (const name of secrets.stripNames) delete process.env[name];
  if (secrets.unknownNames.length > 0) console.warn(`알지 못하는 AUTORO_ 변수라 읽지 않았다: ${secrets.unknownNames.join(', ')}`);
  if (secrets.gatewaySecret === null || secrets.stateKey === null) {
    console.error('AB_SECRET_KEY와 AUTORO_STATE_KEY가 둘 다 있어야 합니다 — 기동 거부');
    process.exit(1);
  }
  if (secrets.grantKey === null) console.warn('AUTORO_GRANT_KEY 없음 — PIN(grant 키)의 fill은 전부 grant_invalid로 거부된다');

  const dataDir = defaultDataDir();
  const audit = createAudit(join(dataDir, 'audit.jsonl'));
  // 재시작 경계선 (FWL-065) — 이 줄 위에서 끊긴 세션은 버려진 게 아니라 여기서 죽은 것이다
  audit.append({ evt: 'server_start', sid: null, client: null, traceId: null, origin: null, pid: process.pid });
  // Test Mode — 금고 화면이 켜고 끄고, 데이터 폴더에 남는다 (FWL-035, ABR-028). 켜진 채 실주행하면 결제가 조용히 빠지므로 기동 때마다 크게 알린다
  const testMode = createTestMode(join(dataDir, 'test-mode.json'));
  if (testMode.get()) console.warn('★ TEST MODE 켜짐 — grant 키는 검증·소모까지만 하고 입력하지 않는다. 금고 화면에서 끈다');
  const signIn = createSignInStore(join(dataDir, 'sign-in.json'));
  const sessionTtlMs = parseDuration(process.env['AUTORO_SESSION_TTL'] ?? '15m', 'AUTORO_SESSION_TTL');
  const browserIdleMs = parseDuration(process.env['AUTORO_BROWSER_IDLE'] ?? '5m', 'AUTORO_BROWSER_IDLE');
  const vaultTtl = process.env['AUTORO_VAULT_TTL'] ?? '30d';
  const vaultTtlMs = parseDuration(vaultTtl, 'AUTORO_VAULT_TTL');
  const port = Number(process.env['AUTORO_PORT'] ?? 9440);
  const wsHost = process.env['AUTORO_WS_HOST'] || null;
  const wsPort = Number(process.env['AUTORO_WS_PORT'] ?? 9441);
  for (const [name, p] of [['AUTORO_PORT', port], ['AUTORO_WS_PORT', wsPort]] as const) {
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      console.error(`${name}는 1~65535의 정수여야 합니다`);
      process.exit(1);
    }
  }
  // WS 채널은 테일넷에만 연다 (규칙 10). 0.0.0.0이나 공유기 망 주소로 열면 같은 망의 누구나 그 포트에 닿는다
  if (wsHost !== null && !tailnetOrLoopback(wsHost)) {
    console.error('AUTORO_WS_HOST는 이 기기의 테일넷 IP(100.64.0.0/10)여야 합니다');
    process.exit(1);
  }
  // 터널을 거치는 공개 주소와 계정별 상한 (ABR-037) — 틀리면 뜨지 않는다. 상한을 조용히 버리면 그 계정이 상한 없이 열린다
  const wsPublicUrl = process.env['AUTORO_WS_PUBLIC_URL'] || null;
  if (wsPublicUrl !== null && !/^wss:\/\/[^/\s]+\/ws$/.test(wsPublicUrl)) {
    console.error('AUTORO_WS_PUBLIC_URL은 wss://<호스트>/ws 꼴이어야 합니다');
    process.exit(1);
  }
  const wsCaps = parseWsCaps(process.env['AUTORO_WS_CAPS'] ?? '');
  if (wsCaps === null) {
    console.error('AUTORO_WS_CAPS는 <계정 UUID>=<1 이상의 수>를 쉼표로 이은 것이어야 합니다');
    process.exit(1);
  }
  // 금고 계정은 게이트웨이가 싣는 계정 id와 같은 꼴이어야 한다 — 틀린 id로 열린 금고는 아무 호출자의 것도 아니다
  const vaultAccount = process.env['AUTORO_VAULT_ACCOUNT']?.toLowerCase() || null;
  if (vaultAccount !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(vaultAccount)) {
    console.error('AUTORO_VAULT_ACCOUNT는 계정 id(UUID)여야 합니다');
    process.exit(1);
  }

  const sessions = createSessionStore({ ttlMs: sessionTtlMs });
  const pool = createBrowserPool({ idleMs: browserIdleMs });
  const vaults = createVaultStore();
  // 기동 키는 한 번만 만든다 (scrypt, ~100ms). 저장 로그인과 금고 파일의 키가 여기서 나온다
  const stateKey = deriveStateKey(secrets.stateKey);
  // 운영자 금고 (ABR-024) — 연 뒤 vaultTtlMs가 지나거나 재시작하면 잠긴다. 배포 재시작은 직전 프로세스가 남긴 인계로 다시 연다
  const vaultAdmin = vaultAccount === null ? undefined : createVaultAdmin({
    account: vaultAccount, vaultFile: join(dataDir, 'vault.enc'), handoffFile: join(dataDir, 'vault-handoff.enc'), vaults, audit, stateKey, testMode, signIn, ttlMs: vaultTtlMs,
  });
  if (vaultAdmin === undefined) {
    console.warn('AUTORO_VAULT_ACCOUNT 없음 — 금고가 꺼져 있다. 금고 키 fill은 전부 vault_not_open');
  } else {
    const restored = vaultAdmin.restore();
    console.log(restored === null ? '금고 잠김 — 금고 화면(WS 포트의 /vault)에서 연다' : `금고를 인계받아 열었다 — 키 ${restored}개`);
    console.log(`금고는 열고 ${vaultTtl} 뒤에 저절로 잠긴다`);
  }
  // 저장 로그인은 계정마다 폴더와 키가 따로다 (ABR-019)
  const sessionsDir = (client: string) => join(dataDir, 'sessions', client);
  const target = createPlaywrightTarget(pool, {
    // storedLogin은 이 사이트의 파일이 있는지로 답한다 — 주입 상태에는 제공자 쿠키만 실릴 수 있다 (FWL-070)
    hasStoredLogin: (origin, client) => hasStorageState(sessionsDir(client), origin),
    storageStateFor: (origin, client) => {
      try {
        return mergeStorageStates(sessionsDir(client), deriveClientKey(stateKey, client), origin);
      } catch {
        console.warn('저장 로그인 복호화 실패 — 로그인 없이 연다 (AUTORO_STATE_KEY가 바뀌었는지 확인)');
        return undefined;
      }
    },
    // 종료 시 사이트가 연장해 준 쿠키를 재저장 — 세션이 계속 굴러가게 한다.
    // 저장된 로그인이 없던 origin은 여기서 처음 만들어진다 (FWL-045) — 시딩은 선택이다
    persistStorageState: (state, origin, client) => {
      // 시딩본보다 빈약해진 쿠키로는 덮어쓰지 않는다 (FWL-025) — 건너뛴 host는 감사에 남긴다
      persistStorageStates(sessionsDir(client), deriveClientKey(stateKey, client), state, undefined, (host, reason) => {
        audit.append({ evt: 'storage_persist_skipped', sid: null, client, traceId: null, origin: null, host, reason });
      }, origin);
    },
  });
  // 스프라이트 키패드 글리프 템플릿 (FWL-073) — `npm run keypad-template`이 만든 파일. fill마다 읽으므로 재시작 없이 추가된다
  const keypadTemplates = (name: string) => readGlyphTemplate(join(dataDir, 'keypads', `${name}.json`));
  const handlers = createHandlers({
    vaults,
    sessions,
    targets: new Map([['browser', target]]),
    audit,
    grantKey: secrets.grantKey,
    testMode,
    signIn,
    keypadTemplates,
    hasRoom: () => freemem() >= MIN_FREE_BYTES,
    clearStoredLogin: (client, origin) => clearStorageState(sessionsDir(client), origin),
  });

  // MCP가 initialize에서 자기 소개에 쓰는 버전. 저장소 package.json 하나가 출처다
  const version = JSON.parse(readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8')).version as string;

  // TTL 만료 세션의 브라우저 컨텍스트 정리 — 스토어에서만 빠지면 컨텍스트가 샌다
  const sweeper = setInterval(() => void handlers.sweep_expired().catch(() => {}), Math.min(30_000, Math.max(1000, sessionTtlMs / 5)));
  sweeper.unref();

  // 접속표 키는 저장 로그인 키와 같은 뿌리에서 갈라 쓴다 (ABR-022)
  const ticketKey = deriveWsTicketKey(stateKey);
  const server = createHttpServer({
    handlers, vaults, audit, version, gatewaySecret: secrets.gatewaySecret,
    ...(wsHost !== null ? { wsTicket: { url: `ws://${wsHost}:${wsPort}/ws`, ticketKey, ...(wsPublicUrl !== null ? { publicUrl: wsPublicUrl } : {}) } } : {}),
    ...(vaultAdmin !== undefined ? { vaultAdmin } : {}),
  });
  // 루프백에만 연다 (규칙 10) — 터널이 루프백으로 넘긴다. 다른 주소는 받지 않는다
  server.listen(port, '127.0.0.1', () => {
    console.log(`FronyBrowser ${version} on http://127.0.0.1:${port} — data ${dataDir}, session TTL ${Math.round(sessionTtlMs / 1000)}s, browser idle ${Math.round(browserIdleMs / 1000)}s`);
  });

  // 같은 포트의 평범한 HTTP는 금고 화면이다 (ABR-025) — 테일넷의 브라우저에서 http://<테일넷 IP>:<WS 포트>/vault
  const ws = createWsChannel({
    ticketKey, audit, hasRoom: () => freemem() >= MIN_FREE_BYTES, launch: () => launchBrowserServer(), caps: wsCaps,
    ...(wsHost !== null ? { plainHttp: vaultPage(vaultAdmin, `${wsHost}:${wsPort}`) } : {}),
  });
  if (wsHost === null) {
    console.warn('AUTORO_WS_HOST 없음 — WS 채널이 꺼져 있다');
  } else {
    // 부팅 때는 Tailscale이 이 서버보다 늦게 주소를 받을 수 있다 — 그 주소가 생길 때까지 다시 시도한다
    ws.server.on('error', (e: NodeJS.ErrnoException) => {
      console.warn(`WS 채널을 ${wsHost}:${wsPort}에 열지 못했다 (${e.code ?? 'error'}) — 30초 뒤 다시 시도`);
      setTimeout(() => ws.server.listen(wsPort, wsHost), 30_000).unref();
    });
    ws.server.on('listening', () => {
      console.log(`WS 채널 ws://${wsHost}:${wsPort}/ws · 금고 화면 http://${wsHost}:${wsPort}/vault`);
      if (wsPublicUrl !== null) console.log(`WS 채널 공개 주소 ${wsPublicUrl} · 동시 연결 상한이 있는 계정 ${wsCaps.size}개`);
    });
    ws.server.listen(wsPort, wsHost);
  }

  // 브라우저 풀이 Chrome 자식 프로세스를 붙들고 있으므로 명시적으로 닫지 않으면 고아로 남는다
  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(sweeper);
    server.close();
    await ws.shutdown().catch(() => {});
    // 닫다가 실패해도 프로세스는 끝낸다 — 남은 프로세스가 브라우저를 계속 붙들고 있는 쪽이 더 나쁘다
    await pool.shutdown().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
