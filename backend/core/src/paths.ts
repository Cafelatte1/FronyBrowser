/**
 * 데이터 디렉터리. AUTORO_DATA_DIR이 있으면 그것을 쓴다 — 런처에서 지정한다.
 * 없으면 Windows는 Frony 서버의 관례대로 %LOCALAPPDATA%\Frony\AutoroBrowser, 그 밖은 $XDG_DATA_HOME/autoro-browser
 * (XDG_DATA_HOME이 없으면 ~/.local/share/autoro-browser). 둘 다 알 수 없으면 ./data.
 * FronyBrowser v0의 %LOCALAPPDATA%\Frony\FronyBrowser\data는 쓰지 않는다 — 두 제품의 저장 로그인과
 * 감사 로그가 섞이면 안 된다.
 */

import { join } from 'node:path';

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const explicit = env['AUTORO_DATA_DIR'];
  if (explicit) return explicit;
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'];
    if (local) return join(local, 'Frony', 'AutoroBrowser');
  } else {
    const base = env['XDG_DATA_HOME'] || (env['HOME'] ? join(env['HOME'], '.local', 'share') : '');
    if (base) return join(base, 'autoro-browser');
  }
  return join(process.cwd(), 'data');
}

/**
 * npm으로 설치한 로컬 모드의 데이터 디렉터리 (ABR-049). FRONYBROWSER_DATA_DIR이 있으면 그것을 쓴다.
 * 서버의 AutoroBrowser와도, v0의 Frony\FronyBrowser와도 다른 폴더다 — 같은 기기에서 서버와 로컬을 같이 돌려도
 * 저장 로그인과 감사 로그가 섞이지 않는다. Windows %LOCALAPPDATA%\fronybrowser, macOS ~/Library/Application Support/fronybrowser,
 * 그 밖은 $XDG_DATA_HOME/fronybrowser (없으면 ~/.local/share/fronybrowser)
 */
export function localDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const explicit = env['FRONYBROWSER_DATA_DIR'];
  if (explicit) return explicit;
  if (platform === 'win32') {
    if (env['LOCALAPPDATA']) return join(env['LOCALAPPDATA'], 'fronybrowser');
  } else if (platform === 'darwin') {
    if (env['HOME']) return join(env['HOME'], 'Library', 'Application Support', 'fronybrowser');
  } else {
    const base = env['XDG_DATA_HOME'] || (env['HOME'] ? join(env['HOME'], '.local', 'share') : '');
    if (base) return join(base, 'fronybrowser');
  }
  return join(process.cwd(), 'fronybrowser-data');
}
