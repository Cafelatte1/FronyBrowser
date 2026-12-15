# FronyBrowser

A browser on a server, for AI agents and for your own apps, that keeps your secrets away from the model.

FronyBrowser runs headful Google Chrome on a home server and hands it out two ways:

- **MCP, for agents.** An agent connects through the Frony gateway (`api.frony.app/mcp/autoro/browser`) and drives a
  Chrome window with a fixed set of tools. Every account gets its own Chrome context and its own encrypted stored
  logins. The agent reads a page as an element tree or a picture and acts on it by ref; it never gets script
  execution, an HTML dump or the value of an input field, and every response leaves through one scrubbing exit. Why
  each of those holds is in `docs/decisions.md`, "The numbered absolute rules".
- **WebSocket, for apps.** An app that crawls fetches a ticket through the gateway with its account key and calls
  Playwright's `connect()` on the tailnet. Every connection gets a fresh Chrome of its own, closed when the
  connection ends, and the app has the whole browser.

Signing in and paying use a vault: the agent sends `{{vault:key}}` placeholders and the server types the login ID,
password or payment PIN, which never reaches the agent. Only the operator's own account has a vault, filled and
unlocked from a page on the tailnet; for every other account a placeholder answers `vault_not_open` and a page that
needs a login is handed to the user. A payment PIN is typed only with a pay grant from FronyShopping, the shopping
server that decides whether a purchase is right ([docs/pay-grant.md](docs/pay-grant.md)).

This is the code of the server its author runs every day. It is built for one operator on one Windows home server
behind the Frony gateway; running it elsewhere means reading `docs/deploy.md` and supplying your own gateway, tunnel
and secrets. Tags `v0.x` are the earlier standalone line (a local MCP server with a DPAPI vault); `v1.0.0` and later
are this one.

## Connecting an app

```js
import { chromium } from 'patchright'; // or playwright — 1.63.x, the server's version

const { ticket, url } = await (await fetch('https://api.frony.app/autoro-browser/ws/ticket', {
  headers: { authorization: `Bearer ${accountKey}` },
})).json();
const browser = await chromium.connect(url, { headers: { 'x-autoro-ticket': ticket } });
```

A ticket works once, within 60 seconds. `url` is a tailnet address, so the app has to run on the tailnet. The client
must be Playwright 1.63.x; another major.minor is refused. When the server is short of memory, `connect()` fails
with 503 — fetch a new ticket and try again later.

## Tools (MCP)

- Start here: `help` (the whole guide: tool order, sessions, signing in, payments, every error)
- Session: `session_begin`, `session_list`, `session_status`, `page_switch`, `session_end`
- Page: `page_tree`, `page_image`, `open_url`, `fill_field`, `click_element`, `select_option`, `scroll_to_element`,
  `wait_for_element`
- Vault and logins: `vault_list` (whether your account's vault is open, and its key names and sites),
  `stored_login_clear` (forget a site's stored login)

The folder `backend/api/src/handlers/` is the whitelist: a capability that has no handler there does not exist. Read
it before adding one.

## Development

```sh
npm ci
npm test             # unit + integration; bundled Chromium, headless, no Chrome or display needed
npm run typecheck
```

## Docs

`docs/` holds only what the code cannot answer: [decisions.md](docs/decisions.md) (why each rule holds),
[deploy.md](docs/deploy.md) (putting the server on a home server) and [pay-grant.md](docs/pay-grant.md) (the token
contract a grant issuer has to match). For anything about this codebase, read the code.

## License

MIT
