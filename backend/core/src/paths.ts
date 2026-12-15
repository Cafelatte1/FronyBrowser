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
