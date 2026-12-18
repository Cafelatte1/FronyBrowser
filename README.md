# FronyBrowser

A browser for AI agents that keeps your secrets away from the model.

An agent drives Google Chrome with a fixed set of MCP tools: it reads a page as an element tree or a picture and acts
on it by ref. It never gets script execution, an HTML dump or the value of an input field, and every response leaves
through one scrubbing exit — so a password the user types, or a value the agent filled, never comes back into the
chat. Why each of those holds is in `docs/decisions.md`, "The numbered absolute rules".

It runs two ways: on your own computer, installed from npm, or on a server behind a gateway.

## On your own computer

Needs Node.js 20 or later and Google Chrome. Add it to your MCP client:

**Claude Desktop** (`claude_desktop_config.json`) and **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "fronybrowser": { "command": "npx", "args": ["-y", "fronybrowser"] }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "fronybrowser": { "type": "stdio", "command": "npx", "args": ["-y", "fronybrowser"] }
  }
}
```

**Claude Code**: `claude mcp add fronybrowser -- npx -y fronybrowser`

Then ask the agent to do something on a website. Every session opens its own Chrome window on your screen, in a fresh
profile. When a site needs a sign-in, the agent opens the login page and asks you to sign in in that window; it never
asks for the password. The login is kept, encrypted, for the next session on that site. Stored logins and the audit
log live in `fronybrowser` under `%LOCALAPPDATA%`, `~/Library/Application Support` or `~/.local/share`
(`FRONYBROWSER_DATA_DIR` moves them). The key that encrypts them is generated on first run and kept beside them, so
they are as safe as your user account's files.

The local mode has no vault and no payment step: signing in and paying are yours, in the window.

## On a server

FronyBrowser also runs headful Google Chrome on a home server and hands it out two ways:

- **MCP, for agents.** An agent connects through the Frony gateway (`api.frony.app/mcp/frony/browser`) and drives a
  Chrome window with the same tools. Every account gets its own Chrome context and its own encrypted stored logins.
- **WebSocket, for apps.** An app that crawls fetches a ticket through the gateway with its account key and calls
  Playwright's `connect()` on the tailnet. Every connection gets a fresh Chrome of its own, closed when the
  connection ends, and the app has the whole browser.

Signing in and paying use a vault: the agent sends `{{vault:key}}` placeholders and the server types the login ID,
password or payment PIN, which never reaches the agent. Only the operator's own account has a vault, filled and
unlocked from a page on the tailnet; for every other account a placeholder answers `vault_not_open` and a page that
needs a login is handed to the user. A payment PIN is typed only with a pay grant from FronyShopping, the shopping
server that decides whether a purchase is right ([docs/pay-grant.md](docs/pay-grant.md)).

The server mode is the code its author runs every day. It is built for one operator on one Windows home server
behind the Frony gateway; running it elsewhere means reading `docs/deploy.md` and supplying your own gateway, tunnel
and secrets. Tags `v0.x` are the earlier standalone line (a local MCP server with a DPAPI vault); `v1.0.0` and later
are this one.

### Connecting an app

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
- Vault and logins: `vault_list` (server only: whether your account's vault is open, and its key names and sites),
  `stored_login_clear` (forget a site's stored login)

The folder `backend/api/src/handlers/` is the whitelist: a capability that has no handler there does not exist. Read
it before adding one.

## Development

```sh
npm ci
npm test             # unit + integration; bundled Chromium, headless, no Chrome or display needed
npm run typecheck
npm run build:npm    # the local mode's bundle, backend/api/dist/npm/fronybrowser.js
```

## Docs

`docs/` holds only what the code cannot answer: [decisions.md](docs/decisions.md) (why each rule holds),
[deploy.md](docs/deploy.md) (putting the server on a home server) and [pay-grant.md](docs/pay-grant.md) (the token
contract a grant issuer has to match). For anything about this codebase, read the code.

## License

MIT
