/**
 * live 테스트 전제 — 로컬에서 실제 엔트리를 HTTP 서버로 띄워(startServer) 게이트웨이처럼 붙어 실사이트에 간다.
 * 서버 설정은 이 프로세스의 AUTORO_LIVE_DATA_DIR·AUTORO_LIVE_STATE_KEY에서 온다 — 저장 로그인을 이어 쓰려면 둘을 고정한다.
 */

import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import { connectHttp, startServer, type McpSession } from './mcp-client.js';

export type LiveEnv = { readonly env: Record<string, string>; readonly account: string };

export function liveEnv(): LiveEnv {
  const env: Record<string, string> = { AB_SECRET_KEY: randomBytes(16).toString('hex'), AUTORO_STATE_KEY: process.env['AUTORO_LIVE_STATE_KEY'] ?? 'live-state-key' };
  if (process.env['AUTORO_LIVE_DATA_DIR']) env['AUTORO_DATA_DIR'] = process.env['AUTORO_LIVE_DATA_DIR'];
  return { env, account: '00000000-0000-4000-8000-000000000001' };
}

export type OriginProbe = {
  readonly origin: string;
  /** 로그인 상태에서만 보이는 텍스트 (하나라도 보이면 로그인) */
  readonly loggedInMarkers: ReadonlyArray<string>;
  /** 검색 페이지 URL과 결과가 있을 때 보이는 텍스트 */
  readonly searchUrl: string;
  readonly searchMarker: string;
};

/**
 * origin 하나에 대한 표준 점검: begin → 홈 로그인 상태 → 검색 결과 → status → end.
 * 스냅샷 본문에 값이 섞여 있는지는 여기서 보지 않는다 — egress 회귀는 integration/mcp.test가 담당한다.
 */
export async function probeOrigin(env: LiveEnv, p: OriginProbe): Promise<void> {
  const server = await startServer(env.env);
  const s: McpSession = await connectHttp(server.baseUrl, { 'x-gateway-secret': env.env['AB_SECRET_KEY']!, 'x-customer-id': env.account });
  try {
    const begun = await s.call<{ ok: boolean; sessionId: string; error?: { code: string } }>('session_begin', { origin: p.origin, agent: 'live-probe' });
    expect(begun.ok, `session_begin 실패: ${begun.error?.code}`).toBe(true);
    const sid = begun.sessionId;
    try {
      await s.call('open_url', { sessionId: sid, url: `${p.origin}/` });
      await new Promise((r) => setTimeout(r, 4000));
      const home = await s.call<{ snapshot: { tree: string } }>('page_tree', { sessionId: sid });
      expect(home.snapshot.tree).not.toContain('Access Denied');
      expect(
        p.loggedInMarkers.some((m) => home.snapshot.tree.includes(m)),
        `로그인 상태 표식이 없다 — 저장 로그인이 만료됐나? (${p.loggedInMarkers.join('/')})`,
      ).toBe(true);

      const nav = await s.call<{ ok: boolean }>('open_url', { sessionId: sid, url: p.searchUrl });
      expect(nav.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 5000));
      const search = await s.call<{ snapshot: { tree: string } }>('page_tree', { sessionId: sid });
      expect(search.snapshot.tree).not.toContain('Access Denied');
      expect(search.snapshot.tree).toContain(p.searchMarker);

      const st = await s.call<{ origin: string; kind: string }>('session_status', { sessionId: sid });
      expect(st).toMatchObject({ origin: p.origin, kind: 'browser' });
    } finally {
      await s.call('session_end', { sessionId: sid });
    }
  } finally {
    await s.close();
    await server.stop();
  }
}
