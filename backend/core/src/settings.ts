/**
 * 서버를 띄우는 런처의 환경변수 (ABR-019). 런처는 서버 기기의 git 밖 파일이고, 비밀은 거기에만 있다.
 *
 * 비밀은 셋이다 — `AB_SECRET_KEY`(게이트웨이와 나눈 비밀, 게이트웨이가 정한 이름), `AUTORO_STATE_KEY`(저장 로그인의
 * 키), `AUTORO_GRANT_KEY`(pay grant 검증 키). 읽은 뒤 main이 `process.env`에서 지운다 — 이 서버가 띄우는 Chrome과
 * 그 하위 프로세스는 물려받지 않는다. 비밀이 아닌 설정은 `AUTORO_SETTINGS`이고 환경에 남는다.
 */

/** 비밀이 아닌 `AUTORO_` 설정. 이름 검사에서 빼고, 읽은 뒤에도 환경에 남긴다 */
export const AUTORO_SETTINGS: ReadonlySet<string> = new Set([
  'AUTORO_DATA_DIR', 'AUTORO_PORT', 'AUTORO_SESSION_TTL', 'AUTORO_BROWSER_IDLE', 'AUTORO_WS_HOST', 'AUTORO_WS_PORT', 'AUTORO_VAULT_ACCOUNT',
  'AUTORO_VAULT_TTL', 'AUTORO_WS_PUBLIC_URL', 'AUTORO_WS_CAPS',
]);

/**
 * `AUTORO_WS_CAPS` — 계정마다 WS 채널에 동시에 붙을 수 있는 연결 수 (ABR-037). `<계정 UUID>=<수>`를 쉼표로 잇는다.
 * 목록에 없는 계정은 상한이 없다(메모리 하한만 본다). 틀린 항목이 하나라도 있으면 null — 조용히 버리면 그 계정이 상한 없이 열린다
 */
export function parseWsCaps(text: string): ReadonlyMap<string, number> | null {
  const caps = new Map<string, number>();
  for (const item of text.split(',').map((s) => s.trim()).filter((s) => s !== '')) {
    const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})=([1-9][0-9]*)$/i.exec(item);
    if (!m) return null;
    caps.set((m[1] as string).toLowerCase(), Number(m[2]));
  }
  return caps;
}

const GATEWAY_SECRET = 'AB_SECRET_KEY';
const STATE_KEY = 'AUTORO_STATE_KEY';
const GRANT_KEY = 'AUTORO_GRANT_KEY';

export type ServerSecrets = {
  /** 게이트웨이가 `X-Gateway-Secret`에 싣는 값. 없으면 서버는 뜨지 않는다 */
  readonly gatewaySecret: string | null;
  /** 저장 로그인 파일의 키 (규칙 11). 없으면 서버는 뜨지 않는다 */
  readonly stateKey: string | null;
  /** pay grant 검증 키 (규칙 13). 없으면 grant 키 fill은 전부 grant_invalid */
  readonly grantKey: string | null;
  /** 호출자가 `process.env`에서 지울 이름 — 비밀 셋과, 설정이 아닌 모든 `AUTORO_` 변수(오타 난 비밀일 수 있다) */
  readonly stripNames: ReadonlyArray<string>;
  /** `AUTORO_`로 시작하지만 알지 못하는 이름 — 경고용. 값은 싣지 않는다 */
  readonly unknownNames: ReadonlyArray<string>;
};

/** 순수 함수다 — 환경을 읽기만 한다. 지우는 것은 호출자(main)가 `stripNames`로 한다 */
export function readServerSecrets(env: Readonly<Record<string, string | undefined>>): ServerSecrets {
  const value = (name: string): string | null => (env[name] ? (env[name] as string) : null);
  const stripNames: string[] = [];
  const unknownNames: string[] = [];
  for (const name of Object.keys(env)) {
    if (name === GATEWAY_SECRET) stripNames.push(name);
    if (!name.startsWith('AUTORO_') || AUTORO_SETTINGS.has(name)) continue;
    stripNames.push(name);
    if (name !== STATE_KEY && name !== GRANT_KEY) unknownNames.push(name);
  }
  return { gatewaySecret: value(GATEWAY_SECRET), stateKey: value(STATE_KEY), grantKey: value(GRANT_KEY), stripNames, unknownNames };
}
