/**
 * 브라우저 수명주기 (8.5).
 *
 * Browser는 헤드풀 Google Chrome 하나, BrowserContext는 세션당 하나다.
 * 마지막 컨텍스트가 닫히고 idleMs 동안 새 컨텍스트가 없으면 Browser를 닫는다 (FWL-036) —
 * 다음 open이 다시 띄운다
 *
 * trace / video / HAR을 절대 켜지 않는다 (규칙 6) — 컨텍스트를 지키고
 * 디스크로 새는 최악의 경우다. newContext 옵션에 recordVideo/recordHar를
 * 추가하는 변경은 리뷰에서 반드시 걸러야 한다.
 *
 * WS 채널(ABR-022)이 연결마다 띄우는 브라우저도 여기서 같은 옵션으로 띄운다 (launchBrowserServer).
 *
 * 브라우저는 언제나 여기서 새로 띄우고, 빈 임시 프로필로 시작한다 (규칙 14). 이미 떠 있는 브라우저에 CDP로
 * 붙거나 기존 프로필 폴더로 띄우면 그 브라우저가 로그인해 둔 모든 사이트가 이 서버의 호출자 손에 들어간다 —
 * 세션이 임대하는 한 origin을 훨씬 넘는다. unit/app/own-browser.test.ts가 그 API 이름을 막는다.
 */

import type { SessionId } from '@autoro/core';
import type { Browser, BrowserContext, BrowserContextOptions, LaunchOptions, Page } from 'patchright';
import { chromium } from 'patchright';

export type StorageState = BrowserContextOptions['storageState'];

export type SessionBrowser = {
  readonly context: BrowserContext;
  readonly page: Page;
};

export interface BrowserPool {
  /** 브라우저를 못 띄우면 BrowserUnavailableError */
  open(sessionId: SessionId, storageState?: StorageState): Promise<SessionBrowser>;
  get(sessionId: SessionId): SessionBrowser | undefined;
  close(sessionId: SessionId): Promise<void>;
  /** 살아 있는 Browser 인스턴스 수(0 또는 1) — idle 종료 확인용 */
  browserCount(): number;
  shutdown(): Promise<void>;
}

export type BrowserPoolOptions = {
  /** 마지막 컨텍스트가 닫힌 뒤 Browser를 유지하는 시간. 기본 5분 */
  readonly idleMs?: number;
  /** 테스트 전용: Google Chrome 대신 번들 Chromium을 headless로 띄운다. 서버(main.ts)는 절대 켜지 않는다 */
  readonly testLaunch?: boolean;
  /** npm 로컬 모드 (ABR-049): 사용자의 PC이므로 한국 로캘·서울 시간을 덮어씌우지 않고 그 PC의 것을 그대로 쓴다 */
  readonly local?: boolean;
};

/**
 * 브라우저를 못 띄운 이유 (FWL-063). 호출자에게는 안 나간다 — 에이전트가 고칠 수 있는 게 아니다.
 * 운영자가 보는 감사 로그에만 남는다.
 */
export type LaunchFailure = 'not_installed' | 'launch_failed';

export class BrowserUnavailableError extends Error {
  constructor(readonly reason: LaunchFailure = 'launch_failed') {
    super('browser unavailable');
  }
}

// 한국 사용자 PC처럼 뜨게 하는 것은 에뮬레이션이 아니라 Chrome 프로세스의 환경이다 (2026-09-30 Debian 13 · Chrome 154 실측): Linux Chrome은 --lang을 무시하고, 이 env만으로 navigator.language ko-KR · 시간대 Asia/Seoul · Accept-Language ko-KR,ko;q=0.9,…가 나온다. process.env는 main.ts가 서버 비밀을 이미 지운 뒤다
const KR_ENV = { TZ: 'Asia/Seoul', LANG: 'ko_KR.UTF-8', LANGUAGE: 'ko' };

/** MCP 세션의 브라우저와 WS 채널의 브라우저가 같은 옵션으로 뜬다. local이면 로캘·시간대는 그 PC의 것이다 (ABR-049) */
function launchOptions(testLaunch: boolean, local = false): LaunchOptions {
  // navigator.webdriver: --enable-automation을 빼는 것만으로는 headful 실제 Chrome에서도 true다 (2026-09-04 실측).
  // AutomationControlled를 끄면 headful·headless 모두 false — 봇 매니저가 로그인 페이지에서 가장 먼저 보는 값
  return testLaunch
    ? {
      headless: true,
      ignoreDefaultArgs: ['--enable-automation'],
      args: ['--disable-blink-features=AutomationControlled'],
    }
    : {
      channel: 'chrome',
      headless: false,
      env: local ? { ...process.env } : { ...process.env, ...KR_ENV },
      ignoreDefaultArgs: ['--enable-automation'],
      // 창 크기도 에뮬레이션이 아니라 기동 인자다. 그냥 두면 945x973로 떠서(2026-09-30 실측) 사이트가 태블릿
      // 배치로 바뀔 수 있다. 창 관리자가 있으면 최대화로 화면을 채우고, 없으면 1280x800으로 뜬다. Chrome은 창을
      // 화면 안에 맞추므로 S4U 예약 작업의 1024x768 가상 화면에서는 어느 쪽이든 뷰포트가 1024x690 안팎이고,
      // 그 폭에서도 쿠팡 홈과 검색 결과는 데스크톱 배치였다(2026-10-09 이전 홈서버 실측)
      args: ['--disable-blink-features=AutomationControlled', '--start-maximized', '--window-size=1280,800'],
    };
}

function launchFailure(e: unknown): BrowserUnavailableError {
  // 메시지에는 실행 파일 경로가 들어 있다 — 분류만 하고 메시지는 버린다 (규칙 5).
  // 두 문구는 실측으로 확인했다 (2026-09-13): 채널 미설치는 "is not found at",
  // 실행 파일 부재는 "executable doesn't exist at". 나머지는 launch_failed다 —
  // 디스플레이 없이 헤드풀 Chrome을 띄우려 한 경우가 여기 들어온다
  const msg = e instanceof Error ? e.message : '';
  return new BrowserUnavailableError(/is not found at|executable doesn't exist/i.test(msg) ? 'not_installed' : 'launch_failed');
}

/** WS 채널(ABR-022)이 연결 하나에 띄우는 브라우저 */
export type LaunchedServer = {
  /** 루프백의 Playwright 서버 주소. 경로는 patchright가 무작위로 정한다 — 같은 기기의 다른 프로세스도 경로를 모르면 붙지 못한다 */
  readonly wsEndpoint: string;
  close(): Promise<void>;
};

/** 못 띄우면 BrowserUnavailableError. testLaunch는 BrowserPoolOptions의 그것과 같다 */
export async function launchBrowserServer(opts: { readonly testLaunch?: boolean } = {}): Promise<LaunchedServer> {
  try {
    const server = await chromium.launchServer({ ...launchOptions(opts.testLaunch === true), host: '127.0.0.1' });
    return { wsEndpoint: server.wsEndpoint(), close: () => server.close() };
  } catch (e) {
    throw launchFailure(e);
  }
}

export function createBrowserPool(opts: BrowserPoolOptions = {}): BrowserPool {
  const idleMs = opts.idleMs ?? 5 * 60_000;
  /** Browser 하나 — 세션 컨텍스트는 그 위에 격리된다 */
  let browser: Browser | undefined;
  const sessions = new Map<string, SessionBrowser>();
  /** 컨텍스트가 하나도 없는 Browser의 종료 예약 */
  let idleTimer: NodeJS.Timeout | undefined;

  function cancelIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = undefined;
  }

  function scheduleIdle(): void {
    cancelIdle();
    const t = setTimeout(() => {
      idleTimer = undefined;
      if (sessions.size > 0) return; // 그 사이 새 컨텍스트가 열렸다
      const b = browser;
      browser = undefined;
      void b?.close().catch(() => {});
    }, idleMs);
    t.unref();
    idleTimer = t;
  }

  async function ensureBrowser(): Promise<Browser> {
    cancelIdle();
    if (browser?.isConnected()) return browser;
    try {
      const b = await chromium.launch(launchOptions(opts.testLaunch === true, opts.local === true));
      browser = b;
      return b;
    } catch (e) {
      throw launchFailure(e);
    }
  }

  return {
    async open(sessionId, storageState) {
      if (sessions.has(sessionId)) throw new Error('session already open');
      const b = await ensureBrowser();
      // 실제 Chrome에는 에뮬레이션을 걸지 않는다 — UA 덮어쓰기는 Client Hints(sec-ch-ua)와 어긋나고
      // viewport 강제는 CDP Emulation 흔적을 남겨 봇 매니저가 잡는다 (2026-09-04 실측)
      const context = await b.newContext({
        viewport: null,
        ...(storageState !== undefined ? { storageState } : {}),
      });
      const page = await context.newPage();
      const sb = { context, page };
      sessions.set(sessionId, sb);
      return sb;
    },
    get(sessionId) {
      return sessions.get(sessionId);
    },
    async close(sessionId) {
      const sb = sessions.get(sessionId);
      if (!sb) return;
      sessions.delete(sessionId);
      await sb.context.close().catch(() => {});
      if (sessions.size === 0) scheduleIdle(); // Browser의 마지막 컨텍스트였다
    },
    browserCount() {
      return browser ? 1 : 0;
    },
    async shutdown() {
      cancelIdle();
      for (const id of [...sessions.keys()]) await this.close(id as SessionId);
      cancelIdle();
      await browser?.close().catch(() => {});
      browser = undefined;
    },
  };
}
