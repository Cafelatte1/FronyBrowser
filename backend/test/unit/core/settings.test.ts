/**
 * 런처의 환경변수 → 서버 비밀 (ABR-019). readServerSecrets는 순수 함수라 가짜 env 객체로 시험한다.
 */

import { describe, expect, it } from 'vitest';
import { readServerSecrets } from '@autoro/core';

describe('readServerSecrets', () => {
  it('게이트웨이 비밀·STATE·GRANT 키를 읽고, 셋 다 환경에서 지울 이름이다', () => {
    const s = readServerSecrets({ AB_SECRET_KEY: 'gw', AUTORO_STATE_KEY: 'sk', AUTORO_GRANT_KEY: 'gk' });
    expect(s).toMatchObject({ gatewaySecret: 'gw', stateKey: 'sk', grantKey: 'gk' });
    expect([...s.stripNames].sort()).toEqual(['AB_SECRET_KEY', 'AUTORO_GRANT_KEY', 'AUTORO_STATE_KEY']);
    expect(s.unknownNames).toEqual([]);
  });

  it('빈 값은 없는 것(null)이다', () => {
    const s = readServerSecrets({ AB_SECRET_KEY: '', AUTORO_STATE_KEY: '', AUTORO_GRANT_KEY: '' });
    expect(s).toMatchObject({ gatewaySecret: null, stateKey: null, grantKey: null });
    expect(readServerSecrets({})).toMatchObject({ gatewaySecret: null, stateKey: null, grantKey: null });
  });

  it('설정은 비밀이 아니다 — 지우지도 모르는 이름으로 알리지도 않는다', () => {
    const s = readServerSecrets({ AUTORO_DATA_DIR: 'D:\\x', AUTORO_PORT: '9440', AUTORO_SESSION_TTL: '15m', AUTORO_BROWSER_IDLE: '5m', AUTORO_WS_HOST: '100.64.0.1', AUTORO_WS_PORT: '9441', AUTORO_VAULT_ACCOUNT: '7a1d3e5b-2c4f-4b6a-8d0e-1f3a5c7e9b2d', AUTORO_VAULT_TTL: '30d' });
    expect(s.stripNames).toEqual([]);
    expect(s.unknownNames).toEqual([]);
  });

  it('모르는 AUTORO_ 이름은 알리고 지운다 — 오타 난 비밀이거나 env 금고 시절의 값일 수 있다', () => {
    const s = readServerSecrets({ AUTORO_COUPANG_PW: 'hunter22', AUTORO_PROXY: 'socks5://h:1' });
    expect(s.unknownNames).toEqual(['AUTORO_COUPANG_PW', 'AUTORO_PROXY']);
    expect(s.stripNames).toEqual(['AUTORO_COUPANG_PW', 'AUTORO_PROXY']);
  });

  it('접두가 없는 다른 변수는 건드리지 않는다', () => {
    const s = readServerSecrets({ PATH: 'x', FRONY_KEY: 'k' });
    expect(s.stripNames).toEqual([]);
    expect(s.unknownNames).toEqual([]);
  });
});
