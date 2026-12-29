/**
 * 운영자 금고의 관리 (ABR-024). http.ts의 /vault/* 경로가 부르고, 그 경로는 이 기기와 테일넷에서만 닿는다 (규칙 10, ABR-025).
 *
 * 금고는 계정 하나(`AUTORO_VAULT_ACCOUNT`, 운영자의 회사)의 것이다 — 사용자 결정 2026-10-16. 금고 파일을 읽고 쓰는
 * 것은 서버 프로세스다: 열린 금고가 이 프로세스 메모리에 있으므로, 금고 화면과 CLI는 암호문구와 값을 넘기기만 한다
 * (core/src/vault-file.ts). 암호문구를 증명한 요청은 금고를 연다 — unlock은 물론 set·grant·rm도
 * 바뀐 내용으로 연다. 열 때마다 `ttlMs` 뒤에 저절로 잠기고 (ABR-029, 기본 30일), 재시작해도 잠긴다. 배포 재시작만
 * 인계 파일로 넘기고, 그때는 잠길 시각도 그대로 넘어간다.
 * 응답에는 값도 암호문구도 싣지 않는다 — 키 이름·타입·grant·사이트·라벨까지다.
 *
 * 암호문구를 받지 않는 것이 셋 있다 (FronyBrowser v0 콘솔과 같다, ABR-028). reset은 암호문구를 잊었을 때 쓰는 것이라
 * 받을 수가 없다 — 값은 읽지 못하고 지울 뿐이다. Test Mode와 플랫폼의 로그인 제공자(ABR-051)는 값이 아니라 서버의 설정이다.
 */

import { existsSync, rmSync } from 'node:fs';
import type { Audit, SignIn, SignInStore, TestMode, VaultEntry, VaultEntryInput, VaultStore } from '@autoro/core';
import { VAULT_KEY_NAME, VAULT_LABEL_MAX, consumeVaultHandoff, isSignIn, readVaultFile, vaultEntry, writeVaultFile, writeVaultHandoff } from '@autoro/core';

export type VaultAdminDeps = {
  /** 금고를 여는 계정 — 게이트웨이가 X-Customer-Id에 싣는 운영자 회사의 id */
  readonly account: string;
  readonly vaultFile: string;
  readonly handoffFile: string;
  readonly vaults: VaultStore;
  readonly audit: Audit;
  /** 기동 키 (`deriveStateKey`의 결과) — 금고 파일과 인계 파일의 키가 여기서 나온다 */
  readonly stateKey: Buffer;
  readonly testMode: TestMode;
  readonly signIn: SignInStore;
  /** 금고를 연 뒤 저절로 잠기기까지 (ABR-029, `AUTORO_VAULT_TTL`) — 암호문구를 증명한 요청마다 새로 센다 */
  readonly ttlMs: number;
  readonly now?: () => number;
};

/** set이 받는 항목 하나 — 사이트·타입·grant·라벨은 없으면 키 이름의 기본값이다 (vault.ts:vaultEntry) */
export type VaultItem = { readonly key: string; readonly value: string } & VaultEntryInput;

export type VaultAdminFailure = 'no_vault' | 'wrong_passphrase' | 'weak_passphrase' | 'bad_entry' | 'not_found' | 'locked' | 'slow_down';
export type VaultAdminResult = { readonly ok: true } | { readonly ok: false; readonly code: VaultAdminFailure; readonly message: string };

export type VaultStatus = {
  readonly account: string;
  /** 금고 파일이 있는가 — 없으면 첫 set이 만든다 */
  readonly exists: boolean;
  readonly open: boolean;
  /** 열려 있으면 저절로 잠길 시각 (epoch ms) — 화면이 남은 시간을 그린다 */
  readonly lockAt: number | null;
  /** 연 뒤 잠기기까지의 설정값 */
  readonly ttlMs: number;
  /** 열려 있을 때만 — 잠긴 파일의 키 이름은 암호문구 없이는 읽을 수 없다 */
  readonly keys: ReadonlyArray<{ name: string; type: string; grant: boolean; site: string | null; label: string }>;
  readonly testMode: { readonly on: boolean; readonly held: ReadonlyArray<string> };
  /** 제공자로 로그인하는 플랫폼 (ABR-051) */
  readonly signIn: ReadonlyArray<SignIn>;
};

export type VaultAdmin = ReturnType<typeof createVaultAdmin>;

/** 새 금고 파일의 암호문구 최소 길이 */
const PASSPHRASE_MIN = 8;
/** Test Mode에서 보류할 수 있는 키 수 — 금고 화면이 보내는 목록의 상한 */
const HELD_MAX = 200;
/**
 * 틀린 암호문구 뒤에 다음 시도를 받기까지 (ABR-025). 금고 화면은 테일넷 어디서나 닿으므로 대입을 초당 한 번 밑으로
 * 늦추고, 시도마다 서버를 0.1초쯤 멈추는 scrypt가 연달아 쌓이지 않게 한다
 */
const RETRY_AFTER_WRONG_MS = 3_000;

const failure = (code: VaultAdminFailure, message: string): VaultAdminResult => ({ ok: false, code, message });
const WRONG = failure('wrong_passphrase', 'the passphrase does not open the vault file');
const SLOW_DOWN = failure('slow_down', 'wait a few seconds after a wrong passphrase');
const NO_VAULT = failure('no_vault', 'there is no vault file yet; the first set creates it');
const NOT_FOUND = failure('not_found', 'the vault holds no such key');

type AdminEvent = 'vault_unlock' | 'vault_set' | 'vault_rm' | 'vault_grant' | 'vault_handoff' | 'vault_reset' | 'vault_test_mode' | 'vault_sign_in';

export function createVaultAdmin(deps: VaultAdminDeps) {
  const { account, vaultFile, handoffFile, vaults, audit, stateKey, testMode, signIn, ttlMs } = deps;
  const now = deps.now ?? Date.now;
  let retryAt = 0;
  /** 열려 있는 동안의 암호문구 — 재시작 인계에만 쓴다. 어떤 응답·로그에도 나가지 않는다 */
  let passphrase: string | null = null;
  /** 열려 있는 금고가 저절로 잠길 시각 */
  let lockAt: number | null = null;

  const record = (evt: AdminEvent, fields: Record<string, unknown>) =>
    audit.append({ evt, sid: null, client: account, traceId: null, origin: null, ...fields });

  function open(entries: ReadonlyMap<string, VaultEntry>, pass: string, until = now() + ttlMs): void {
    vaults.put(account, entries, until);
    passphrase = pass;
    lockAt = until;
  }

  /** 금고가 열려 있는가 — 저절로 잠겼으면 들고 있던 암호문구도 버린다 */
  function isOpen(): boolean {
    if (vaults.of(account) !== undefined) return true;
    passphrase = null;
    lockAt = null;
    return false;
  }

  /** 파일이 있으면 그 암호문구로 읽는다. 틀리면 null이고, 잠시 다음 시도를 받지 않는다 */
  function read(pass: string): Map<string, VaultEntry> | null {
    try {
      return readVaultFile(vaultFile, pass, stateKey);
    } catch {
      retryAt = now() + RETRY_AFTER_WRONG_MS;
      return null;
    }
  }

  const cooling = (): boolean => now() < retryAt;

  /**
   * 있는 금고 파일을 암호문구로 열어 바꾸고 다시 쓴다 — grant와 rm. change가 실패를 돌려주면 아무것도 쓰지 않는다
   */
  function rewrite(pass: string, evt: 'vault_grant' | 'vault_rm', fields: Record<string, unknown>, change: (entries: Map<string, VaultEntry>) => VaultAdminResult): VaultAdminResult {
    if (!existsSync(vaultFile)) return NO_VAULT;
    if (cooling()) return SLOW_DOWN;
    const entries = read(pass);
    if (entries === null) {
      record(evt, { ...fields, ok: false });
      return WRONG;
    }
    const changed = change(entries);
    if (!changed.ok) return changed;
    writeVaultFile(vaultFile, pass, entries, stateKey);
    open(entries, pass);
    record(evt, { ...fields, ok: true });
    return changed;
  }

  function unlock(pass: string, source: 'cli' | 'handoff', until?: number): VaultAdminResult {
    if (!existsSync(vaultFile)) return NO_VAULT;
    if (cooling()) return SLOW_DOWN;
    const entries = read(pass);
    record('vault_unlock', { ok: entries !== null, source, keys: entries?.size ?? 0 });
    if (entries === null) return WRONG;
    open(entries, pass, until);
    return { ok: true };
  }

  return {
    unlock: (pass: string): VaultAdminResult => unlock(pass, 'cli'),

    /**
     * 키를 넣거나 바꾼다 — 전부 쓰거나 하나도 쓰지 않는다 (금고 화면이 그룹을 한 번에 저장한다, ABR-026).
     * 항목이 없으면 금고 파일만 만든다(없을 때) — 화면의 "Create vault"다
     */
    set(pass: string, items: ReadonlyArray<VaultItem>): VaultAdminResult {
      const parsed: Array<[string, VaultEntry]> = [];
      for (const { key, value, ...input } of items) {
        const entry = vaultEntry(key, value, input);
        if (entry === null) {
          return failure('bad_entry', `${key.slice(0, 80)}: the key must be group.subject.field in lowercase, the value 1 to 1024 characters, the site an exact http(s) origin (required for .login.id, .login.password and .pay.pin), the type a known one, and the label at most ${VAULT_LABEL_MAX} characters`);
        }
        parsed.push([key, entry]);
      }
      const keys = parsed.map(([k]) => k);
      let entries: Map<string, VaultEntry> | null;
      if (existsSync(vaultFile)) {
        if (cooling()) return SLOW_DOWN;
        entries = read(pass);
        if (entries === null) {
          record('vault_set', { keys, ok: false });
          return WRONG;
        }
      } else {
        if (pass.length < PASSPHRASE_MIN) return failure('weak_passphrase', `a new vault needs a passphrase of at least ${PASSPHRASE_MIN} characters`);
        entries = new Map();
      }
      for (const [k, e] of parsed) entries.set(k, e);
      writeVaultFile(vaultFile, pass, entries, stateKey);
      open(entries, pass);
      record('vault_set', { keys, ok: true });
      return { ok: true };
    },

    /** 등록된 키의 grant 플래그를 바꾼다 — 값은 그대로다 (FronyBrowser v0의 /vault/grant) */
    grant: (pass: string, key: string, grant: boolean): VaultAdminResult =>
      rewrite(pass, 'vault_grant', { key, grant }, (entries) => {
        const entry = entries.get(key);
        if (entry === undefined) return NOT_FOUND;
        entries.set(key, { ...entry, grant });
        return { ok: true };
      }),

    /** 키들을 지운다 — 하나라도 없으면 아무것도 지우지 않는다. 금고 화면의 그룹 지우기가 여럿을 보낸다 */
    rm: (pass: string, keys: ReadonlyArray<string>): VaultAdminResult =>
      rewrite(pass, 'vault_rm', { keys }, (entries) => {
        if (keys.length === 0 || keys.some((k) => !entries.has(k))) return NOT_FOUND;
        for (const k of keys) entries.delete(k);
        return { ok: true };
      }),

    /** 금고 파일과 인계 파일을 지우고 금고를 닫는다. 암호문구를 잊었을 때를 위한 것이라 받지 않는다. 지운 키의 보류와 플랫폼의 제공자도 푼다 */
    reset(): VaultAdminResult {
      const existed = existsSync(vaultFile);
      rmSync(vaultFile, { force: true });
      rmSync(handoffFile, { force: true });
      vaults.drop(account);
      testMode.setHeld([]);
      signIn.clear();
      passphrase = null;
      lockAt = null;
      retryAt = 0;
      record('vault_reset', { existed });
      return { ok: true };
    },

    /** Test Mode를 켜고 끄거나 보류 키를 바꾼다 (FWL-035/056). 둘 다 주면 둘 다 */
    setTestMode(change: { readonly on?: boolean; readonly held?: ReadonlyArray<string> }): VaultAdminResult {
      if (change.held !== undefined && (change.held.length > HELD_MAX || change.held.some((k) => !VAULT_KEY_NAME.test(k)))) {
        return failure('bad_entry', `held takes at most ${HELD_MAX} key names of the form group.subject.field`);
      }
      if (change.on !== undefined) testMode.set(change.on);
      if (change.held !== undefined) testMode.setHeld(change.held);
      record('vault_test_mode', { on: testMode.get(), held: testMode.held() });
      return { ok: true };
    },

    /** 플랫폼이 로그인하는 제공자를 고른다 (ABR-051). null이면 자기 ID·비밀번호로 돌아간다 */
    setSignIn(platform: string, choice: { readonly provider: string; readonly site: string } | null): VaultAdminResult {
      if (choice === null) {
        signIn.clear(platform);
      } else {
        const next = { platform, ...choice };
        if (!isSignIn(next)) return failure('bad_entry', 'platform is a lowercase name, provider one of google, apple, kakao, naver, and site an exact http(s) origin');
        signIn.set(next);
      }
      record('vault_sign_in', { platform: platform.slice(0, 80), provider: choice?.provider ?? null });
      return { ok: true };
    },

    status(): VaultStatus {
      const open = isOpen();
      return {
        account,
        exists: existsSync(vaultFile),
        open,
        lockAt,
        ttlMs,
        keys: vaults.of(account)?.list() ?? [],
        testMode: { on: testMode.get(), held: testMode.held() },
        signIn: signIn.list(),
      };
    },

    /** 배포 재시작 직전에 부른다 (deploy.ps1). 다음 프로세스가 restore로 이어받는다 */
    handoff(): VaultAdminResult {
      if (!isOpen() || passphrase === null || lockAt === null) return failure('locked', 'the vault is not open, so there is nothing to hand over');
      writeVaultHandoff(handoffFile, passphrase, now(), stateKey, lockAt);
      record('vault_handoff', {});
      return { ok: true };
    },

    /**
     * 기동 때 한 번 — 직전 프로세스가 남긴 인계가 있으면 금고를 연다. 연 키 수, 열지 못했으면 null.
     * 잠길 시각은 넘겨받은 그대로다 — 이 프로세스의 설정이 더 짧으면 그것까지. 그 시각이 지났으면 열지 않는다
     */
    restore(): number | null {
      const handed = consumeVaultHandoff(handoffFile, now(), stateKey);
      if (handed === null) return null;
      const until = Math.min(handed.lockAt ?? Infinity, now() + ttlMs);
      if (until <= now() || !unlock(handed.passphrase, 'handoff', until).ok) return null;
      return vaults.of(account)?.list().length ?? 0;
    },
  };
}
