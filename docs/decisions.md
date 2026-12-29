# Decisions

Why FronyBrowser is built the way it is. CLAUDE.md's Rules list the invariants; each entry here says why one holds,
what was decided against, and who decided. Read the entry before changing what it covers.

FWL-numbered entries were decided in FronyBrowser v0, which this repo began as; they hold unless an ABR entry says otherwise.

## What FronyBrowser is for, and what it keeps on disk

ABR-020, ABR-021, ABR-022, ABR-024, FWL-055, ABR-032

FronyBrowser is the browser of the Autoro service: a server on a home server (it moved machines once, on 2026-10-17, ABR-033) that hands out headful Chrome two ways — an HTTP MCP server that agents reach through the Frony gateway, with an isolated Chrome context, stored logins and vault for every account, and a Playwright WebSocket channel for the operator's own apps on the tailnet. It began as FronyBrowser v0 (archived 2026-09-30); the FWL-numbered decisions below were made there and still hold unless an ABR-numbered one says otherwise. The plan it is being built to — the Claude Docs page "Autoro 브라우저 인프라 계획", rewritten with the user on 2026-10-10 — makes it Playwright-based browser infrastructure with two channels, MCP for agents and WebSocket for the operator's own crawling apps (ABR-022); a layout-extraction model that cuts an agent's tool calls, and possibly a remote screen, come later. The AutoroVault connection was built and deployed, then dropped by that rewrite (ABR-020, ABR-021); automatic payment came back on 2026-10-16 for the operator's own company alone, whose vault opens from a file on the server (ABR-024).

FronyBrowser: a security-focused browser MCP server. When browser automation needs a secret — a login ID or password, a payment PIN — the agent sends only a key name such as `{{vault:coupang.login.password}}`; the real value stays in this process's memory and goes to the page through CDP. No value ever enters the LLM context, a response, or a log.
Vault values are on disk only in the operator's vault file, encrypted under a passphrase stored nowhere and the launcher's `AUTORO_STATE_KEY`, and only one account has a vault (see "The vault is the operator's" below). What lives on disk is outside the repo in the data directory — `%LOCALAPPDATA%\Frony\AutoroBrowser` on Windows, moved with `AUTORO_DATA_DIR`: that vault file, per-account, per-origin stored logins, encrypted under a per-account key derived from `AUTORO_STATE_KEY`, keypad templates and the audit log. There is no server-side policy file (FWL-055): amount checks are the caller's business, and so are keypad selectors for a keypad the server cannot read on its own (ABR-032). The only value-side rule is the per-key `grant` flag, on every `.pay.pin` and the card password unless the operator unticks it.

## The repo is public, and the deploy contracts keep their Autoro names

ABR-046 · 2026-12-15 · the user's call

The browser in daily use is the one published: on 2026-12-15 AutoroBrowser took back the name FronyBrowser and its main went to the public repo `Cafelatte1/FronyBrowser`, on top of the v0.38.0 line it began from, replacing that frozen snapshot. The ABR-era history went up as one commit, because the private history carried real account ids in tests and the tunnel host and machine names in the deploy notes; the full history stays in the private repo `autoro-browser`, archived. Nothing that locates or opens the running server goes into a file or a commit message: hosts, tailnet addresses, account ids, machine names and keys are placeholders here and live in HomeServerInfo. What only people and agents read was renamed — the MCP server name, the guide, `/health`, the vault page, the docs. What a running deployment or a stored file depends on kept its name: the `AUTORO_*` variables, the launcher `autoro-browser-server.cmd` and the checkout folder, the task "AutoroBrowser Server", the firewall rule, the data root `%LOCALAPPDATA%\Frony\AutoroBrowser`, the `autoro-browser/…` key-derivation labels (changing one makes every vault and stored login unreadable), the gateway service id `autoro-browser`, the WS ticket path `/autoro-browser/ws/ticket`, the `x-autoro-ticket` header and the `@autoro/*` workspace scope. Releases restart at v1.0.0, since the public repo already holds the first line's v0.x tags.

The MCP address did move: the owner chose to reconnect the connectors, so the gateway serves `/mcp/frony/browser` (FGW-031, ABR-047) and keeps `/mcp/autoro/browser` as an alias until Grok Bot and every connector have moved.

**Instead of:** flipping the private repo public, which would have published its pull requests and the history above; renaming the deploy contracts at the same time, which means re-registering the task, re-keying every app and moving the data folder for a name.

## The numbered absolute rules

rules 1–15

The project exists to stop PII leaks; each rule closes one leak path. Check any new feature or adapter against
every one of them before writing code — the test is "does this create a new path for a value to leave the process."
Rules 1–6 and 13 bind the MCP channel, where the caller is a model that must not see values; the WS channel hands an app a whole browser of its own, into which no vault value and no stored login ever goes (see "The WS channel" below).
Code comments cite these by number (`규칙 5`), so the numbering is fixed. Retired numbers are not reused: 7 went
with the policy file (FWL-055), 12 with the operator console (ABR-003).

| # | Rule | Why | Where enforced |
|---|---|---|---|
| 1 | Never serialize `input` / `textarea` / contenteditable values, on any page, vault-filled or not — and never photograph them either | the caller has no reason to read back what it typed | `backend/app/src/snapshot.ts` never reads `.value`; the `SafeSnapshot` brand in `backend/core/src/types.ts` has one producer; `page_image` masks `FIELD_SELECTOR` in every frame |
| 2 | The feature whitelist is `backend/api/src/handlers/` | the scrubber matches plain text, so a single `evaluate` / `btoa(value)` path would defeat it entirely | `backend/api/src/handlers/index.ts`; no `evaluate`, HTML dump, console or network handler exists |
| 3 | Every response passes `egress.ts`, including responses to program callers. `page_image`'s PNG bytes are the one exception — see the decision below | one exit point — the server cannot know whether a caller feeds the response to an LLM | `backend/api/src/egress.ts:scrub`; `ScrubbedResponse` is a branded type only `scrub()` produces |
| 4 | The frame origin is read from the browser, for the frame the target element belongs to — never taken as a caller argument | card fields sit in a cross-origin PG iframe, so a top-level reading would be wrong, and the audit record has to say where the value actually went | `backend/app/src/frames.ts:originOfHandle`; `fill_field` records it and accepts no origin field |
| 5 | The audit log holds metadata only — never values, never raw exception objects, never grant tokens | Playwright error messages sometimes contain the value that was being typed | the `AuditRecord` type in `backend/core/src/audit.ts`; `failFromUnknown` in `types.ts` drops the original message |
| 6 | No Playwright trace, video or HAR | the worst case leaks the whole browsing context to disk | `backend/app/src/context.ts` — `newContext` never sets `recordVideo` / `recordHar` |
| 8 | Session ids are server-issued | a caller-chosen id could be guessed and hijacked by another caller | `backend/core/src/session.ts:begin` generates `s_<32 hex>` |
| 9 | Approval never falls back automatically | if nobody clicks, the flow expires or fails — it must not proceed | the channel itself is v2; only its contract shape exists, in `backend/core/src/contract.ts` |
| 10 | The only ways in are `/mcp` and `/ws/ticket` through the Frony gateway, and the WS channel with a ticket that route issued — on the tailnet, and through the tunnel at `wss://<tunnel host>/ws` (ABR-037). The HTTP server listens on loopback and the tunnel forwards those two paths to it; the tunnel's one other path is `/ws`, to the WS channel's tailnet address. The gateway paths open only when `X-Gateway-Secret` matches `AB_SECRET_KEY` and `X-Customer-Id` names an account, and the WS channel takes nothing before a valid ticket, wherever the connection comes from. The vault's page and `/vault/*` paths answer only on the machine itself and on the WS channel's tailnet port, never through the tunnel | a port reachable from the network would need an authentication of its own; the gateway already checks account keys, and the shared secret proves a request came through it, so the account id it carries can be trusted. A WebSocket cannot go through the gateway, so the ticket carries that same account id to it, and it is all the WS channel needs. The vault paths carry the passphrase and the values, so they never leave the machine and the tailnet | `backend/api/src/main.ts` listens on `127.0.0.1` only and refuses to start the WS channel on an address outside the tailnet (100.64.0.0/10); `backend/api/src/http.ts` checks the secret and the account id before anything else, and refuses a `/vault/*` request carrying Cloudflare's `cf-ray` or `cf-connecting-ip`, which no outside caller can strip; `backend/api/src/ws-channel.ts` takes a request carrying either header only as a `/ws` upgrade, so the tunnel cannot reach the vault page even if its rules widen; on the tailnet port `http.ts:vaultPage` answers only a request whose Host is that address, refuses another Origin and any write that is not JSON, and has no handoff; `ws-channel.ts` launches nothing before a valid ticket; the tunnel ingress publishes `^/(mcp\|ws/ticket)$` to the loopback port and `^/ws$` to the WS channel alone ([docs/deploy.md](docs/deploy.md)). The browser behind the WS channel listens on loopback at a random path; the MCP channel's is driven over Playwright's pipe, not a debugging port |
| 11 | Login sessions (`storageState`) are never plaintext at rest | session cookies are password-equivalent | `backend/app/src/storage.ts` with `backend/core/src/cipher.ts` — AES-256-GCM under a per-account key derived from `AUTORO_STATE_KEY`; the server does not start without the key |
| 13 | A key carrying the vault's `grant` flag is never filled without a pay grant | it protects irreversible actions — payment passwords | the flag is stored per key (`backend/core/src/vault.ts`) and ticked on the vault page — on every `.pay.pin` and the card password by default; verified by `backend/core/src/grant.ts`, enforced in `handlers/impl.ts:fill`; the issuer-side contract is [docs/pay-grant.md](docs/pay-grant.md) |
| 14 | Never attach to a browser this process did not launch — no CDP connection to a running browser, no launch on an existing profile folder | a browser someone else started is signed in to every site its user uses; attaching would hand all of them to whoever drives this server, far past the one origin a session leases | `backend/app/src/context.ts` launches with `chromium.launch` or `chromium.launchServer` on a throwaway profile only; `backend/test/unit/app/own-browser.test.ts` fails on any attach API under `backend/*/src` |
| 15 | An account reaches only its own sessions, stored logins and vault values — nothing crosses accounts | every customer's agents share this one server; another account's session id, stored login or vault value would hand over that account's signed-in sites and secrets | `handlers/impl.ts:session` compares the session's account with the caller's; `core/src/session.ts` decides leases inside an account; `main.ts` keeps `sessions\<account>\` under a per-account key; `mcp/server.ts` scrubs with the caller's own vault; `vault-admin.ts` opens the one account named by `AUTORO_VAULT_ACCOUNT`; `ws-channel.ts` gives every connection a browser of its own and closes it when the connection ends |

## The vault and the browser driver run in one process

The agent only ever sees `{{vault:key}}` and the value travels memory → CDP. This removes the deterministic leak path instead of filtering it.

## No server-side policy file

FWL-055

Per-site rules made every new site an operator task. Keypad selectors and amount checks are the caller's business now; the only value-side rule left is the per-key `grant` flag. The frame origin is still read and audited, but it no longer gates a fill.

## Approval never uses MCP elicitation

The moment approval is needed is the moment the model is untrusted, and elicitation would route the confirmation through that same model. The server would own its own channel; until that exists there is no approval tool.

## The server's only transport is HTTP through the gateway

ABR-019, replacing ABR-003's stdio; ABR-049

The browser moved from each agent's machine to one home server so that every agent app — ChatGPT, Claude desktop — reaches the same browser, logins and vault through a connector. The gateway already turns an account key into an account id; the server trusts that id only alongside the per-service secret (`AB_SECRET_KEY`), the contract every service behind the gateway follows. `/mcp` is stateless: a new MCP server object per request with the caller's account, POST only — the session state that matters is the `session_begin` session, and a GET stream would only be cut by the gateway's function limit. One process serves every account, so the session store is plain memory; the cross-process registry of ABR-015 and the per-process caller string went with stdio. The npm package's local mode is stdio again, but as a separate entry point for one person's own machine (ABR-049, next entry); the server never takes stdio.

## The npm package is a local stdio mode beside the server

ABR-049 · 2026-12-18 · the owner's call (asked through the FronyClaude session, confirmed here); the key file is the owner's choice

`npx fronybrowser` starts `backend/api/src/local/main.ts` over stdio, for Claude Desktop, Cursor, VS Code or Claude Code on the user's own computer, so the browser can be installed and shown without the Frony gateway, an account key or the tailnet. It is one more entry point, not a second product: the same handlers, the same `buildMcpServer` with every answer through `scrub`, the same pool launching a fresh browser of its own (rule 14) and the same encrypted stored logins. What the server has for many accounts on one machine is left out — the gateway, accounts (one fixed caller), the vault, pay grants, Test Mode, the WS channel and the memory floor, which guards the home server's other services and would refuse sessions on a laptop whose free memory sits under 1.5 GB. Chrome keeps the machine's own locale and time zone; the server's Korean locale and Seoul time are the server's.

The user is at the window, so the agent-facing text differs where that matters and nowhere else: the instructions, `guide-local.md` and the `session_begin`, `fill_field` and `click_element` descriptions say the user signs in in the window, and never mention a vault, grant or keypad; `vault_list` is not registered, because its closed-vault answer tells an agent to stop before a sign-in; the errors whose `next` speaks of the server or the vault — `browser_unavailable`, `vault_not_open` — get a local `next` in the MCP layer, leaving the shared table alone; `fill_field` takes plain text only. Sections that read the same in both modes are pulled from `guide.md` (`<!-- shared: … -->`) so they cannot drift, and every server string stays byte-identical (`mcp.test.ts`).

A persistent Chrome profile was the first suggestion and was not taken: it needs `launchPersistentContext` / `userDataDir`, which rule 14 forbids, and it would give one shared context where the pool gives each session its own. The stored logins already keep a sign-in across runs. Their key is the one thing the local mode lacks — there is no launcher holding `AUTORO_STATE_KEY` — so the first run writes 32 random bytes to `state.key` in the data root (mode 0600) and derives from that. The key beside the ciphertext makes them as safe as the user account's files, about where Chrome's own cookies are; the owner chose that over keeping no logins (2026-12-18). The data root is `FRONYBROWSER_DATA_DIR`, else `fronybrowser` under `%LOCALAPPDATA%`, `~/Library/Application Support` or the XDG data home, so a local run on the server's own machine never mixes into the server's or v0's.

The workspaces are private and export TypeScript sources, so `scripts/build-npm.mjs` bundles the entry with esbuild into `backend/api/dist/npm/fronybrowser.js`, with patchright, the MCP SDK, zod and pngjs left as the package's dependencies. The bundle sits two levels under `backend/api/` like its source, so the `import.meta.url` paths to the guides and `package.json` resolve the same. A `v*` tag publishes it to npm by trusted publishing and to the MCP Registry (`server.json`, `mcpName` `io.github.Cafelatte1/fronybrowser`) from `.github/workflows/publish.yml`; the same tag stays the server's release. npm sets a trusted publisher only on a package that exists, so the first publish is a manual `npm publish` by the owner.

## The data root is this product's own, never FronyBrowser v0's

ABR-006

The data root is this product's own, never FronyBrowser v0's: `%LOCALAPPDATA%\Frony\AutoroBrowser` on Windows, the home servers' convention (ABR-019), `$XDG_DATA_HOME/autoro-browser` (else `~/.local/share/autoro-browser`) elsewhere, `AUTORO_DATA_DIR` to move it. A root shared with FronyBrowser v0's `%LOCALAPPDATA%\Frony\FronyBrowser v0\data` would have mixed two products into one audit log.

## New sessions are limited by memory, not by a count

ABR-019

The plan set no cap on sessions; measured on a 16 GB home server, a session on an ordinary shopping page costs about 0.4 GB, and ten took the machine's available memory from 6.4 GB to 2.4 GB while FronyBoard and a data pipeline share it. A count would be wrong for every page mix, so `session_begin` refuses with `session_limit` (retriable) while less than 1.5 GB is available, and agents wait for sessions to end.

## A session is one origin with an exclusive lease inside its account

FWL-017

A session is one origin with an exclusive lease inside its account — two sessions of one account on the same origin share a cookie jar and would destroy each other's checkout page; two accounts have separate contexts and never conflict (ABR-019). A lease held by the *same* agent is taken over rather than refused (FWL-036), so an agent that lost its `sessionId` does not wait out the TTL; another agent of the account still gets `lease_conflict`.

## Inside an account, sessions belong to a named agent, one each

ABR-014, scoped by ABR-019

One account's several conversations and agents share its browser, and nothing below the tool call tells them apart, so an agent names itself on `session_begin`; the name decides takeover, `lease_conflict` and `session_list` within the account. An agent holds at most one session: a begin on another origin while one is open is `agent_session_open`, not retriable, and names the open session so the agent can end it — refusing rather than closing it for the agent, because the session being closed may be mid-payment. The name is a label between cooperating agents of one user, not a credential; the boundary that is a credential is the account (rule 15).

## The current page follows new tabs

FWL-043

The current page follows new tabs, so an agent carries no tab state. `session_status.pages` lists what is open and `page_switch` is the only way back; there is deliberately no tab-close tool.

## `open_url` stays on the session's site — same scheme, port and registrable domain, any subdomain; an IP literal must match exactly — while page-initiated redirects flow freely

FWL-069

PG, social login and card auth all redirect; the check exists to catch a caller wandering off, not to sandbox the site. It used to compare the exact origin, which blocked typed URLs that a click could reach: a bookstore measured on 2026-09-14 spreads home, product, search and store across four subdomains, so a stored product URL was unreachable from a session opened on the home origin. The lease (FWL-017) and the stored login file are still per exact origin. A session never re-binds: discovery of an unknown site happens in its own session, and the real session begins on the origin found.

## The server answers a page's native dialogs, and says so

ABR-036

With no dialog listener Playwright dismisses every `alert`, `confirm` and `prompt` without a word, so the same cart's "선택삭제" — a `confirm("선택한 상품을 삭제하시겠습니까?")` — was cancelled every time, and the agent saw an unchanged cart with no reason (2026-10-18). A dialog stops the page until it is answered, so the server answers at once and keeps what it saw; the next `click_element`, `select_option`, `open_url` or `page_tree` response carries it under `dialogs`, with its message and the answer given. The default answer stays Cancel, because a confirm is often the last gate before something irreversible and an agent should pass it on purpose: `click_element` with `acceptDialog: true` answers OK to every dialog from that click until the agent's next call — until the next call rather than during the click alone, because some pages open the confirm only after a request comes back. The audit records each dialog's type and answer, not its text.

## Every session is headful Google Chrome

ABR-013

The caller used to pick the engine and the mode per session (FWL-055), and the server remembered the pair that last reached a login (FWL-065, FWL-067), because a bot manager blocks by serving an ordinary page and a wrong pick failed without a sign. Headful Chrome is the pair that gets through — Coupang answered 403 to headless and 200 to headful from the same address (2026-09-30) — so the choice, the memory and the chromium-only user-agent override went; `browser` / `headless` sent by a caller written for the old schema are dropped rather than rejected. On the server nobody watches the windows: the scheduled task runs S4U, without a logon, and headful Chrome works there — measured on the previous home server on 2026-10-09, it opened Coupang's login page and rendered Korean text, and on the GPU server on 2026-10-17 a stored login opened Coupang's cart. The window is maximized, and opens at 1280x800 where nothing can maximize it; left alone Chrome opens at 945x973, narrow enough for some sites to switch to a tablet layout. Chrome fits a window to its screen, and that session's virtual screen is 1024x768, so on the server the viewport is about 1024x690 either way — measured the same day, wide enough that Coupang's home and search results kept their desktop layout. Korean locale and Seoul time come from Chrome's process environment (`TZ`, `LANG`, `LANGUAGE`), not from emulation, which would leave a CDP Emulation trace for a bot manager to find. Only the test suite launches bundled Chromium headless (`testLaunch`), so `npm test` needs neither Chrome nor a display.

## patchright rather than Playwright

FWL-028

patchright rather than Playwright: CDP `Runtime.enable` leaves no trace. The sites that also block chromium and headless fingerprints are half of why every session is headful Chrome (ABR-013). The version is pinned exactly (`1.63.0`) because apps `connect()` to this server through the WS channel and Playwright's protocol requires the same major.minor on both ends — a 1.63 client against a 1.62 server was refused with 428 (2026-10-09); apps and server move together.

## The audit log marks process restarts

FWL-065

Sessions the server was killed under leave no `session_end` (4 of 61 in the live log), which is indistinguishable from an abandoned session without a `server_start` line to read the gap against.

## Seeding a login is optional and a logged-out session is not an error

FWL-045

The old fail-closed `login_required` check made every new site an operator task. The first `session_end(loggedIn=true)` for an origin creates its stored login.

## The server reports only what it knows about login

FWL-046

The server reports only what it knows about login: `storedLogin` says a stored context was injected, nothing more. Selector-based login checks were retired — they duplicated the agent's own judgment from the page tree, cost a navigation at begin, and needed per-site selectors nobody maintained.

## Stored logins are AES-256-GCM under a per-account key

ABR-005, ABR-019

What the encryption buys is narrow and deliberate: the key lives in the launcher outside the data folder, so a backup of the data folder — the home server's backup is a copy of its `Frony\` folder — or anything else that reads it holds ciphertext rather than session cookies. Whoever can read the launcher is not stopped. `AUTORO_STATE_KEY` goes through scrypt with a fixed salt, and each account's key comes from that by HKDF over the account id, so one account's file moved into another's folder does not open. A file that does not decrypt — the key changed — counts as no stored login, and the next `session_end(loggedIn=true)` overwrites it, so a new key heals one site at a time.

## Cookies are re-persisted only on `session_end(loggedIn=true)`

FWL-026

Cookies are re-persisted only on `session_end(loggedIn=true)`, and skipped when the new state is smaller than the stored one (FWL-025). That shrink guard protects against a wrong `loggedIn=true`, not against any particular bot manager.

## A login provider's cookies are stored on their own and injected into every session of the account

FWL-070

A stored login holds only its site's registrable domain, so a sign-in through Google, Naver, Kakao or Apple was thrown away at `session_end` and a site joined through a provider re-authenticated on every run — and met the provider's automation refusal or second factor every time. Cookies on the four allow-listed provider domains now go to the account's `idp-<domain>.enc`, under the same lock as every stored login (rule 11) and the same shrink guard (FWL-025), and are merged into every session of that account, which is what one browser profile does. This is a deliberate raise in what is at stake, not a new leak path: the artifact is a provider account session rather than a shop login, and it was accepted for a single-operator home server (2026-09-14). Provider files are not sites — `hasStorageState` skips them. Any third-party cookie outside the allow list is dropped as before.

## Stored logins are cleared by the agent, not on an admin screen

ABR-019

There is no management UI; when a site rejects its stored login or the login is tangled, the user tells the agent and `stored_login_clear` deletes that account's file for the site — or, given a provider's origin, its provider file. It does not touch an open session, which would only write the cookies back at `session_end`.

## Login credentials live in the vault

With no stored login, the agent fills `{{vault:<site>.login.id}}` / `.password` on the login page itself rather than an operator pre-seeding a cookie. For an account with no open vault, a session without a stored login stays logged out.

## The vault is the operator's, opened from a file on the server

ABR-024, user decision 2026-10-16

Its values came from environment variables while the browser ran on the agent's own machine (ABR-004); on a shared server those would be the operator's, not a customer's, so ABR-019 pointed the vault at AutoroVault on the user's PC and ABR-020 built the sealed socket that fed it, and the plan's rewrite then dropped AutoroVault and automatic payment with it (ABR-021). The user brought automatic payment back for the operator's own company only: `AUTORO_VAULT_ACCOUNT` names that one account, and its vault opens from `vault.enc` in the data folder — FronyBrowser's vault file, carried over in shape, under a passphrase stored nowhere. Every other account's vault stays closed and its `{{vault:key}}` fills answer `vault_not_open`. Customers are a later decision, and the user accepted that until then a login ID and password are guarded by the account boundary alone, with no grant. The file is AES-256-GCM under scrypt of the passphrase, salted from `AUTORO_STATE_KEY` (ABR-027), so neither the launcher nor the passphrase opens it alone, and a copy of the data folder cannot even be guessed at. FronyBrowser's DPAPI was carried over first and could not write the file: user-scope DPAPI answers "Access is denied" on the previous home server both in an ssh session and in the S4U task, which logs on without a password and so cannot reach the user's master key (measured 2026-10-16), and machine scope would let any process on the machine open it. A changed `AUTORO_STATE_KEY` therefore locks the vault for good: delete `vault.enc` and set every key again. The server process reads and writes the file, because the open vault lives in its memory; the vault page and `npm run vault` only pass the passphrase and values to it. The user fills and unlocks the vault from a page at `http://<tailnet IP>:9441/vault`, on the WS channel's port (ABR-025): any tailnet device, a phone included, reaches it, and the passphrase is its only lock. A wrong passphrase holds every passphrase request for three seconds, which slows guessing and keeps a run of guesses from stalling the server on scrypt. The page is FronyBrowser's console carried over at the user's request (ABR-026, ABR-028) — its design tokens, fonts, rail, the Personal, Card and Passport groups, a group per platform with its three keys and a site, keys added to any group, a pay grant check on every key, Test Mode with held keys, Reset, rows and dialogs; the sign-in screen, label seeding and public flags stayed behind, and the unlock timer came back with ABR-029. Reset and Test Mode take no passphrase, as in FronyBrowser's console: Reset exists for a forgotten passphrase and destroys the values without reading them, and Test Mode is a server setting rather than a value, so the tailnet is their only gate. It is static files the server reads at start, with no build step, under a CSP that runs only its own script. Because the server asks for the passphrase on every write, the page keeps one that worked in the tab's memory — never in browser storage — so a group saves without asking again until the tab reloads. A public page was ruled out because the values would cross Cloudflare in the clear; `npm run vault` on the server does the same over loopback, and the deploy handoff stays loopback-only. A request that proves the passphrase opens the vault for 30 days, and then it locks itself (ABR-029, user decision 2026-10-16; `AUTORO_VAULT_TTL` changes the span). It first stayed open until a restart, because payment runs unattended and a timeout only sends the operator back to the page. The keys with no site changed that: a Personal or Card value can be typed into any site, so whoever holds the company's account key could open a session on a page of their own and fill it there for as long as the vault is open. A month bounds that window and keeps the operator's visits rare. Every request that proves the passphrase starts the month again, which is all the page's Extend does. The lock is checked whenever the vault is read rather than set as a timer, because a month is past `setTimeout`'s 24.8-day limit. A deploy hands the open vault across through a file under a key from `AUTORO_STATE_KEY` that the next process reads and deletes within ten minutes (FWL-042); the file carries the time the vault locks, so a deploy never extends it. A crash or a reboot leaves it locked. Key names are FronyBrowser's `group.subject.field` (ABR-028). A platform group holds `<platform>.login.id`, `.login.password` and `.pay.pin`, and these carry their site again (ABR-020): a value is typed only into a frame of that site (since ABR-045; a session on that site alone was enough before), so an agent talked into filling a password on another page gets `origin_not_permitted`. The Personal, Card and Passport keys (`profile.personal.phone`, `card.personal.number`, `passport.personal.number` and the rest) carry no site and are typed on any site, because a card or an address goes to every shop and to whatever payment frame it uses (user decision 2026-10-16); a key added to a platform group takes the group's site. The OAuth group holds the four sign-in providers' IDs and passwords (`google.login.id` and the like), each tied to its provider's sign-in origin, which is what a shop that signs in through Google reaches: the value is typed into the provider's page, and the provider's session is then kept on its own (FWL-070). Type, label and the grant flag are stored per key and chosen on the page: it ticks the grant on every `.pay.pin` and on the card password, and unticking one asks first, as FronyBrowser's console did. A file written before ABR-028 holds no flags, and its keys get the defaults — `.pay.pin` with a grant, everything else without. A conversation is still never a way to hand over a secret. Any `AUTORO_` variable the launcher does not use as a setting or a server key is reported at start and stripped from the environment before Chrome starts, as are the three server secrets.

## A used grant stays used however it is spelled, and a site-bound key goes only into a frame of its site

ABR-045, 2026-12-06

Two gaps closed together. Single use was checked on the raw token string, but Node's base64url decoder takes several spellings of the same bytes — `=` padding, whitespace, `+` and `/`, other values in the unused bits of the last character — so a used grant written another way verified again until it expired. Now a token whose segments do not re-encode to exactly themselves is `malformed` before the signature is checked, and single use is recorded by the decoded signature bytes, which cannot be re-spelled; either alone would close it, and both together mean a slip in one does not reopen it. The issuer already writes canonical segments (Node's `toString('base64url')`), so the contract tightened without a change on its side, and the caller still sees only `grant_invalid`. A site-bound key used to be filled when the session's origin or the frame's origin was on its site. The session's origin never changes and the page's own redirects are not restricted (FWL-069), so once a shop page navigated or framed another domain, its login password was typed there. Now a site-bound key goes only into a frame whose origin is on its site — which still covers a provider's sign-in page reached from a shop. The one exception is a key carrying the `grant` flag, the payment PIN that a payment gateway's iframe on its own domain asks for: it may go into another domain's frame while the session is on its site, because the pay grant binds that fill to a transaction the issuer approved. Site-less Personal, Card and Passport keys still go anywhere (ABR-028), and a wrong site still answers `origin_not_permitted`.

## The server presses secure-keypad digits itself, and finds them itself

FWL-033, ABR-032

The selectors used to come from the caller's guide, and no guide had carried them since FronyShopping handed the payment to the person: on 2026-10-17 an agent reached Coupang's PIN keypad with a pay grant and stopped there. Keeping CSS for every keypad in every calling service is the per-site operator task FWL-055 removed, so `keypad: true` has the server look in the ref's frame — buttons or links whose label is one digit, each digit exactly once, or failing that, elements with a data-PNG background read against the built-in glyph template, where only a cell that matches a digit exactly counts and all ten digits must be found once each. Anything less is `keypad_unresolved` with nothing pressed, and the keys are found again before every digit because some keypads reshuffle on each press. The selector forms stay for a keypad the server cannot read alone. The grant is consumed only after the fill succeeds, so a failed attempt can be retried. A sprite keypad is read by exact glyph matching against a template (FWL-038), and the template is operator data, not code (FWL-073): the built-in one is the font of a single measured keypad, so another site's keypad needs its own, made from one saved sprite with `npm run keypad-template` into `keypads/<name>.json` and named by the caller as `template`. A name the server has no file for is `bad_request`, kept apart from `keypad_unresolved` on purpose — one says make a template, the other says the selectors or the site changed.

## A platform names the provider it signs in through

ABR-051, user decision 2026-12-29

A site joined through Google has no ID or password of its own, but its vault group asked for both, and an agent that read `vault_list` found no key for the site and stopped, although the Google keys that would have signed it in were there. So the user picks the provider for the group, once, and `vault_list` reports the site under `signInWith`. The choice is not a secret, so like Test Mode it needs no passphrase and lives in a plain JSON file; the provider's ID and password stay in the vault once, under OAuth, and are still typed only on the provider's own sign-in page.

## Test Mode is a setting, not a rule

FWL-035

It rehearses a checkout without paying: every check on a grant-flagged key still runs, and then nothing is typed. A keypad is still read to the end — every digit of the PIN found on it — and nothing pressed (ABR-032), so a rehearsal that answers `dryRun: true` has proved the keypad as well, and one that cannot read it answers `keypad_unresolved` before a real payment would. The agent is told (ABR-030, user decision 2026-10-16): `vault_list` shows `testMode`, and the skipped fill answers `dryRun: true`. FronyBrowser v0 kept the response identical on purpose, so that an agent could not behave differently in rehearsal than in production, but an agent that cannot recognise a rehearsal ends it badly: the payment page waits for a PIN that never comes, the agent fills again and meets `grant_invalid` on the used grant, and nothing stops it from reporting a purchase that never happened. Told, it stops at the payment step and says so. An account without a vault always sees `testMode: false`, since the switch covers vault keys only. It is a switch on the vault page, server-wide, kept in `test-mode.json` in the data folder so that a deploy restart cannot quietly turn a rehearsal into a real payment (ABR-028, replacing the launcher's `AUTORO_TEST_MODE`): the operator is the only user for now, and a per-account switch waits until customers arrive (2026-10-09). Holding single keys back from a test run (FWL-056) came back with it: a held key's fill answers `key_held`, unlike the silent PIN skip, because a held key means stop rather than submit an empty field.

## `fill_field` types real keystrokes, and the tree shows `[disabled]` / `[readonly]`

FWL-075

Playwright's `fill()` sets the value and fires only `input` and `change`; a form whose rule check and "enable the next field" hang on `keyup` never runs it, so the confirm field stays disabled and every fill and click on it ends `element_not_actionable` — measured on a bookstore's sign-up form on 2026-09-15, six identical failures in a row, because the tree also gave no sign the field was disabled. The agent has no key-event tool and no `evaluate` (rule 2), so this is the server's to fix: the value is cleared, then typed through CDP key events, which is what the site was written for and what a bot manager expects; it still never leaves the process. The state flags are booleans, not values, the same line rule 1 already draws for `[checked]`.

## The tool that returns the element tree is `page_tree`, not `snapshot`

FWL-060

The picture of the page is `page_image`, and the conventional pair — `snapshot` / `screenshot` — differs by two letters, which is a poor thing to ask a model to choose between under time pressure. Both are named after what they return instead. The internal vocabulary still says snapshot (`SafeSnapshot`, `buildSnapshot`): the artifact is unchanged, and the tool name is the only part an agent reads.

## The default page tree is lean

FWL-044, narrowed in FWL-059

The default page tree is lean: it drops only decoration and repetition — unnamed or duplicated images, footer regions, and text an element line already carries as its name — and folds unnamed runs. `raw: true` is the escape hatch, and refs are identical in both modes. There is one verbosity dial, not two: body text used to be dropped unless it looked like a price, but that rule guessed at what matters and hid inline errors and click results, and **an agent cannot ask for what it cannot see is missing** — the symmetric-looking argument for an opt-in flag does not hold. A name is cut at 60 characters with a price that falls off the end appended, because a product card is one link and its price is why the agent is reading it.

## The tree is cut at a budget, and the cut says so

FWL-076

Measured on 2026-09-15, an ordinary page is already 13–24k characters — a bookstore home 13.9k, its search results 13.3k, a marketplace home 23.5k and 41.6k raw — and a checkout page carried 448 input elements on its own. Past that an MCP client truncates the response itself, and a truncated tree looks exactly like a short one: the agent hunts for a button that was silently cut away, finds nothing, and tries the same thing again. So the server does the cutting, at 30,000 characters and on a line boundary, and the last line says how many lines did not fit and names the ref to resume from, which `after` takes. No line disappears without a line saying it did, and a huge page is read in parts rather than lost. Degrading to interactive-only lines instead was rejected: it silently drops the body text FWL-044 deliberately restored — an inline error, a stock notice — and the whole point here is that the caller can still reach everything.

## A `ref` slice descends into a collapsed click target

FWL-077

The default tree emits only the outermost `clickable` of a nest, because `cursor: pointer` is inherited and otherwise every wrapper becomes its own line. A custom dropdown loses everything to that rule: its items are plain list elements with no role, no href and no handler of their own, so the container is the only target and a dozen items end up concatenated inside its **name** — measured on a bookstore's order page on 2026-09-15 as `clickable "카드를 선택해주세요신한카드KB국민카드BC카드(페이북)…"`, cut at 60 characters, the items carrying no ref to click and the last of them not even legible. `raw: true` does not rescue it, because raw changes what is printed, not what is collected. So when the caller names a `ref`, elements inside it that carry their own text and have no text-bearing child come back as their own lines; inside that root the cursor test is dropped as well, since sitting inside an element already chosen as a click target is the evidence. The default tree is untouched — descending page-wide would add hundreds of lines to exactly the pages FWL-076 is trying to fit.

## A text line that stands alone in its element carries a ref

ABR-035

Coupang's cart draws its "삭제" and "선택삭제" as bare `div`s — no role, no attribute, not even `cursor: pointer`, the handler delegated by React to the document — so nothing in the DOM says they can be clicked, and on 2026-10-18 an agent asked to empty the cart saw them as text and stopped. The handler itself cannot be found: React keeps it on the document, and reading React's props means running in the page's own script world, which patchright stays out of to go unseen (FWL-028). So the words are the target: a text line whose element holds no other text-bearing element gets that element's ref, and a click there bubbles to whatever handler the site has. Text that shares its element with other elements gets none, because a click lands on the element's center, which need not be the words. Text refs are numbered after every element ref of every frame, so an element's ref is the same whether text is collected or not (`filter: 'interactive'` collects none). Text under a `display: none` ancestor is no longer collected: the walker checked only the parent's style, and the same cart's hidden mobile layout printed every "삭제" twice. An icon-only control — the cart's −/+ quantity `div`s, background images with no text — is still invisible to the tree.

## `scroll_to_element` takes a ref, not a pixel offset

FWL-061

A window-level scroll does nothing when the element sits in a modal or side panel with its own overflow, and checkout flows are full of those. The agent always has refs, so a ref costs it nothing.

## `page_image` is the one response the scrubber cannot clean

FWL-062

Plain-text matching finds nothing inside pixels, and scrubbing the base64 instead would be worse than useless — a card's last four digits are one of its variants, and four digits appear somewhere in any 200 KB base64 string, so a false hit would corrupt the image. Input fields are masked in every frame before the shutter, which draws rule 1's line in pixels; the masks reach into the payment iframe, which is where the card number lives and where a main-frame-only implementation would have left exactly the wrong field showing. What the site itself renders — a delivery name, phone, address — is captured as it looks. That is a deliberate trade and the tool description says so: the tree redacts those, the picture does not. Masking by value was considered and dropped: boxing the matching element covers far more than the value and the card's last-four variant matches stray digits, while rewriting the DOM before the shot is something this codebase does not do — `safeText` clones rather than mutates, and a checkout page under a bot manager is the worst place to start.

## `page_image` is scaled to a 1024px long edge

FWL-066

`page_image` is scaled to a 1024px long edge, and that is not a parameter. A 1920x1080 shot costs about 1,844 tokens and most of it buys nothing: read at a 1024px long edge, the same search page still gives up every price, filter count and sort option for 786 tokens, while at 640 a price read as 1,640 where it was 2,640 — the one thing the picture exists to convey, wrong, and wrong silently rather than illegibly. A parameter would only invite an agent to pick at random. The downscale is a box filter so that solid regions keep their exact colour: the input masks are large solid rectangles, and only their edge pixels blend. Size is read back from the resulting PNG rather than from the viewport, which also retired the `evaluate` that read `innerWidth` because `viewportSize()` is null on the `chrome` profile.

## A tool description stands on its own

ABR-031

Some clients never show an agent the server's instructions: a review on 2026-10-17 read the descriptions alone and took "any subdomain of it" to mean `cart.` was off a `www.` session, found no word on repeating a lost `session_begin`, and expected the user to take over a window nobody can see. So what an agent needs at the moment it calls a tool — the site range, what a repeat does, that nobody can take over the window, how a keypad is entered — is said in that tool's description too, even where the guide already says it.

## The agent's guide is the `help` tool; the instructions only point to it

ABR-039, owner rule 2026-10-28

Chat clients do not reliably put a server's instructions in front of the model — ChatGPT weighs about the first 512 characters, Claude Code cuts them at 2KB, and with many connectors tool search shows only tool names until the model looks one up — and ours had grown to 6.2KB. So the instructions say, within 512 characters, what this server is and to call `help` first, and `help` returns `backend/api/guide.md` whole as one Markdown text block rather than JSON, through the scrubber like every other response (rule 3). A description opens with when to use the tool and stays under 2KB, which moved the finer rules of reading the tree into the guide; what an agent needs at the moment of the call stays in the description (ABR-031). Every error carries `next`, what to do now — the tool to call again, or to tell the user and stop — because a tool result is the one thing every client shows the model.

## A description opens in the user's own words, and `help`'s holds none of them

ABR-040, ABR-041, owner rules 2026-10-28 and 2026-10-29

With many connectors, claude.ai's tool search hands the model a few tools picked by matching what the person typed against names and descriptions, and the model stops at what it gets: asked in Korean for one customer group's events, another of the owner's servers was handed only its `help`, whose short description held the group's name, while the tool that answers had English alone. So every working tool's description opens with "Use it" and the words a person would type — open a website, sign in, take a screenshot — and `help`'s description says it is for questions about this service itself and names five working tools, `session_begin`, `open_url`, `page_tree`, `click_element` and `fill_field`, with no word a person would type about browsing, signing in or paying. The descriptions first opened with a line of Korean as well (ABR-040); the owner took that back the next day (ABR-041), so everything an agent reads is English, and a Korean query that matches the English less well finds those five names in `help`'s description instead. No service or site is named (FWL-039). The six tools named by a bare verb were renamed to a verb and its object — `click_element`, `fill_field`, `open_url`, `select_option`, `scroll_to_element`, `wait_for_element` — because a bare `click` or `wait` says nothing a search can match. Only the tool names changed: the handlers, the audit log's events and the target's intents keep the short names, so an audit line written before and after the rename reads alike.

## The WS channel hands an app a whole browser, one per connection, on the tailnet and through the tunnel

ABR-022, user decisions 2026-10-10; ABR-037

The operator's own apps that crawl — the data pipelines first — need Playwright itself, not a dozen tools read by a model, so the channel speaks Playwright's own `connect()` protocol and the app gets everything: `evaluate`, input values, its own contexts. That is safe because nothing of the server's is in that browser: it is launched fresh for the connection on a throwaway profile, no vault value is ever filled into it and no stored login is injected, and it is closed when the connection ends, so one app's cookies never meet another's, let alone another account's. An app that wants to stay signed in keeps its own `storageState`. The connection is authenticated by a ticket rather than by the gateway, because the gateway is a Vercel function and cannot hold a WebSocket: the app fetches the ticket from `/ws/ticket` through the gateway with the account's ordinary agent key — no key kind of its own (user decision) — and the ticket carries the account id the gateway vouched for, single use, good for 60 seconds, signed under a key derived from `AUTORO_STATE_KEY`. It rides in the `x-autoro-ticket` header, not the URL, which is the part that gets logged. The server only checks the ticket and moves bytes: the upgrade is replayed to the browser's own loopback server at its random path, which answers the handshake itself. The channel listens on the server's tailnet address, and at first only there, because every app that needed it ran on the tailnet (user decision: tailnet first). Grok Bot then needed it from a VM abroad, whose address Korean sites block, so on 2026-10-21 the owner opened it to cloud apps: the tunnel forwards `/ws` alone to the tailnet listener, the ticket response carries `publicUrl` beside the tailnet `url`, and the browser's traffic leaves from the home address. The ticket stays the only authentication, from wherever the connection comes; what the tunnel adds is a guard on that port — a request that came through Cloudflare is taken only as a `/ws` upgrade, so the vault page stays on the tailnet even if the ingress widens. Cloudflare closes a WebSocket that carries nothing for about 100 seconds, and Playwright sends no pings of its own: a tunnel connection left idle dropped at 129 seconds, while one with a round trip every 30 seconds held six minutes (2026-10-21). So on a connection that came through Cloudflare the relay puts a ping frame toward the app every 30 seconds — only between frames, which it finds by following the frame headers in the browser's bytes — and the app's WebSocket answers it on its own. Tailnet connections are left as they were. A cloud app's account is held to a number of concurrent connections from the launcher's `AUTORO_WS_CAPS`, checked before Chrome starts and freed when the connection ends: the VM's account gets four — two until 2026-11-02, when three of its four collectors ran at once and the third was refused — so a loop gone wrong there cannot take the memory the operator's own apps and agents share, and an account not listed keeps the memory floor alone. The memory floor of `session_begin` applies to every connection as well, and the gateway counts each ticket as one call.
