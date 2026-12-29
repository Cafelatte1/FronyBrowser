/**
 * 소비자(에이전트·미래 프로그램 소비자)가 의존하는 요청/응답 스키마.
 *
 * v1에서 동작하지 않는 필드(`onApproval`)도 여기 들어 있다.
 * 나중에 추가하면 모든 소비자가 깨지므로, 계약은 처음부터 최종형이다.
 */

import type { KeypadResolver } from './keypad-sprite.js';
import type { ApprovalToken, PageInfo, Ref, SessionId, TargetKind, SnapshotOptions } from './types.js';

// ─────────────────────────────────────────────────────────────
// 세션
// ─────────────────────────────────────────────────────────────

export type SessionBeginRequest = {
  /**
   * 이 세션이 타겟하는 사이트의 origin (scheme+host[+port], 정확 일치). 필수.
   * 세션 = origin 하나: 여기서 배타 리스·주입할 로그인 세션이 정해진다.
   * navigate는 이 origin 안에서만 허용된다. 페이지가 스스로 옮기는 리디렉트(PG·소셜 로그인·카드사)는 예외다.
   */
  readonly origin: string;
  /** 세션의 주인 에이전트 이름 — 호출자가 정하는 역할 이름("groceries"). 인증이 아니라 협조하는 에이전트끼리의 소유 표시다 (ABR-014). PII 금지 — 감사 로그에 그대로 남는다 */
  readonly agent: string;
  /** 타겟 종류. 기본 'browser'. 등록되지 않은 kind는 bad_request (FWL-037) */
  readonly kind?: TargetKind;
  /** 호출자의 불투명 문자열. PII 금지. 감사 로그에 그대로 기록된다 */
  readonly traceId?: string;
  /**
   * 승인이 필요해졌을 때의 동작.
   * `wait` — 대화형. 사람이 곧 누를 것으로 기대한다
   * `fail_fast` — 무인 배치. 즉시 실패시키고 나중에 재시도한다
   */
  readonly onApproval?: 'wait' | 'fail_fast';
};

export type SessionBeginResponse = {
  readonly sessionId: SessionId;
  /** 이 origin의 저장 로그인 컨텍스트를 주입했는가 (FWL-046). 만료됐을 수 있으니 로그인 여부는 에이전트가 페이지에서 확인한다 */
  readonly storedLogin: boolean;
};

/**
 * 세션 이어받기용 상태 조회 (FWL-008). 호출 클라이언트 소유 세션만 보이고, session_list는 에이전트 이름으로 한 번 더 거른다 (ABR-014).
 * URL은 값이 아니라 위치 정보지만, 값이 URL에 박힌 페이지에 대비해
 * egress 스크러버는 그대로 통과시킨다.
 */
export type SessionSummary = {
  readonly sessionId: SessionId;
  readonly createdAt: number;
  readonly ttlRemainingMs: number;
  /** begin에서 확정된 타겟 origin과 타겟 종류 */
  readonly origin: string;
  readonly kind: TargetKind;
};

export type SessionEndRequest = {
  readonly sessionId: SessionId;
  /**
   * 사이트의 로그인 표식이 보이는 상태로 마쳤으면 true → 로그인 쿠키를 재저장한다.
   * 로그인 화면·차단 페이지를 봤거나 모르면 false/생략 → 저장하지 않는다.
   */
  readonly loggedIn?: boolean;
};

/** 이 에이전트 이름으로 시작한 세션만 돌려준다 (ABR-014) */
export type SessionListRequest = { readonly agent: string };

export type SessionListResponse = { readonly sessions: ReadonlyArray<SessionSummary> };

export type SessionStatusResponse = SessionSummary & {
  readonly url: string;
  /** 브라우저 타겟만 낸다. 열린 페이지 목록 — current가 지금 액션이 가는 페이지 */
  readonly pages?: ReadonlyArray<PageInfo>;
  readonly snapshotGen: number;
};

// ─────────────────────────────────────────────────────────────
// 액션
// ─────────────────────────────────────────────────────────────

export type FillRequest = {
  readonly sessionId: SessionId;
  readonly ref: Ref;
  /** `{{vault:key}}` 플레이스홀더를 포함할 수 있다. 실제 값은 서버에서만 치환된다 */
  readonly value: string;
  /** 신뢰하는 grant 발급자(호출 서비스)가 발급한 pay grant. 볼트에서 grant 플래그가 켜진 키에만 필요. 불투명 문자열 */
  readonly grant?: string;
  /**
   * 보안 키패드 (FWL-033/038). 값을 타이핑하는 대신 서버가 자릿수마다 버튼을 누른다.
   * 셀렉터는 사이트 지식이라 호출자가 넘긴다 (FWL-055). 값은 한 개의 vault 키여야 하고 숫자만 허용된다
   */
  readonly keypad?: KeypadSpec;
};

/** true: 서버가 키를 스스로 찾는다 (ABR-032). 객체는 서버가 혼자 못 읽는 키패드를 위한 호출자의 셀렉터다 */
export type KeypadSpec =
  | true
  | { readonly digitSelector: string }
  /** template: 운영자가 이 서버에 둔 글리프 템플릿 이름 (`keypads/<name>.json`, FWL-073). 없으면 내장 템플릿 */
  | { readonly keySelector: string; readonly cellSelector: string; readonly resolver: KeypadResolver; readonly template?: string };

/** 값은 절대 반환하지 않는다. 키 이름과 길이뿐이다 */
export type FillResponse = {
  readonly filledFrom: string | null;
  readonly len: number;
  /** Test Mode가 입력을 건너뛰었다 — grant는 검증·소모했지만 아무것도 입력하지 않았다 (ABR-030) */
  readonly dryRun?: true;
};

export type ClickRequest = { readonly sessionId: SessionId; readonly ref: Ref };
export type NavigateRequest = { readonly sessionId: SessionId; readonly url: string };
export type SnapshotRequest = { readonly sessionId: SessionId } & SnapshotOptions;

// ─────────────────────────────────────────────────────────────
// 승인 (v2)
// ─────────────────────────────────────────────────────────────

/**
 * 액션은 블로킹하지 않는다. 승인이 필요하면 토큰을 즉시 반환하고,
 * 호출자가 `approval_wait`로 따로 기다린다 (6절).
 */
export type PendingApproval = {
  readonly status: 'pending_approval';
  readonly token: ApprovalToken;
  readonly reason: string;
};

export type ApprovalWaitRequest = {
  readonly token: ApprovalToken;
  /** 서버가 `wait_max`로 상한을 건다. 초과하면 still_pending */
  readonly timeoutMs?: number;
};

export type ApprovalWaitResponse =
  | { readonly status: 'granted' }
  | { readonly status: 'denied' }
  | { readonly status: 'expired' }
  | { readonly status: 'still_pending' };

// ─────────────────────────────────────────────────────────────
// 금고
// ─────────────────────────────────────────────────────────────

/**
 * 키 이름·타입·grant·사이트만 — 값도 길이도 싣지 않는다. 사이트가 null인 키는 어느 사이트에서나 채운다.
 * vaultOpen은 이 계정의 금고가 열려 있는지다. false면 keys는 비어 있고 금고 키 fill은 vault_not_open이다
 */
export type VaultListResponse = {
  readonly vaultOpen: boolean;
  /** Test Mode가 켜져 있다 — grant 키의 fill은 입력하지 않는다 (ABR-030). 금고가 없는 계정은 늘 false다 */
  readonly testMode: boolean;
  readonly keys: ReadonlyArray<{ name: string; type: string; grant: boolean; site: string | null }>;
  /** 제공자로 로그인하는 사이트 — 사용자가 금고 화면에서 고른 것이 있을 때만 (ABR-051) */
  readonly signInWith?: ReadonlyArray<{ site: string; provider: string }>;
  /** 다음에 할 일 — grant를 '허용 안 됨'으로 읽고 로그인을 건너뛴 에이전트가 있었다 (ABR-048) */
  readonly next: string;
};
