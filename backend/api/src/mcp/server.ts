/**
 * 에이전트 창구 — MCP (HTTP, Frony 게이트웨이 경유). 요청마다 호출 계정을 caller로 받는다 (ABR-019).
 *
 * 도구 목록 = handlers 화이트리스트 + help(정적 안내문).
 * 모든 도구 응답은 egress.scrub()을 통과한다 (규칙 3) — help의 마크다운도 스크럽한 뒤 내보낸다.
 *
 * 에이전트가 읽는 안내는 세 자리다 (ABR-039). 채팅 클라이언트는 instructions를 모델에 확실히 넣어 주지
 * 않으므로(ChatGPT는 앞 512자 남짓, Claude Code는 2KB에서 자른다) instructions는 512자 안에서 이 서버가
 * 무엇인지와 help를 먼저 부르라는 것만 말한다. 전체 안내는 help가 돌려주는 guide.md이고, 툴 설명은
 * 언제 쓰는지로 시작해 그 툴을 부르는 순간 필요한 것을 2KB 안에서 다시 말한다 (ABR-031).
 * 오류마다 next가 지금 할 일을 싣는다 (core/types.ts).
 *
 * 도구 검색은 사람이 한 말을 툴 이름·설명에 맞춰 몇 개만 건넨다 (ABR-040). 그래서 일하는 툴의 설명은
 * 사람이 칠 말로 언제 쓰는지부터 말하고, 이름은 동사+목적어다. help의 설명은 그런 말을 하나도 싣지 않고
 * 주로 쓰는 툴 다섯의 이름을 댄다 — 짧은 help가 사람의 말로 먼저 잡히면 모델이 거기서 멈춘다.
 * 툴 이름만 바뀌었고 핸들러·감사 로그의 이름(click, fill …)은 그대로다.
 *
 * 에이전트가 읽는 문자열(instructions·guide·description·describe)은 모두 영어이며 (ABR-041 — 한국어 질의와
 * 덜 맞는 것은 help 설명의 툴 이름이 메운다), 특정 소비 서비스·사이트·PG를 이름으로 부르지 않는다 (FWL-039) — 이 서버는 서비스 중립 보안 브라우저 인프라다. 안내는
 * 이 서버의 툴 순서까지만 말한다. grant 발급 시점·구매 절차는 호출한 서비스의 몫이다 — 두 서버가
 * 같은 절차를 각자 서술하면 드리프트한다. 통합 테스트(mcp.test.ts)가 서비스명 유입을 막는다.
 */

import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Audit, PageImage, Ref, Result, SessionId, VaultStore } from '@autoro/core';
import { z } from 'zod';
import { scrub } from '../egress.js';
import { egressContext } from '../egress-context.js';
import type { Caller, Handlers } from '../handlers/impl.js';
import { LOCAL_DESCRIPTIONS, LOCAL_INSTRUCTIONS, localResult, readLocalGuide } from './local.js';

export type McpDeps = {
  readonly handlers: Handlers;
  readonly vaults: VaultStore;
  readonly audit: Audit;
  /** initialize 응답에 실리는 버전 — 저장소 package.json의 값이다 */
  readonly version: string;
  /** npm 로컬 모드 (ABR-049): 사용자의 화면에 뜨는 Chrome, 금고·grant 없음. 안내와 세 툴의 설명이 바뀌고 vault_list가 빠진다 */
  readonly local?: boolean;
};

export const INSTRUCTIONS =
  "FronyBrowser is a Chrome browser on a server that you drive for the user: open a session on a site, read the page as an element tree, click and type, and sign in or pay with the user's own login, PIN and card details from a vault, sent only as {{vault:key}} names, so no value ever reaches you or the chat. Call help first: it is the full guide to tool order, sessions, signing in, payments and every error. Never ask the user to type a password or PIN into the conversation.";

/** help가 돌려주는 전체 안내 (ABR-039). src와 dist 모두 backend/api/ 아래 두 단계라 같은 상대 경로다 */
export const GUIDE: string = readFileSync(new URL('../../guide.md', import.meta.url), 'utf8');

/** 로컬 모드의 help 본문 — 처음 쓰일 때 한 번 만든다. 서버 모드는 guide-local.md를 읽지 않는다 */
let localGuide: string | undefined;

const sessionId = z.string().describe('Session id returned by session_begin.');
const ref = z.string().describe('Element ref from the latest page_tree, e.g. "7:e42". Not a CSS selector; refs expire on the next page_tree.');

export function buildMcpServer(deps: McpDeps, caller: Caller): McpServer {
  const local = deps.local === true;
  const guide = local ? (localGuide ??= readLocalGuide(GUIDE)) : GUIDE;
  const server = new McpServer({ name: 'FronyBrowser', version: deps.version }, { instructions: local ? LOCAL_INSTRUCTIONS : INSTRUCTIONS });

  function out<T>(handler: string, result: Result<T>, url: string | null = null) {
    const scrubbed = scrub(local ? localResult(result) : result, egressContext(deps.vaults.of(caller.client), deps.audit, handler, url));
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(scrubbed) }],
      isError: !(scrubbed as { ok: boolean }).ok,
    };
  }

  /**
   * 이미지 응답 (FWL-062) — 규칙 3의 유일한 예외다.
   *
   * PNG 바이트는 `scrub()`을 통과할 수 없다. 평문 매칭은 픽셀 안의 값을 못 찾고, base64를 대신
   * 넣으면 카드 뒷 4자리 같은 짧은 변형이 270KB 문자열 어딘가와 반드시 우연히 맞아 이미지를 망가뜨린다.
   * 그래서 메타데이터만 스크러버에 넣고 바이트는 별도 콘텐츠 블록으로 내보낸다.
   * 입력창은 촬영 시점에 이미 덮여 있고(규칙 1), 사이트가 화면에 표시한 값은 가려지지 않는다.
   */
  function outImage(handler: string, result: Result<{ image: PageImage }>, url: string | null = null) {
    if (!result.ok) return out(handler, result, url);
    const { png, ...meta } = result.image;
    const scrubbed = scrub({ ok: true as const, image: meta }, egressContext(deps.vaults.of(caller.client), deps.audit, handler, url));
    return {
      content: [
        { type: 'text' as const, text: JSON.stringify(scrubbed) },
        { type: 'image' as const, data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
      ],
    };
  }

  server.registerTool(
    'help',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Call it first in a conversation, and for questions about this service itself: what it is, how its tools fit together, what an answer or an error means. It does none of the work: session_begin, open_url, page_tree, click_element, fill_field and the other tools do. Returns Markdown text.',
      inputSchema: {},
    },
    // 마크다운 하나를 text 블록 하나로 보낸다 — JSON으로 감싸지 않는다. 그래도 egress는 지난다 (규칙 3)
    async () => {
      const scrubbed = scrub({ ok: true as const, guide }, egressContext(deps.vaults.of(caller.client), deps.audit, 'help', null));
      return { content: [{ type: 'text' as const, text: (scrubbed as { guide: string }).guide }] };
    },
  );

  server.registerTool(
    'session_begin',
    {
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      description:
        local
        ? LOCAL_DESCRIPTIONS.session_begin
        : 'Use it to open a website, sign in to it or do anything else on it: it opens a browser session bound to one exact origin and returns the sessionId every other tool takes. Call help first if you have not read it in this conversation. The origin is the unit of the session\'s exclusive lease and its stored login; navigate and fill work on the whole site — every host under the origin\'s registrable domain, so a session on https://www.shop.example also reaches https://cart.shop.example and https://login.shop.example — and redirects the page performs itself, e.g. to a payment or login provider, are never restricted. The page is blank until you call open_url. Every session runs in its own Google Chrome window on the server, in a profile that belongs to your account alone. Nobody watches that window and the user cannot take it over: a sign-in uses the vault\'s keys (a one-time code sent by text message or email is asked of the user and filled as plain text), and a step that needs the user\'s own hands on the page cannot be handed over here — stop and tell them. A session expires after 15 minutes without an action unless the server is configured otherwise; every action extends it. Calling session_begin again with the same agent and origin replaces your session with a new one (a new sessionId); if an answer was lost, session_list shows whether the session exists before you begin again. The response carries storedLogin: true when a stored login context was injected (it may have expired — verify on the page), false when this origin has none yet (with an open vault, go to the login page and use the vault login keys; without one, work without a login); neither is an error. An error\'s next says what to do.',
      inputSchema: {
        origin: z.string().describe('Exact origin of the target site, e.g. "https://shop.example" — scheme and host only, no path, no wildcard.'),
        agent: z.string().describe('Your name as the owner of this session: a short role name such as "groceries", the same on every call. Several agents of one account may use this browser at the same time, and each holds at most one session.'),
        kind: z.string().optional().describe('Leave it out: the browser is the only kind.'),
        traceId: z.string().optional().describe('Opaque correlation id from the calling service, recorded verbatim in the audit log for joining. No personal data.'),
      },
    },
    async (args) => out('session_begin', await deps.handlers.session_begin(caller, args)),
  );

  server.registerTool(
    'session_list',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Use it when you lost your sessionId or a session_begin answer: it finds your session by the agent name you gave session_begin — id, creation time, remaining TTL and target origin. None listed → session_begin again.',
      inputSchema: { agent: z.string().describe('Your agent name, as given to session_begin.') },
    },
    async (args) => out('session_list', await deps.handlers.session_list(caller, args)),
  );

  server.registerTool(
    'session_status',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'Use it to see which page a session is on and which tabs are open: the URL of the current page, the open pages ({ index, url, current } — url without query string), page_tree generation, remaining TTL and the held origin lease. A newly opened tab becomes the current page by itself; use page_switch only to go back to another listed page.',
      inputSchema: { sessionId },
    },
    async ({ sessionId: sid }) =>
      out('session_status', await deps.handlers.session_status(caller, sid as SessionId)),
  );

  server.registerTool(
    'page_switch',
    {
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description:
        'Use it to switch tabs: to go back to another open page that session_status lists, e.g. the page you were on after a click opened an ad in a new tab. Refs of the page you leave go stale; take a new page_tree. stale_ref means the index no longer exists — read session_status again. The next tab the site opens becomes current again by itself. There is no tool to close a tab; session_end closes them all.',
      inputSchema: { sessionId, index: z.number().int().min(0).describe('index from session_status.pages.') },
    },
    async ({ sessionId: sid, index }) => out('page_switch', await deps.handlers.page_switch(caller, sid as SessionId, index)),
  );

  server.registerTool(
    'session_end',
    {
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      description:
        'Use it whenever you are done with a site — a session that merely expires does not save its login. It closes the session and releases its origin lease. Pass loggedIn=true only if the site\'s logged-in marker was visible when you finished; only then is the login stored for your account — the first time this creates the origin\'s stored login, later times refresh it. Pass false if you saw a login form or a blocked / Access Denied page.',
      inputSchema: {
        sessionId,
        loggedIn: z.boolean().optional().describe('true only when the logged-in marker was visible at the end; false or omitted otherwise.'),
      },
    },
    async ({ sessionId: sid, loggedIn }) =>
      out('session_end', await deps.handlers.session_end(caller, sid as SessionId, loggedIn)),
  );

  server.registerTool(
    'page_tree',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Use it to read the current page — what is on screen, its buttons, prices and text — before acting on it, and again whenever the page changes: the element tree (role / name / ref) of the current page, all frames included. Refs are what click_element, fill_field, select_option, scroll_to_element and wait_for_element take, and a new page_tree invalidates every earlier ref (stale_ref). Comes after session_begin and open_url. To see a layout or an image use page_image, which has no refs. The default tree leaves out only decoration and what another line already says — decorative images, footer regions, text an element already carries as its name; body text such as an inline error stays. A run of identical unnamed elements (a secure keypad) is one line "×N [ref=first..last]", every ref in that range valid. raw: true keeps everything; refs are the same in both modes. A name is cut at 60 characters, marked "…", with a price that fell off appended. Input values are never included. A field or button marked [disabled] cannot be used until the page enables it; [readonly] cannot be typed into. Role "clickable" is an element with only a click handler; prefer a button or link with the same label. A text line whose text stands alone in its element carries a ref, and click_element on it presses it — some sites draw a "Delete" that way. Links to the same origin carry href=<path>, usable with open_url. A dropdown the site draws as one click target shows its items run together in one name with no refs: pass that element\'s ref as ref and each item comes back with its own. A page too large for one answer ends with "… N more lines did not fit" naming a ref: pass it as after to read the next part. A native dialog the page opened since your last call is listed under dialogs; the server dismissed it. help has the full rules for reading the tree.',
      inputSchema: {
        sessionId,
        ref: ref.optional().describe('Return only this element\'s subtree. Must come from the latest page_tree.'),
        filter: z.enum(['interactive']).optional().describe('"interactive": only buttons, links, form fields, ARIA widgets and clickables — no text lines, so a control drawn as plain text is not in it.'),
        raw: z.boolean().optional().describe('true: the complete tree with nothing left out (images, footer, text already shown as an element name, no folding).'),
        after: ref.optional().describe('Continue a cut tree from just after this ref — the ref named by the previous page_tree\'s "… more lines did not fit" line.'),
      },
    },
    async ({ sessionId: sid, ref: r, filter, raw, after }) =>
      out('page_tree', await deps.handlers.page_tree(caller, sid as SessionId, {
        ...(r === undefined ? {} : { ref: r as Ref }),
        ...(filter === undefined ? {} : { filter }),
        ...(raw === undefined ? {} : { raw }),
        ...(after === undefined ? {} : { after: after as Ref }),
      })),
  );

  server.registerTool(
    'page_image',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Use it to take a screenshot when the layout, an image or a captcha carries meaning the element tree cannot — not to find something to click: page_tree is cheaper and is the only source of refs. A picture of the viewport of the current page, as a PNG scaled to a 1024px long edge. Every input, textarea, select and contenteditable is covered with a solid box, in every frame, so a value you filled is never in the picture. Everything else is captured as it renders, including personal data the site itself puts on screen — a delivery name, phone or address that is visible will be in the image. Use scroll_to_element first to bring the part you want into view.',
      inputSchema: { sessionId },
    },
    async ({ sessionId: sid }) => outImage('page_image', await deps.handlers.page_image(caller, sid as SessionId)),
  );

  server.registerTool(
    'open_url',
    {
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      description:
        'Use it to open a URL or go to another page on the session\'s site — a new session\'s page is blank until you do. Any host under the registrable domain of the session origin, with the same scheme and port, is fine: from a session on https://www.shop.example, https://cart.shop.example/... works; another site answers origin_not_permitted — end the session and begin one on that site. Redirects the page performs by itself are not restricted. Take page_tree after it.',
      inputSchema: { sessionId, url: z.string().describe('Absolute URL on the session\'s site.') },
    },
    async ({ sessionId: sid, url }) => out('navigate', await deps.handlers.navigate(caller, sid as SessionId, url), url),
  );

  // 로컬 모드의 fill_field는 평문만 친다 — 금고 키·grant·키패드가 없으니 그 인자도 보이지 않는다 (ABR-049)
  if (local) server.registerTool(
    'fill_field',
    {
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      description: LOCAL_DESCRIPTIONS.fill_field,
      inputSchema: { sessionId, ref, value: z.string().describe('Text to type.') },
    },
    async ({ sessionId: sid, ref: r, value }) => out('fill', await deps.handlers.fill(caller, sid as SessionId, r as Ref, value)),
  );
  else server.registerTool(
    'fill_field',
    {
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      description:
        'Use it to type into a field — plain text, or a vault value by key name, such as a login ID, a password, an address, a card number or a payment PIN — once page_tree gave you the field\'s ref. It types real keystrokes, so the site\'s own checks run. Put "{{vault:key}}" placeholders in value (key names: vault_list); the server types the real value, which never appears in any answer. Never type a password, PIN or card number yourself, and never ask the user for one. A field marked [disabled] cannot be filled: finish the step that enables it and take a new page_tree. A key with a site is filled only on that site (any host under its registrable domain), in a session there or into a field whose frame is there; elsewhere origin_not_permitted. A key whose site is null is filled on any site. Secure keypad (a payment PIN): pass keypad: true and point ref at any element of the keypad — one of its keys or its heading; keys drawn as images show as one folded "×N" line of unnamed links, and a keypad that opens after the pay button may need a second page_tree. The server finds and presses the digits itself; never click digit keys. A key that vault_list shows with grant: true (every .pay.pin, and any other key the user marked) usually completes a payment: it is filled only with grant, the pay grant token from the service that approved the purchase. dryRun: true means the user is rehearsing (testMode): nothing was typed or pressed and no payment will go through — stop, do not fill again, close any purchase a service is tracking with that service\'s cancel step, never as completed, and tell the user the rehearsal reached the payment. Call help before a sign-in or a payment if you have not read it in this conversation.',
      inputSchema: {
        sessionId,
        ref,
        value: z.string().describe('Text to type; may contain "{{vault:key}}" placeholders. A keypad key must be the whole value.'),
        grant: z
          .string()
          .optional()
          .describe('Pay grant token from the service that approved the purchase and shares this server\'s grant key. Required only for keys that vault_list shows with grant: true. Valid 5 minutes, single use, bound to this session.'),
        keypad: z
          .union([
            z.literal(true),
            z.object({ digitSelector: z.string() }),
            z.object({ keySelector: z.string(), cellSelector: z.string(), resolver: z.literal('sprite-template'), template: z.string().regex(/^[a-z0-9-]+$/).optional() }),
          ])
          .optional()
          .describe('Secure keypad mode: the server presses one key per digit instead of typing. Pass true and the server finds the keys itself. The object forms are only for a keypad that answered keypad_unresolved to true and whose CSS selectors the calling service\'s guide gives for that site: digitSelector is a CSS selector with "{digit}" as the placeholder for the digit; the sprite form is for keypads whose digits are background images, and its optional template names a glyph template registered on this server for that site (omit it for the built-in one). The value must be exactly one "{{vault:key}}" holding digits only.'),
      },
    },
    async ({ sessionId: sid, ref: r, value, grant, keypad }) =>
      out('fill', await deps.handlers.fill(caller, sid as SessionId, r as Ref, value, grant, keypad)),
  );

  server.registerTool(
    'click_element',
    {
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      description: local ? LOCAL_DESCRIPTIONS.click_element : 'Use it to click a button, a link, or a text line that carries a ref, from the latest page_tree. When the click opens a new tab, that tab becomes the current page (session_status lists the open pages); when the page changes, take page_tree again before the next action — older refs answer stale_ref. A native browser dialog the page opens — alert, confirm or prompt — is answered by the server at once, and the response lists it under dialogs with its message and the answer given. By default every dialog is dismissed (Cancel), so a confirm such as "Delete the selected items?" comes back dismissed and the action did not happen: click_element again with acceptDialog: true. Never click the digit keys of a secure keypad — fill_field with keypad: true presses them.',
      inputSchema: {
        sessionId,
        ref,
        acceptDialog: z
          .boolean()
          .optional()
          .describe('true: answer OK to every native dialog (alert, confirm, prompt) the page opens from this click until your next call. Leave it out to dismiss them.'),
      },
    },
    async ({ sessionId: sid, ref: r, acceptDialog }) => out('click', await deps.handlers.click(caller, sid as SessionId, r as Ref, acceptDialog === true)),
  );

  server.registerTool(
    'select_option',
    {
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      description: 'Use it to choose an option in a native select box. A dropdown the site draws itself is not one: open it with click_element, then click_element the item — page_tree with that element\'s ref lists the items with their own refs.',
      inputSchema: { sessionId, ref, option: z.string().describe('Option value or visible label.') },
    },
    async ({ sessionId: sid, ref: r, option }) =>
      out('select', await deps.handlers.select(caller, sid as SessionId, r as Ref, option)),
  );

  server.registerTool(
    'scroll_to_element',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Use it to scroll up or down to an element and bring it into view, e.g. before page_image. It moves whatever scroll container the element sits in, so it also reaches inside a modal or a side panel, where scrolling the window would do nothing. Refs stay valid — scrolling starts no new page_tree generation, so you can keep using the refs you already have.',
      inputSchema: { sessionId, ref },
    },
    async ({ sessionId: sid, ref: r }) => out('scroll', await deps.handlers.scroll(caller, sid as SessionId, r as Ref)),
  );

  server.registerTool(
    'wait_for_element',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description: 'Use it to wait until an element from the latest page_tree becomes visible — one that is already on the page but hidden, such as a button the page reveals after a step; timeout when it does not. It cannot wait for something not on the page yet: after a click that loads content, take page_tree again, and again after a moment if it has not arrived.',
      inputSchema: { sessionId, ref, timeoutMs: z.number().int().min(1).max(30000).describe('Milliseconds to wait, 1 to 30000.') },
    },
    async ({ sessionId: sid, ref: r, timeoutMs }) =>
      out('wait', await deps.handlers.wait(caller, sid as SessionId, r as Ref, timeoutMs)),
  );

  // 로컬 모드에는 금고가 없다 — 열리지 않은 금고를 알리는 툴은 로그인 전에 멈추라고 말하므로 아예 내놓지 않는다 (ABR-049)
  if (!local) server.registerTool(
    'vault_list',
    {
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        'Use it before signing in or paying, to see whether saved login IDs, passwords and cards can be used: whether a vault is open for your account (vaultOpen), and the names and types of the keys it holds — <platform>.login.id, .login.password and .pay.pin, and personal details such as card.personal.number — each with grant: true when fill needs a pay grant for it (every .pay.pin, and any other key the user marked) — grant: false is not a refusal: those keys, login IDs and passwords included, are filled with no grant and site, the origin it is filled on (any host under its registrable domain), or null for a key filled on any site. signInWith, when present, lists the sites the user signs in to with a provider\'s button (Google, Apple, Kakao or Naver) instead of an ID and password of their own. Values and their lengths are never returned. testMode is true while the user is rehearsing payments: keys with grant: true are checked and their grant used up, but never typed, so no payment completes. It covers this server\'s vault fills only. With vaultOpen false there are no keys, and a fill_field that uses one answers vault_not_open: your account has no vault on this server, or it has locked — it locks itself a set time after the user opens it, and whenever the server restarts — and the user has not opened it again.',
      inputSchema: {},
    },
    async () => out('vault_list', await deps.handlers.vault_list(caller)),
  );

  server.registerTool(
    'stored_login_clear',
    {
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        'Use it when a site keeps rejecting its stored login or loops back to its login page, or when the user asks to forget a site: it deletes your account\'s stored login for that site, so the next session_begin there starts logged out. The whole site is cleared, its subdomains included. A sign-in made through Google, Naver, Kakao or Apple is stored under the provider: pass the provider\'s origin, such as https://accounts.google.com, to clear it. A session already open is not affected — end it first. cleared: false means nothing was stored.',
      inputSchema: {
        origin: z.string().describe('Exact origin of the site, e.g. "https://shop.example" — scheme and host only.'),
      },
    },
    async ({ origin }) => out('stored_login_clear', await deps.handlers.stored_login_clear(caller, origin)),
  );

  return server;
}
