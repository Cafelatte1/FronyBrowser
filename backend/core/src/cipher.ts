/**
 * 저장 로그인 파일의 암호 (규칙 11, ABR-005).
 *
 * AES-256-GCM이다. 파일 하나 = `A1`(형식 2바이트) | IV 12바이트 | 태그 16바이트 | 암호문. IV는 쓸 때마다 새로
 * 뽑는다 — 같은 키로 같은 IV를 두 번 쓰는 순간 GCM은 무너진다. 태그가 맞지 않으면(키가 다르거나 파일이
 * 바뀌었으면) 예외를 던지고, 호출자는 그것을 "저장 로그인 없음"으로 다룬다.
 *
 * 키는 `AUTORO_STATE_KEY`에서 `deriveStateKey`로 한 번 만들고, 계정마다 `deriveClientKey`로 나눈다. 키가 파일과
 * 다른 곳(런처의 환경변수)에 있다는 것이 이 암호가 막는 것의 전부다: 데이터 폴더만 가져간 쪽은 쿠키를 읽지
 * 못한다. 런처를 읽을 수 있는 쪽은 막지 못한다.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scryptSync } from 'node:crypto';

/** 저장 파일 암복호화의 주입점 — 실제 구현과 테스트용 가짜가 같은 모양을 따른다 */
export type Cipher = {
  protect(plaintext: Buffer, key: Buffer): Buffer;
  unprotect(blob: Buffer, key: Buffer): Buffer;
};

const MAGIC = Buffer.from('A1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER = MAGIC.length + IV_BYTES + TAG_BYTES;

export const aesGcm: Cipher = {
  protect(plaintext, key) {
    const iv = randomBytes(IV_BYTES);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(plaintext), c.final()]);
    return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
  },
  unprotect(blob, key) {
    if (blob.length < HEADER || !blob.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('stored login: unknown format');
    const iv = blob.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
    const tag = blob.subarray(MAGIC.length + IV_BYTES, HEADER);
    const d = createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(blob.subarray(HEADER)), d.final()]);
  },
};

/**
 * `AUTORO_STATE_KEY` → 32바이트 키. scrypt인 이유는 운영자가 짧은 문자열을 넣었을 때, 파일만 가져간 쪽의
 * 대입 비용을 높이기 위해서다. 솔트는 고정이다 — 같은 문자열에서 늘 같은 키가 나와야 다른 프로세스가 쓴
 * 파일을 연다. 기동 때 한 번만 부른다 (~100ms).
 */
export function deriveStateKey(secret: string): Buffer {
  return scryptSync(secret, 'autoro-browser/stored-login/v1', 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

/**
 * 계정 하나의 저장 로그인 키 (ABR-019). 저장 로그인은 계정마다 따로 암호화한다 — 한 계정의 파일을 다른 계정
 * 폴더로 옮겨도 열리지 않는다. 계정 id는 비밀이 아니고 기동 키가 비밀이므로 HKDF 한 번이면 된다
 */
export function deriveClientKey(stateKey: Buffer, client: string): Buffer {
  return Buffer.from(hkdfSync('sha256', stateKey, Buffer.alloc(0), `autoro-browser/stored-login/client/${client}`, 32));
}
