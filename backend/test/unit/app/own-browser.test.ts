/**
 * 규칙 14 (ABR-012) — 이 프로세스가 띄우지 않은 브라우저에는 붙지 않는다.
 *
 * 붙는 길은 둘이다: 떠 있는 브라우저에 CDP로 연결하거나, 사용자의 기존 프로필 폴더로 브라우저를 띄우거나.
 * 둘 다 호스트 브라우저의 로그인된 세션 전부를 이 서버의 호출자에게 넘긴다. 소스 어디에도 그 API가 없어야 한다.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const BACKEND = fileURLToPath(new URL('../../../', import.meta.url));
const ATTACH = /connectOverCDP|\b(?:chromium|firefox|webkit)\s*\.\s*connect\b|launchPersistentContext|userDataDir|remote-debugging|DevToolsActivePort/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return e.name.endsWith('.ts') ? [p] : [];
  });
}

describe('규칙 14', () => {
  it('backend/*/src 어디에도 기존 브라우저에 붙는 API가 없다', () => {
    const files = readdirSync(BACKEND, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'test')
      .flatMap((e) => sources(join(BACKEND, e.name, 'src')));
    expect(files.length).toBeGreaterThan(10);
    const hits = files.flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) => (ATTACH.test(line) ? [`${f}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
