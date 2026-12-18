/**
 * 데이터 디렉터리 기본값. defaultDataDir는 env와 플랫폼을 인자로 받으므로 가짜 값으로 시험한다.
 */

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultDataDir, localDataDir } from '@autoro/core';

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

describe('localDataDir (ABR-049)', () => {
  it('FRONYBROWSER_DATA_DIR이 이기고, 서버의 AUTORO_DATA_DIR은 보지 않는다', () => {
    expect(localDataDir({ FRONYBROWSER_DATA_DIR: '/d', AUTORO_DATA_DIR: '/srv/autoro' }, 'linux')).toBe('/d');
    expect(localDataDir({ AUTORO_DATA_DIR: '/srv/autoro', HOME: '/home/u' }, 'linux')).toBe(join('/home/u', '.local', 'share', 'fronybrowser'));
  });

  it('Windows는 %LOCALAPPDATA%\\fronybrowser — 서버의 Frony\\AutoroBrowser와 다른 폴더다', () => {
    const local = 'C:\\Users\\u\\AppData\\Local';
    expect(localDataDir({ LOCALAPPDATA: local }, 'win32')).toBe(join(local, 'fronybrowser'));
    expect(localDataDir({ LOCALAPPDATA: local }, 'win32')).not.toBe(defaultDataDir({ LOCALAPPDATA: local }, 'win32'));
  });

  it('macOS는 ~/Library/Application Support/fronybrowser', () => {
    expect(localDataDir({ HOME: '/Users/u' }, 'darwin')).toBe(join('/Users/u', 'Library', 'Application Support', 'fronybrowser'));
  });

  it('Linux는 $XDG_DATA_HOME/fronybrowser', () => {
    expect(localDataDir({ XDG_DATA_HOME: '/x/data', HOME: '/home/u' }, 'linux')).toBe(join('/x/data', 'fronybrowser'));
  });
});
