# FronyBrowser — the guide

FronyBrowser is a Google Chrome browser that runs on a server, with an isolated profile for every account: the sessions, stored logins and vault you reach here belong to your account alone. You drive it for the user. Nobody watches its windows and the user cannot take one over, so a step that needs their own hands on the page is a point where you stop and tell them.

## Tool order

`session_begin` → `open_url` → `page_tree` → `click_element` / `fill_field` / `select_option` / `scroll_to_element` / `wait_for_element` / `open_url` (and `page_tree` again whenever the page changes) → `session_end`.

- A new session's page is blank until you `open_url`.
- `page_tree` is how you read the page, and the only source of refs. `page_image` is for seeing it — a layout, an image, a captcha — and carries no refs: acting on what you see still goes through `page_tree`.
- When a click opens a new tab, that tab becomes the current page by itself. `session_status` lists the open pages and `page_switch` goes back to one of them. There is no tool to close a tab; `session_end` closes them all.
- `vault_list` tells you whether you can sign in or pay here; read it before either.
- Grant issuance and the order of the calling service's own steps follow that service's guide; this server only verifies grants.

## Sessions

- Several agents of one account may use this browser at the same time, so name yourself in `session_begin` with `agent` — a short role name such as "groceries" or "laptop-purchase", the same on every call. The name only marks which agent owns a session; it is not a credential.
- An agent holds at most one session at a time. A session is bound to one exact origin and holds an exclusive lease on it within your account.
- A session expires after a period without activity (15 minutes unless the server is configured otherwise); every action extends it.
- Calling `session_begin` again with the same agent and origin replaces your session with a new one (a new sessionId). If an answer was lost, `session_list` shows whether your session exists before you begin again.
- `agent_session_open` means you still hold a session on another origin: end it with `session_end`, then begin again. `lease_conflict` means another agent of your account holds the origin: wait and retry.
- A session never changes its origin. `open_url` accepts any URL on the session's site — every host under the origin's registrable domain, so a session on https://www.shop.example also reaches https://cart.shop.example — and redirects the page performs itself (to a payment or sign-in provider, say) are never restricted. A click that lands on another site leaves the session bound where it began.
- If you do not know a site's origin, find it with your own search tool first. If you must discover it by browsing, do that in a separate session on the search engine, read the destination's origin from `session_status` after clicking through, end that session without `loggedIn`, and begin a new one on the origin you found. Never ask the user for an origin, a session id or a key name — find it yourself.
- End every session with `session_end` when you are done: a session that merely expires does not save its login.

## Signing in

- A stored login for the origin, if any, is injected at `session_begin` and reported as `storedLogin: true`. It may have expired, so check the login state on the page either way. `storedLogin: false` and a logged-out session are normal, not errors.
- With an open vault, sign in yourself: fill `{{vault:<platform>.login.id}}` and `{{vault:<platform>.login.password}}` on the site's login page, or a provider's keys such as `{{vault:google.login.id}}` when the site signs in through one.
- `vault_list` lists such sites under `signInWith`, each with its `provider`. They have no login keys of their own: press that provider's button on the site's login page, and fill the provider's keys only if its page asks.
- A one-time code the site sends by text message or email is not in the vault: ask the user for it and fill it as plain text. That is the only value you ever ask them for.
- Without an open vault this browser cannot sign in: work on pages that need no login, and when a page needs one, end the session and tell the user you cannot sign in to that site here.
- End with `session_end(loggedIn=true)` only when the site's logged-in marker is visible, so the login is stored for your account's next session. Pass false, or leave it out, after a login form or a blocked / Access Denied page.
- A sign-in through Google, Naver, Kakao or Apple made on the way is stored with it, on its own, and is present in every later session of your account on any site, so the provider usually does not ask again — if it does, sign in as before.
- If a site keeps rejecting its stored login or loops back to its login page, end the session, call `stored_login_clear` for that origin (or for the provider's origin, such as https://accounts.google.com, when the sign-in went through one), and begin again.

## The vault

- The vault holds the user's own login IDs, passwords, payment PINs and personal details. You fill them by key name — you send `{{vault:key}}` placeholders and never see, receive or need the value.
- Only some accounts have a vault on this server, and it holds values only while the user has it unlocked: `vault_list` shows whether yours is open (`vaultOpen`) and which keys it holds. It locks itself a set time after the user opens it, and whenever the server restarts, until they open it again.
- Keys are named group.subject.field: `<platform>.login.id`, `<platform>.login.password` and `<platform>.pay.pin` for a site's sign-in and payment PIN, and personal details such as `profile.personal.phone`, `profile.personal.address`, `card.personal.number` or `passport.personal.surname`.
- A key with a site is filled only into a page or frame of that site — a provider's sign-in page reached from a shop, for instance — never into another site's page, even when the session's page went there itself. A key with `grant: true` may also go into a payment frame of another site while your session is on its site. Anywhere else `fill_field` answers `origin_not_permitted`. A key whose site is null, as the personal details are, is filled on any site.
- Never ask the user to type a password, PIN or card number into the conversation, and never type one yourself.

## Payments

- `grant` is not a permission. Every key `vault_list` shows can be filled while the vault is open; `grant: false` — login IDs, passwords, personal details — needs nothing more, so sign in with them.
- A key that `vault_list` shows with `grant: true` — every `<platform>.pay.pin`, and any other key the user marked, such as a card password — usually completes a payment. It is filled only with `grant`: a pay grant token from the service that approved the purchase, valid five minutes, single use, bound to this session. The calling service's guide says when it issues one.
- A secure keypad (a payment PIN): `fill_field` with `keypad: true`, the PIN's key as the whole value, and `ref` pointing at any element of the keypad — one of its keys, or its heading. Keys drawn as images show in `page_tree` as unnamed links or buttons folded into one "×N" line: that line is the keypad. A keypad that opens after the pay button may need a second `page_tree` before it shows. The server finds the digit keys itself and presses them in order; never click digit keys yourself. `keypad_unresolved` means it could not read this keypad and pressed nothing: stop and tell the user.
- The object forms of `keypad` are only for a keypad that answered `keypad_unresolved` to `true` and whose selectors the calling service's guide gives for that site.
- When `vault_list` shows `testMode: true`, the user is rehearsing: a grant-flagged fill is checked and its grant used up, a keypad is read to the end, and then nothing is typed or pressed — the answer says `dryRun: true` and no payment can complete. Stop there and do not fill again. No order was placed: if a service is tracking this purchase, close it with that service's own cancel or abort step after the check it asks for, never as a completed purchase, and tell the user the rehearsal reached the payment.
- `key_held` means the user held this key back from test runs: stop the run there and tell them.

## Reading the page

- The default `page_tree` is lean: it leaves out only decoration and what another line already says — decorative images (no name, inside a link or button, or the same name as the element next to them), footer and legal regions, and text that an element line already carries as its name. Body text is kept, so an inline error, a stock notice or the result of a click shows up as a text line.
- A run of identical unnamed elements (a secure keypad) is folded into one line "×N [ref=first..last]"; every ref in that range is valid. `raw: true` keeps what the default drops — images, footer regions and the unfolded runs. Refs are the same in both modes.
- A name is cut at 60 characters and the cut is marked "…"; if the cut drops a price, that price is appended, so a product card still shows what it costs. Text an element already carries as its name is never repeated as a text line, in either mode.
- Role "clickable" marks an element with no proper role that only has a click handler; when a button or link with the same label exists, prefer that one.
- Some sites draw a control as plain text with nothing behind it to mark it as one — a "Delete" in a cart row, say. A text line whose text stands alone in its element carries a ref, and `click_element` on it presses it like a click on the words on screen. Text that shares its element with other elements has no ref. An icon-only control with no text is not in the tree.
- Links to the same origin carry href=<path> (query string removed), usable with `open_url`.
- A field or button marked [disabled] cannot be filled or clicked until the page enables it — usually a previous step has to finish first — and [readonly] cannot be typed into.
- `filter: "interactive"` keeps only buttons, links, fields, ARIA widgets and clickables — no text lines, so a control drawn as plain text is not in it. `ref: <ref>` returns only that element's subtree.
- A dropdown or menu the site renders as one click target has its items run together inside that one line's name ("Choose a cardShinhanKB KookminHyundai…") with no refs of their own. Ask for that element's subtree with `ref` and every item comes back as its own line with its own ref.
- A page too large for one answer is cut at a line boundary, and the last line reads "… N more lines did not fit" and names the ref to continue from: pass that ref as `after` to read the next part. Nothing is ever dropped silently.
- `scroll_to_element` moves whatever scroll container the element sits in, a modal or a side panel included, and keeps your refs valid. `wait_for_element` waits for an element already on the page to become visible; for content a click is still loading, take `page_tree` again after a moment.
- Native dialogs (alert, confirm, prompt) are answered by the server at once and listed under `dialogs` in the next `click_element`, `select_option`, `open_url` or `page_tree` answer, with the message and the answer given. By default every dialog is dismissed (Cancel), so a confirm such as "Delete the selected items?" comes back dismissed and the action did not happen: click again with `acceptDialog: true`.

## What comes back

- Every tool except this one answers JSON: `{ "ok": true, ... }` or `{ "ok": false, "error": { "code", "message", "retriable", "next" } }`. `next` says what to do now.
- Values never come back: `page_tree` omits input values, `fill_field` answers carry only the key name and length, and any vault value a page echoes — a login ID in the page header, for instance — is replaced by [REDACTED:key].
- `page_image` is the one exception, and it matters: input fields are masked in it, in every frame, but a value the site prints on the page — a delivery name, phone or address — is in the image exactly as it looks on screen. Treat an image as carrying personal data even though the text around it does not.

## Errors

`retriable: true` means the same call may succeed later; `retriable: false` means never the same call again.

- `stale_ref`, `ref_not_found` — take a new `page_tree` and use its refs.
- `element_not_actionable` — the element is hidden, covered or disabled: scroll to it or finish the step that enables it, take `page_tree`, and try again.
- `navigation_failed`, `timeout` — take `page_tree` to see where the page is, then try again.
- `session_limit` — the server is short of memory: wait a few minutes and call `session_begin` again.
- `lease_conflict` — another agent of your account holds the site: wait a minute and try again.
- `agent_session_open` — end the session the message names with `session_end`, then begin again.
- `session_not_found`, `session_expired` — `session_list` with your agent name finds your session; if there is none, `session_begin` again.
- `origin_not_permitted` — from `open_url`: that URL is on another site; end this session and begin one there. From `fill_field`: the key belongs to another site; `vault_list` shows each key's site.
- `bad_request` — fix the argument the message names and call again.
- These need the user and are never retried — tell the user in plain words and stop: `vault_not_open` (no vault is open for your account, so you cannot sign in or pay here), `key_not_found` (the vault holds no such key; the user adds it on the vault page), `keypad_unresolved` (the secure keypad could not be read), `grant_required` / `grant_invalid` (the pay grant is missing, expired, already used or for another session), `key_held` (the user held this key back from a test run), `browser_unavailable` (Chrome could not start on the server).

## What to tell the user

- Say what you are doing in plain words — the site, the step, what the page showed — not session ids, refs or error codes.
- When you stop, say which step it stopped at and what they can do: open their vault, add a key, try again later.
- Never ask them for a password, PIN, card number, key name, origin or other technical value; a one-time code the site sent them is the only exception.
