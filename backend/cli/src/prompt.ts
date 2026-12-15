/**
 * 터미널 숨김 입력 (ABR-024, FronyBrowser v0에서 가져왔다). 암호문구와 값은 인자·환경변수로 받지 않는다 — 프로세스
 * 목록과 셸 기록에 남는다. 줄은 인터페이스 하나가 받아 차례로 나눠 준다: 입력이 파이프로 오면 첫 덩어리에 여러 줄이
 * 함께 들어오기 때문이다.
 */

import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

let muted = false;
const echo = new Writable({
  write(chunk: Buffer | string, _enc, cb) {
    if (!muted) process.stderr.write(chunk);
    cb();
  },
});
const rl = createInterface({ input: process.stdin, output: echo, terminal: process.stdin.isTTY === true });
const lines: string[] = [];
const waiting: Array<(line: string | null) => void> = [];
rl.on('line', (line) => {
  const next = waiting.shift();
  if (next) next(line);
  else lines.push(line);
});
rl.on('close', () => {
  for (const next of waiting.splice(0)) next(null);
});

/** 입력이 끝났으면(EOF) null */
export function promptHidden(question: string): Promise<string | null> {
  process.stderr.write(question);
  muted = true;
  return new Promise((resolve) => {
    const done = (line: string | null) => {
      muted = false;
      process.stderr.write('\n');
      resolve(line);
    };
    const ready = lines.shift();
    if (ready !== undefined) done(ready);
    else waiting.push(done);
  });
}

export function closePrompt(): void {
  rl.close();
}
