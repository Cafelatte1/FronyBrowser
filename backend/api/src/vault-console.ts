/**
 * 금고 화면의 파일 (ABR-026) — backend/api/vault-console/의 정적 파일을 기동 때 한 번 읽어 둔다. 빌드 단계가 없다.
 * 요청 경로는 이 목록에서 찾기만 하므로 `..` 같은 경로로 폴더 밖의 파일에 닿을 길이 없다.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../vault-console/', import.meta.url));
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export type ConsoleFile = { readonly type: string; readonly body: Buffer };

function load(): ReadonlyMap<string, ConsoleFile> {
  const files = new Map<string, ConsoleFile>();
  for (const entry of readdirSync(ROOT, { recursive: true, withFileTypes: true })) {
    const type = TYPES[extname(entry.name)];
    if (!entry.isFile() || type === undefined) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(ROOT, path).split(sep).join('/'), { type, body: readFileSync(path) });
  }
  return files;
}

let files: ReadonlyMap<string, ConsoleFile> | null = null;

/** `index.html`, `main.js`, `ds/fonts/Pretendard-Regular.woff2` 같은 상대 경로. 없으면 undefined */
export function consoleFile(path: string): ConsoleFile | undefined {
  files ??= load();
  return files.get(path);
}
