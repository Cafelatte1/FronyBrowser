/**
 * 데이터 디렉터리 기본값. defaultDataDir는 env와 플랫폼을 인자로 받으므로 가짜 값으로 시험한다.
 */

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultDataDir } from '@autoro/core';

describe('defaultDataDir', () => {
  it('AUTORO_DATA_DIR이 있으면 그것이 이긴다', () => {
    expect(defaultDataDir({ AUTORO_DATA_DIR: '/srv/autoro', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32')).toBe('/srv/autoro');
  });

  it('Windows는 Frony 서버 관례대로 %LOCALAPPDATA%\\Frony\\AutoroBrowser', () => {
    const local = 'C:\\Users\\u\\AppData\\Local';
    expect(defaultDataDir({ LOCALAPPDATA: local }, 'win32')).toBe(join(local, 'Frony', 'AutoroBrowser'));
  });

  it('그 밖은 $XDG_DATA_HOME/autoro-browser', () => {
    expect(defaultDataDir({ XDG_DATA_HOME: '/x/data', HOME: '/home/u' }, 'linux')).toBe(join('/x/data', 'autoro-browser'));
  });

  it('XDG_DATA_HOME이 없으면 ~/.local/share/autoro-browser', () => {
    expect(defaultDataDir({ HOME: '/home/u' }, 'linux')).toBe(join('/home/u', '.local', 'share', 'autoro-browser'));
  });

  it('아무것도 알 수 없으면 ./data', () => {
    expect(defaultDataDir({}, 'linux')).toBe(join(process.cwd(), 'data'));
  });
});
