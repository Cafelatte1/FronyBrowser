/**
 * 저장 로그인 암호 (ABR-005) — AES-256-GCM 왕복, 키·변조 검출, IV 재사용 없음, 키 유도와 계정별 키 (ABR-019).
 */

import { aesGcm, deriveClientKey, deriveStateKey } from '@autoro/core';
import { describe, expect, it } from 'vitest';

const KEY = Buffer.alloc(32, 1);
const PLAIN = Buffer.from('{"cookies":[{"name":"sid","value":"SECRET-SESSION-VALUE"}]}', 'utf8');

describe('aesGcm', () => {
  it('같은 키로 되돌아오고, 암호문에 평문이 보이지 않는다', () => {
    const blob = aesGcm.protect(PLAIN, KEY);
    expect(blob.includes(Buffer.from('SECRET-SESSION-VALUE'))).toBe(false);
    expect(aesGcm.unprotect(blob, KEY).equals(PLAIN)).toBe(true);
  });

  it('다른 키는 던진다', () => {
    const blob = aesGcm.protect(PLAIN, KEY);
    expect(() => aesGcm.unprotect(blob, Buffer.alloc(32, 2))).toThrow();
  });

  it('한 바이트라도 바뀌면 던진다 — 태그가 파일 전체를 묶는다', () => {
    const blob = aesGcm.protect(PLAIN, KEY);
    const tampered = Buffer.from(blob);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 1, tampered.length - 1);
    expect(() => aesGcm.unprotect(tampered, KEY)).toThrow();
  });

  it('같은 평문을 두 번 써도 결과가 다르다 — IV를 매번 새로 뽑는다', () => {
    expect(aesGcm.protect(PLAIN, KEY).equals(aesGcm.protect(PLAIN, KEY))).toBe(false);
  });

  it('형식 머리가 없는 파일(예: FronyBrowser v0의 DPAPI 블롭)은 던진다', () => {
    expect(() => aesGcm.unprotect(Buffer.from('not-a-real-blob'), KEY)).toThrow();
  });
});

describe('deriveStateKey', () => {
  it('같은 문자열은 늘 같은 32바이트 키, 다른 문자열은 다른 키', () => {
    const a = deriveStateKey('a long random string');
    expect(a).toHaveLength(32);
    expect(deriveStateKey('a long random string').equals(a)).toBe(true);
    expect(deriveStateKey('another string').equals(a)).toBe(false);
  });
});

describe('deriveClientKey (ABR-019)', () => {
  it('계정마다 다른 32바이트 키 — 한 계정의 파일은 다른 계정 키로 열리지 않는다', () => {
    const master = deriveStateKey('a long random string');
    const a = deriveClientKey(master, 'account-a');
    expect(a).toHaveLength(32);
    expect(deriveClientKey(master, 'account-a').equals(a)).toBe(true);
    expect(deriveClientKey(master, 'account-b').equals(a)).toBe(false);
    expect(() => aesGcm.unprotect(aesGcm.protect(PLAIN, a), deriveClientKey(master, 'account-b'))).toThrow();
  });
});
