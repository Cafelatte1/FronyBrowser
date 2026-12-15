/**
 * WS 채널 (ABR-022) — 이 서버를 Playwright 브라우저로 쓰는 앱의 입구. 앱은 Playwright의
 * `browserType.connect(url, { headers: { 'x-autoro-ticket': ticket } })`로 붙는다 (patchright·Playwright 1.63.x).
 *
 * 접속표가 인증이다: 앱이 계정 키로 게이트웨이를 거쳐 /ws/ticket(http.ts)에서 받아 온 것, 60초, 한 번. 통과한 연결마다
 * Chrome을 새로 하나 띄우고(빈 임시 프로필 — 규칙 14) 그 브라우저의 루프백 Playwright 서버에 소켓을 그대로 잇는다.
 * 연결이 끝나면 브라우저를 닫는다 — 프로필도 쿠키도 남지 않으니 계정 사이에 건너가는 것이 없다 (규칙 15).
 *
 * 이 채널은 브라우저 전체를 넘긴다 — evaluate도 입력값도 앱의 것이다. 규칙 1–6과 13은 MCP 채널의 규칙이고, 이
 * 브라우저에는 금고 값도 저장 로그인도 들어오지 않으므로 여기서 샐 이 서버의 것이 없다.
 *
 * 같은 포트의 평범한 HTTP 요청은 금고 화면이 맡는다 (ABR-025, http.ts:vaultPage). 그 밖의 요청은 426이다.
 *
 * 채널은 테일넷 주소에서 듣고, Cloudflare 터널이 /ws 하나만 같은 곳으로 넘긴다 — 테일넷 밖 클라우드 앱용이다 (ABR-037).
 * 터널을 거쳐 온 요청은 /ws 업그레이드 말고는 받지 않으므로, 터널 규칙이 넓어져도 금고 화면은 밖에 열리지 않는다 (규칙 10).
 * Cloudflare는 100초쯤 말이 없는 WebSocket을 끊는데 Playwright는 ping을 보내지 않으므로, 터널로 온 연결에는 중계기가
 * 앱 쪽으로 ping을 끼운다.
 */

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer, STATUS_CODES } from 'node:http';
import { connect } from 'node:net';
import type { Duplex, TransformCallback } from 'node:stream';
import { Transform } from 'node:stream';
import type { LaunchedServer } from '@autoro/app';
import { BrowserUnavailableError } from '@autoro/app';
import type { Audit } from '@autoro/core';
import { verifyWsTicket } from '@autoro/core';

export const TICKET_HEADER = 'x-autoro-ticket';

export type WsChannelDeps = {
  readonly ticketKey: Buffer;
  readonly audit: Audit;
  /** MCP의 session_begin과 같은 메모리 하한 (main.ts) */
  readonly hasRoom: () => boolean;
  readonly launch: () => Promise<LaunchedServer>;
  /** 업그레이드가 아닌 요청을 맡을 곳 — 맡았으면 true (금고 화면, ABR-025) */
  readonly plainHttp?: (req: IncomingMessage, res: ServerResponse) => boolean;
  /** 계정별 동시 연결 상한 (ABR-037, 런처의 AUTORO_WS_CAPS). 없는 계정은 메모리 하한만 본다 */
  readonly caps?: ReadonlyMap<string, number>;
  /** 터널로 온 연결에 ping을 끼우는 간격 — 기본 30초. 테스트만 바꾼다 */
  readonly keepaliveMs?: number;
};

export type WsChannel = {
  readonly server: Server;
  /** 열린 연결을 모두 끊고 그 브라우저를 닫는다 — 닫지 않으면 Chrome이 고아로 남는다 */
  shutdown(): Promise<void>;
};

function refuse(socket: Duplex, status: number, code: string, message: string, retriable: boolean): void {
  const body = JSON.stringify({ ok: false, error: { code, message, retriable } });
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
}

/** 앱의 업그레이드 요청을 브라우저의 경로로 다시 쓴다. 접속표는 넘기지 않는다 */
function upgradeRequest(req: IncomingMessage, target: URL): string {
  const lines = [`GET ${target.pathname} HTTP/1.1`, `Host: ${target.host}`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i] as string;
    if (name.toLowerCase() === TICKET_HEADER || name.toLowerCase() === 'host') continue;
    lines.push(`${name}: ${req.rawHeaders[i + 1] as string}`);
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
}

/** FIN, ping, 마스크 없음, 페이로드 0 — 서버가 보내는 가장 작은 프레임. 앱의 ws 라이브러리가 pong으로 답한다 */
const PING = Buffer.from([0x89, 0x00]);

/**
 * 브라우저 → 앱 바이트를 그대로 넘기면서 WebSocket 프레임의 경계를 따라간다 — ping은 경계에만 끼울 수 있다.
 * 101 응답 머리를 지나야 프레임이고, 101이 아니면 끝까지 프레임이 아니다.
 */
export class FrameTracker extends Transform {
  private state: 'head' | 'frames' | 'other' = 'head';
  private head = Buffer.alloc(0);
  private hdr = Buffer.alloc(0);
  private left = 0;

  get atBoundary(): boolean {
    return this.state === 'frames' && this.hdr.length === 0 && this.left === 0;
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.track(chunk);
    done(null, chunk);
  }

  private track(chunk: Buffer): void {
    let i = 0;
    if (this.state === 'head') {
      const all = Buffer.concat([this.head, chunk]);
      const at = all.indexOf('\r\n\r\n');
      if (at < 0) {
        this.head = all;
        return;
      }
      this.state = all.subarray(0, 13).toString('latin1') === 'HTTP/1.1 101 ' ? 'frames' : 'other';
      i = at + 4 - this.head.length;
      this.head = Buffer.alloc(0);
    }
    if (this.state !== 'frames') return;
    while (i < chunk.length) {
      if (this.left > 0) {
        const n = Math.min(this.left, chunk.length - i);
        this.left -= n;
        i += n;
        continue;
      }
      const need = (this.hdr.length < 2 ? 2 : headerSize(this.hdr)) - this.hdr.length;
      const n = Math.min(need, chunk.length - i);
      this.hdr = Buffer.concat([this.hdr, chunk.subarray(i, i + n)]);
      i += n;
      if (this.hdr.length >= 2 && this.hdr.length === headerSize(this.hdr)) {
        this.left = payloadSize(this.hdr);
        this.hdr = Buffer.alloc(0);
      }
    }
  }
}

const headerSize = (h: Buffer): number => {
  const len = (h[1] as number) & 0x7f;
  return 2 + (len === 126 ? 2 : len === 127 ? 8 : 0) + ((h[1] as number) & 0x80 ? 4 : 0);
};

const payloadSize = (h: Buffer): number => {
  const len = (h[1] as number) & 0x7f;
  return len === 126 ? h.readUInt16BE(2) : len === 127 ? Number(h.readBigUInt64BE(2)) : len;
};

/** Cloudflare는 넘기는 모든 요청에 이 둘을 붙이고 밖의 호출자는 뗄 수 없다 — 터널을 거쳐 왔다는 표시다 */
const viaTunnel = (req: IncomingMessage): boolean => req.headers['cf-ray'] !== undefined || req.headers['cf-connecting-ip'] !== undefined;

export function createWsChannel(deps: WsChannelDeps): WsChannel {
  const used = new Map<string, number>();
  const open = new Set<() => Promise<void>>();
  // 계정마다 지금 열려 있거나 띄우는 중인 연결 수 — 브라우저를 띄우기 전에 자리를 잡아야 동시에 온 연결이 상한을 넘지 못한다
  const active = new Map<string, number>();
  const release = (client: string): void => {
    const n = (active.get(client) ?? 1) - 1;
    if (n <= 0) active.delete(client);
    else active.set(client, n);
  };

  async function accept(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    // 업그레이드된 소켓에서 http 서버는 오류 처리기를 뗀다 — 붙이지 않으면 끊긴 연결 하나가 프로세스를 죽인다
    socket.on('error', () => socket.destroy());
    if (new URL(req.url ?? '/', 'http://internal').pathname !== '/ws') {
      refuse(socket, 404, 'bad_request', 'not found', false);
      return;
    }
    const verdict = verifyWsTicket(req.headers[TICKET_HEADER], deps.ticketKey, Date.now(), used);
    if (!verdict.ok) {
      deps.audit.append({ evt: 'ws_refused', sid: null, client: null, traceId: null, origin: null, reason: verdict.reason });
      refuse(socket, 401, 'unauthorized', `a fresh ticket from api.frony.app/autoro-browser/ws/ticket goes in the ${TICKET_HEADER} header`, false);
      return;
    }
    const client = verdict.client;
    const cap = deps.caps?.get(client);
    if (cap !== undefined && (active.get(client) ?? 0) >= cap) {
      deps.audit.append({ evt: 'ws_refused', sid: null, client, traceId: null, origin: null, reason: 'account_cap' });
      refuse(socket, 503, 'session_limit', `this account may hold ${cap} connections at once; retry with a new ticket once one of them ends`, true);
      return;
    }
    if (!deps.hasRoom()) {
      deps.audit.append({ evt: 'ws_refused', sid: null, client, traceId: null, origin: null, reason: 'no_room' });
      refuse(socket, 503, 'session_limit', 'the server is short of memory; retry with a new ticket once other sessions end', true);
      return;
    }
    active.set(client, (active.get(client) ?? 0) + 1);
    let browser: LaunchedServer;
    try {
      browser = await deps.launch();
    } catch (e) {
      release(client);
      deps.audit.append({ evt: 'ws_refused', sid: null, client, traceId: null, origin: null, reason: e instanceof BrowserUnavailableError ? e.reason : 'launch_failed' });
      refuse(socket, 503, 'browser_unavailable', 'the server could not start a browser', false);
      return;
    }

    const started = Date.now();
    const target = new URL(browser.wsEndpoint);
    const upstream = connect(Number(target.port), target.hostname);
    const tracker = viaTunnel(req) ? new FrameTracker() : null;
    let beat: NodeJS.Timeout | undefined;
    let ended: Promise<void> | undefined;
    const end = (): Promise<void> => {
      ended ??= (async () => {
        open.delete(end);
        release(client);
        clearInterval(beat);
        socket.destroy();
        upstream.destroy();
        tracker?.destroy();
        await browser.close().catch(() => {});
        deps.audit.append({ evt: 'ws_close', sid: null, client, traceId: null, origin: null, ms: Date.now() - started });
      })();
      return ended;
    };
    open.add(end);
    deps.audit.append({ evt: 'ws_open', sid: null, client, traceId: null, origin: null });
    for (const s of [socket, upstream, ...(tracker ? [tracker] : [])]) {
      s.on('close', () => void end());
      s.on('error', () => void end());
    }
    // 브라우저를 띄우는 사이에 앱이 끊었으면 'close'는 이미 지나갔다
    if (socket.destroyed) {
      await end();
      return;
    }
    // 101 응답은 브라우저의 서버가 앱의 키로 만든다 — 여기서는 바이트를 옮기기만 한다
    upstream.write(upgradeRequest(req, target));
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    if (tracker === null) {
      upstream.pipe(socket);
      return;
    }
    upstream.pipe(tracker).pipe(socket);
    beat = setInterval(() => {
      // 프레임 한가운데라면 바이트가 흐르는 중이니 이번에는 건너뛴다
      if (tracker.atBoundary) tracker.push(PING);
    }, deps.keepaliveMs ?? 30_000);
  }

  const server = createServer((req, res) => {
    // 터널을 거친 요청은 /ws 업그레이드만이다 (ABR-037) — 금고 화면은 테일넷에서만 열린다 (규칙 10)
    if (viaTunnel(req)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'bad_request', message: 'not found', retriable: false } }));
      return;
    }
    if (deps.plainHttp?.(req, res)) return;
    res.writeHead(426, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: { code: 'bad_request', message: 'this port takes Playwright connect() only', retriable: false } }));
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void accept(req, socket, head).catch(() => socket.destroy());
  });

  return {
    server,
    async shutdown() {
      server.close();
      await Promise.all([...open].map((end) => end()));
    },
  };
}
