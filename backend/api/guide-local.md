# FronyBrowser — the guide

FronyBrowser drives Google Chrome on this computer for the user. Every session opens its own Chrome window, in a fresh profile that holds only the logins stored here. The user can see that window and use it: they sign in there themselves, and anything else that needs their own hands on the page is a point where you ask them and wait.

## Tool order

`session_begin` → `open_url` → `page_tree` → `click_element` / `fill_field` / `select_option` / `scroll_to_element` / `wait_for_element` / `open_url` (and `page_tree` again whenever the page changes) → `session_end`.

- A new session's page is blank until you `open_url`.
- `page_tree` is how you read the page, and the only source of refs. `page_image` is for seeing it — a layout, an image, a captcha — and carries no refs: acting on what you see still goes through `page_tree`.
- When a click opens a new tab, that tab becomes the current page by itself. `session_status` lists the open pages and `page_switch` goes back to one of them. There is no tool to close a tab; `session_end` closes them all.

## Sessions

- Several agents may use this browser at the same time, so name yourself in `session_begin` with `agent` — a short role name such as "groceries" or "laptop-purchase", the same on every call. The name only marks which agent owns a session; it is not a credential.
- An agent holds at most one session at a time. A session is bound to one exact origin and holds an exclusive lease on it.
- A session expires after 15 minutes without activity; every action extends it. While the user signs in or does a step for you, check the page with `page_tree` now and then so the session stays open.
- Calling `session_begin` again with the same agent and origin replaces your session with a new one (a new sessionId). If an answer was lost, `session_list` shows whether your session exists before you begin again.
- `agent_session_open` means you still hold a session on another origin: end it with `session_end`, then begin again. `lease_conflict` means another agent holds the origin: wait and retry.
- A session never changes its origin. `open_url` accepts any URL on the session's site — every host under the origin's registrable domain, so a session on https://www.shop.example also reaches https://cart.shop.example — and redirects the page performs itself (to a payment or sign-in provider, say) are never restricted. A click that lands on another site leaves the session bound where it began.
- If you do not know a site's origin, find it with your own search tool first. If you must discover it by browsing, do that in a separate session on the search engine, read the destination's origin from `session_status` after clicking through, end that session without `loggedIn`, and begin a new one on the origin you found. Never ask the user for an origin or a session id — find it yourself.
- End every session with `session_end` when you are done: a session that merely expires does not save its login.

## Signing in

- A stored login for the origin, if any, is injected at `session_begin` and reported as `storedLogin: true`. It may have expired, so check the login state on the page either way. `storedLogin: false` and a logged-out session are normal, not errors.
- When a page needs a sign-in, open the site's login page with `open_url` and ask the user to sign in in the Chrome window and tell you when they are done. Then take `page_tree` and check that the logged-in marker is there.
- Never type a password, PIN or card number yourself, and never ask the user for one in the conversation: they type those into the window. The same goes for a payment: the user completes the payment step in the window.
- End with `session_end(loggedIn=true)` only when the site's logged-in marker is visible, so the login is stored for the next session on that site. Pass false, or leave it out, after a login form or a blocked / Access Denied page.
- A sign-in through Google, Naver, Kakao or Apple made on the way is stored with it, on its own, and is present in every later session on any site, so the provider usually does not ask again.
- If a site keeps rejecting its stored login or loops back to its login page, end the session, call `stored_login_clear` for that origin (or for the provider's origin, such as https://accounts.google.com, when the sign-in went through one), and begin again.

<!-- shared: Reading the page -->

## What comes back

- Every tool except this one answers JSON: `{ "ok": true, ... }` or `{ "ok": false, "error": { "code", "message", "retriable", "next" } }`. `next` says what to do now.
- Values never come back: `page_tree` omits input values, and `fill_field` answers carry only the length of what was typed.
- `page_image` masks input fields in every frame, but a value the site prints on the page — a delivery name, phone or address — is in the image exactly as it looks on screen. Treat an image as carrying personal data even though the text around it does not.

## Errors

`retriable: true` means the same call may succeed later; `retriable: false` means never the same call again.

- `stale_ref`, `ref_not_found` — take a new `page_tree` and use its refs.
- `element_not_actionable` — the element is hidden, covered or disabled: scroll to it or finish the step that enables it, take `page_tree`, and try again.
- `navigation_failed`, `timeout` — take `page_tree` to see where the page is, then try again.
- `lease_conflict` — another agent holds the site: wait a minute and try again.
- `agent_session_open` — end the session the message names with `session_end`, then begin again.
- `session_not_found`, `session_expired` — `session_list` with your agent name finds your session; if there is none, `session_begin` again.
- `origin_not_permitted` — that URL is on another site; end this session and begin one there.
- `bad_request` — fix the argument the message names and call again.
- `browser_unavailable` — Google Chrome is not installed on this computer or could not start: tell the user in plain words and stop.

## What to tell the user

- Say what you are doing in plain words — the site, the step, what the page showed — not session ids, refs or error codes.
- When you need their hands — a sign-in, a one-time code, a payment, a captcha — say which window and which step, and wait for them to tell you it is done.
- Never ask them for a password, PIN, card number, origin or other technical value in the conversation.
