/**
 * npm 로컬 모드(ABR-049)에서 에이전트가 읽는 문자열. 서버 모드의 문자열(server.ts, guide.md)은 바이트 하나 바뀌지 않는다.
 *
 * 로컬에서 다른 것은 셋이다 — Chrome 창이 사용자의 화면에 있어 사용자가 직접 로그인할 수 있고, 금고와 pay grant가 없으며
 * (vault_list는 등록하지 않는다), 서버가 아니다. 그 셋이 걸리는 instructions·guide와 세 툴의 설명만 여기서 따로 쓴다.
 * 페이지 읽기 규칙처럼 두 모드가 같은 것은 guide.md의 그 절을 그대로 끼워 넣는다 — 두 벌로 쓰면 드리프트한다.
 */

import { readFileSync } from 'node:fs';
import type { ErrorCode, Result } from '@autoro/core';

export const LOCAL_INSTRUCTIONS =
  "FronyBrowser drives a Google Chrome window on this computer for the user: open a session on a site, read the page as an element tree, click, type and choose options. Nothing typed into a field ever comes back in an answer. The user can see the window and signs in there themselves; the login is kept for later sessions. Call help first: it is the full guide to tool order, sessions, signing in and every error. Never ask the user to type a password into the conversation.";

/** guide-local.md의 `<!-- shared: 절 제목 -->` 줄을 guide.md의 같은 `## 절 제목` 절로 바꾼다. 없는 절이면 기동이 실패한다 */
export function composeLocalGuide(local: string, serverGuide: string): string {
  return local.replace(/^<!-- shared: (.+) -->$/gm, (_, title: string) => {
    const start = serverGuide.indexOf(`\n## ${title}\n`);
    if (start < 0) throw new Error(`guide.md has no section "${title}"`);
    const next = serverGuide.indexOf('\n## ', start + 1);
    return serverGuide.slice(start + 1, next < 0 ? undefined : next).trimEnd();
  });
}

/** src와 dist 모두 backend/api/ 아래 두 단계라 같은 상대 경로다 (server.ts의 GUIDE와 같다) */
export function readLocalGuide(serverGuide: string): string {
  return composeLocalGuide(readFileSync(new URL('../../guide-local.md', import.meta.url), 'utf8'), serverGuide);
}

export const LOCAL_DESCRIPTIONS = {
  session_begin:
    'Use it to open a website, sign in to it or do anything else on it: it opens a browser session bound to one exact origin and returns the sessionId every other tool takes. Call help first if you have not read it in this conversation. The origin is the unit of the session\'s exclusive lease and its stored login; navigate and fill work on the whole site — every host under the origin\'s registrable domain, so a session on https://www.shop.example also reaches https://cart.shop.example and https://login.shop.example — and redirects the page performs itself, e.g. to a payment or login provider, are never restricted. The page is blank until you call open_url. Every session opens its own Google Chrome window on this computer, in a fresh profile that holds only the stored logins. The user can see that window and use it: when a site needs a sign-in, open its login page and ask the user to sign in there and tell you when they are done — never ask for the password in the conversation. A session expires after 15 minutes without an action; every action extends it. Calling session_begin again with the same agent and origin replaces your session with a new one (a new sessionId); if an answer was lost, session_list shows whether the session exists before you begin again. The response carries storedLogin: true when a stored login was injected (it may have expired — verify on the page), false when this origin has none yet; neither is an error. An error\'s next says what to do.',
  fill_field:
    'Use it to type into a field — a search box, a quantity, a delivery note — once page_tree gave you the field\'s ref. It types real keystrokes, so the site\'s own checks run. What you typed never appears in any answer, page_tree included. Never type a password, PIN or card number, and never ask the user for one: the user types those into the Chrome window themselves. A field marked [disabled] cannot be filled: finish the step that enables it and take a new page_tree.',
  click_element:
    'Use it to click a button, a link, or a text line that carries a ref, from the latest page_tree. When the click opens a new tab, that tab becomes the current page (session_status lists the open pages); when the page changes, take page_tree again before the next action — older refs answer stale_ref. A native browser dialog the page opens — alert, confirm or prompt — is answered at once, and the response lists it under dialogs with its message and the answer given. By default every dialog is dismissed (Cancel), so a confirm such as "Delete the selected items?" comes back dismissed and the action did not happen: click_element again with acceptDialog: true.',
} as const;

const STOP = 'Never retry this. Tell the user in plain words why you stopped, and stop.';

/** 공유 오류표(core/types.ts)의 next 중 서버·금고를 말하는 것 — 로컬에서는 이 문장으로 바꿔 내보낸다 */
const LOCAL_NEXT: Partial<Record<ErrorCode, string>> = {
  browser_unavailable: `Google Chrome is not installed on this computer or could not start: ask the user to install Google Chrome. ${STOP}`,
  vault_not_open: 'There is no vault here: {{vault:...}} placeholders cannot be filled. Type plain text, and ask the user to type a password or payment detail into the Chrome window themselves.',
};

/** 로컬 모드의 응답 — 서버를 말하는 next만 바꾼다. scrub 전에 부른다 */
export function localResult<T>(result: Result<T>): Result<T> {
  if (result.ok) return result;
  const next = LOCAL_NEXT[result.error.code];
  return next === undefined ? result : { ...result, error: { ...result.error, next } };
}
