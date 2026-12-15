/**
 * 읽는 도중 넘어가는 페이지 (ABR-038) — 로드 직후 스크립트가 다른 주소로 옮기는 페이지를 바로 읽으면, 걷던 문서가
 * 사라져 page_tree가 실패했다 (재시도 전 12번 중 12번). 새 문서가 뜨기를 기다려 다시 읽으므로 옮겨 간 페이지가 온다.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SessionId } from '@autoro/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBrowserPool, createPlaywrightTarget } from '@autoro/app';

// 걷는 데 시간이 걸릴 만큼 긴 페이지 — 짧으면 옮기기 전에 다 읽어 버려 재현이 안 된다
const many = Array.from({ length: 1500 }, (_, i) => `<div><a href="/x${i}">상품 ${i}</a><span>${i * 100}원</span></div>`).join('');
let server: Server;
let origin: string;
const pool = createBrowserPool({ testLaunch: true });
const target = createPlaywrightTarget(pool);
const sid = 's_nav' as SessionId;

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (html: string): void => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    };
    if (req.url === '/hop') return send(`<p>잠깐만요</p>${many}<script>setTimeout(() => { location.href = '/landed'; }, 60)</script>`);
    if (req.url === '/landed') return void setTimeout(() => send(`<h1>옮겨 온 페이지</h1>${many}`), 120);
    send('<p>-</p>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await target.open(sid, { origin, client: 'c1', kind: 'browser' });
}, 60_000);

afterAll(async () => {
  await target.close(sid);
  await pool.shutdown();
  server.close();
});

describe('page_tree — 읽는 도중 넘어가는 페이지 (ABR-038)', () => {
  it('실패하지 않고 옮겨 간 페이지를 읽는다', async () => {
    for (let i = 0; i < 3; i++) {
      await target.act(sid, { kind: 'navigate', url: `${origin}/hop` });
      const snap = await target.snapshot(sid);
      expect(snap.tree).toContain('옮겨 온 페이지');
    }
  }, 120_000);
});
