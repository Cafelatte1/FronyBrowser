/**
 * 세션 발급·리스·TTL. 브라우저는 모른다.
 *
 * 세션 id는 서버가 발급한다 (규칙 8) — 호출자가 정하면 다른 호출자가
 * 추측·재사용해 남의 브라우저 세션에 올라탈 수 있다.
 *
 * 세션은 계정(client — 게이트웨이가 보증한 계정 id) 하나에 속한다 (ABR-019). 리스와 에이전트 규칙은 모두
 * 그 계정 안에서만 판정한다: 계정마다 브라우저 컨텍스트와 저장 로그인이 따로라, 다른 계정이 같은 origin에
 * 있어도 서로의 장바구니를 건드리지 않는다.
 *
 * 세션 = 타겟 origin 하나 (FWL-017). 리스는 begin에서 잡고 end/TTL에서 풀린다.
 * 한 계정의 같은 origin에 두 세션이 동시에 들어가지 않는다 (5절). 대기열은 두지 않는다 (8.5).
 * 같은 에이전트의 세션이 그 origin을 쥐고 있으면 그 세션을 끝내고 이어받는다
 * (FWL-036, ABR-014에서 좁힘) — 에이전트가 sessionId를 잃은 세션이 TTL까지 origin을 막지 않게.
 * 다른 에이전트의 세션이 그 origin을 쥐고 있으면 lease_conflict다. 에이전트는 세션을 하나만 쥔다 —
 * 세션이 열린 채로 다른 origin에 begin하면 agent_session_open이다.
 * 서버는 프로세스 하나라 이 판정은 이 메모리에서 끝난다.
 */

import { randomBytes } from 'node:crypto';
import type { SessionBeginRequest } from './contract.js';
import type { LaunchProfile, SessionId, TargetKind } from './types.js';

export type Session = {
  readonly id: SessionId;
  /** 세션의 주인 계정 — 게이트웨이가 보증한 계정 id. 세션 경계다 */
  readonly client: string;
  /** 세션의 주인 에이전트 이름 (ABR-014) — req.agent. 계정 안에서만 의미가 있다 */
  readonly agent: string;
  readonly request: SessionBeginRequest;
  readonly createdAt: number;
  /** begin에서 확정된 타겟 origin. 이 세션이 계정 안에서 배타 리스를 쥔 유일한 origin이다 */
  readonly origin: string;
  /** 세션이 붙은 타겟 종류 = profile.kind. 핸들러가 이걸로 ActionTarget을 고른다 (FWL-037) */
  readonly kind: TargetKind;
  /** begin에서 확정된 기동 프로필 — 지금은 타겟 종류뿐이다 */
  readonly profile: LaunchProfile;
  /** 이 시각이 지나면 만료. touch로 연장된다 */
  readonly expiresAt: number;
};

export type SessionEndReason = 'normal' | 'ttl' | 'error' | 'replaced';

export type BeginResult =
  /** replaced: 같은 에이전트가 쥐고 있던 이 origin의 이전 세션 — 스토어에서는 이미 빠졌고 호출자가 타겟을 닫는다 */
  | { readonly ok: true; readonly session: Session; readonly replaced?: Session }
  | { readonly ok: false; readonly code: 'lease_conflict'; readonly holder: Session }
  | { readonly ok: false; readonly code: 'agent_session_open'; readonly open: Session };

export interface SessionStore {
  /** req.origin의 리스를 여기서 잡는다. 같은 계정의 다른 에이전트가 점유 중이면 lease_conflict — 브라우저를 띄우기 전에 안다 */
  begin(client: string, req: SessionBeginRequest, profile: LaunchProfile): BeginResult;
  /** TTL이 지난 세션은 undefined. 지우지는 않는다 — 닫는 건 sweepExpired다 */
  get(id: SessionId): Session | undefined;
  /** 해당 계정의 살아 있는 세션만 — 세션 경계는 여기서도 유지된다 */
  listByClient(client: string): ReadonlyArray<Session>;
  end(id: SessionId, reason: SessionEndReason): Session | undefined;
  /** 세션이 살아 움직인다는 신호 — TTL을 연장한다 (승인 대기 중 죽으면 안 된다) */
  touch(id: SessionId): void;
  /** 스윕 — 만료된 세션을 스토어에서 빼고 돌려준다. 닫힌 세션 정리 콜백(브라우저 컨텍스트 등)에 쓴다 */
  sweepExpired(): ReadonlyArray<Session>;
}

export type SessionStoreOptions = {
  readonly ttlMs: number;
  readonly now?: () => number;
};

type MutableSession = Omit<Session, 'expiresAt'> & { expiresAt: number };

export function createSessionStore(opts: SessionStoreOptions): SessionStore {
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, MutableSession>();

  // 만료를 보기만 한다 — 여기서 지우면 sweepExpired가 못 보고 브라우저 컨텍스트가 샌다
  const live = (s: MutableSession): boolean => now() < s.expiresAt;

  return {
    begin(client, req, profile) {
      const mine = [...sessions.values()].filter((s) => s.client === client && live(s));
      // 에이전트는 세션을 하나만 쥔다 (ABR-014) — 다른 origin의 세션이 열려 있으면 거절한다
      const open = mine.find((s) => s.agent === req.agent && s.origin !== req.origin);
      if (open) return { ok: false, code: 'agent_session_open', open };
      const holder = mine.find((s) => s.origin === req.origin && s.agent !== req.agent);
      if (holder) return { ok: false, code: 'lease_conflict', holder };
      // 같은 에이전트 — 이전 세션을 끝내고 이어받는다 (FWL-036)
      const replaced = mine.find((s) => s.origin === req.origin && s.agent === req.agent);
      if (replaced) sessions.delete(replaced.id);

      const id = `s_${randomBytes(16).toString('hex')}` as SessionId;
      const createdAt = now();
      const session: MutableSession = {
        id,
        client,
        agent: req.agent,
        request: req,
        createdAt,
        origin: req.origin,
        kind: profile.kind,
        profile,
        expiresAt: createdAt + opts.ttlMs,
      };
      sessions.set(id, session);
      return replaced ? { ok: true, session, replaced } : { ok: true, session };
    },

    get(id) {
      const s = sessions.get(id);
      return s && live(s) ? s : undefined;
    },

    listByClient(client) {
      return [...sessions.values()].filter((s) => s.client === client && live(s));
    },

    end(id, _reason) {
      const s = sessions.get(id);
      if (!s) return undefined;
      sessions.delete(id);
      return s;
    },

    touch(id) {
      const s = sessions.get(id);
      if (s && live(s)) s.expiresAt = now() + opts.ttlMs;
    },

    sweepExpired() {
      const out = [...sessions.values()].filter((s) => !live(s));
      for (const s of out) sessions.delete(s.id);
      return out;
    },
  };
}
