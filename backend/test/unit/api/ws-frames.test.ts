/**
 * 터널 연결의 ping (ABR-037) — FrameTracker가 브라우저 → 앱 바이트에서 WebSocket 프레임 경계를 따라가는지. ping은 경계에만
 * 끼울 수 있으므로, 바이트가 어디서 잘려 오든 경계 판정은 101 머리가 끝난 자리와 프레임이 끝나는 자리에서만 참이어야 한다.
 */

import { describe, expect, it } from 'vitest';
import { FrameTracker } from '@autoro/api';

const HEAD = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n', 'latin1');

/** 프레임 하나 — 길이에 따라 7·16·64비트 길이 필드, mask면 마스크 키 4바이트. 페이로드는 ping 바이트로 채운다 */
function frame(size: number, mask = false): Buffer {
  const first = (size < 126 ? size : size < 65_536 ? 126 : 127) | (mask ? 0x80 : 0);
  const ext = size < 126 ? [] : size < 65_536 ? [size >> 8, size & 0xff] : [0, 0, 0, 0, (size >>> 24) & 0xff, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff];
  return Buffer.concat([Buffer.from([0x81, first, ...ext]), Buffer.from(mask ? [1, 2, 3, 4] : []), Buffer.alloc(size, 0x89)]);
}

/** stream을 cut 바이트씩 넣으며 경계 판정이 틀린 자리를 모은다 */
function misjudged(stream: Buffer, ends: ReadonlySet<number>, cut: number): number[] {
  const t = new FrameTracker();
  const wrong: number[] = [];
  for (let at = 0; at < stream.length; ) {
    const next = Math.min(at + cut, stream.length);
    t._transform(stream.subarray(at, next), 'latin1', () => {});
    at = next;
    if (t.atBoundary !== ends.has(at)) wrong.push(at);
  }
  return wrong;
}

describe('FrameTracker', () => {
  it('어디서 잘려 와도 경계는 머리 끝과 프레임 끝에서만이다 — 7·16·64비트 길이, 마스크, 빈 프레임', () => {
    const frames = [frame(10), frame(300), frame(70_000), frame(0), frame(5, true), frame(125), frame(126), frame(65_536)];
    const ends = new Set<number>();
    let at = HEAD.length;
    ends.add(at);
    for (const f of frames) ends.add((at += f.length));
    const stream = Buffer.concat([HEAD, ...frames]);
    for (const cut of [1, 2, 3, 7, 64, 4096, stream.length]) expect(misjudged(stream, ends, cut), `cut ${cut}`).toEqual([]);
  });

  it('101이 아닌 응답에는 경계가 없다 — ping을 끼우지 않는다', () => {
    const refused = Buffer.from('HTTP/1.1 401 Unauthorized\r\ncontent-length: 2\r\n\r\n{}', 'latin1');
    expect(misjudged(Buffer.concat([refused, frame(10)]), new Set(), 1)).toEqual([]);
  });
});
