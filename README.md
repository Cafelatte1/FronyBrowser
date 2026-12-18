# FronyBrowser

A browser for AI agents that keeps your secrets away from the model.

An agent drives Google Chrome with a fixed set of MCP tools: it reads a page as an element tree or a picture and acts
on it by ref. It never gets script execution, an HTML dump or the value of an input field, and every response leaves
through one scrubbing exit — so a password the user types, or a value the agent filled, never comes back into the
chat. Why each of those holds is in `docs/decisions.md`, "The numbered absolute rules".

It runs on your own computer, installed from npm.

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

There is no vault and no payment step: signing in and paying are yours, in the window.

## Self-hosting

From a checkout of this repository, the same tools also run as an always-on server for several people: MCP over
streamable HTTP at `/mcp` (POST only, stateless), with a Chrome context, stored logins and an optional vault for each
account. It is built and run on a Windows host with Google Chrome installed, started by a launcher that sets its
environment; `docs/deploy.md` walks through the whole setup.

```powershell
npm ci
npm run -w backend/api start   # with the variables below set by your launcher
```

**What it needs in front of it.** The server listens only on `127.0.0.1:9440` (`AUTORO_PORT`) and does not
authenticate callers itself. Put an auth layer or gateway you run in front of it that checks each caller and forwards
the request with two headers:

- `X-Customer-Id`: the caller's account id, a UUID your layer has verified. Sessions, stored logins and the vault are
  kept apart by this id, so the server trusts it only alongside the next header.
- `X-Gateway-Secret`: a secret shared between your layer and this server, equal to `AB_SECRET_KEY`.

The Claude and ChatGPT apps connect from the vendor's servers, so for them that layer also needs a public HTTPS
address, such as a tunnel to the loopback port. Keep the port itself off the network.

**Environment.**

- `AB_SECRET_KEY` (required): the shared secret above.
- `AUTORO_STATE_KEY` (required): the key stored logins are encrypted under. Changing it loses every stored login.
- `AUTORO_DATA_DIR`: stored logins and the audit log; default `%LOCALAPPDATA%\Frony\AutoroBrowser`.
- `AUTORO_VAULT_ACCOUNT`: the one account whose vault opens, from an encrypted file unlocked on a page of the WS
  channel's port; without it every `{{vault:key}}` answers `vault_not_open`.
- `AUTORO_GRANT_KEY`: the key that signs pay grants, for a service of yours that approves payments
  ([docs/pay-grant.md](docs/pay-grant.md)).
- `AUTORO_WS_HOST`, `AUTORO_WS_PORT` (default 9441): a Playwright WebSocket channel for your own apps, opened only on
  a [Tailscale](https://tailscale.com/) tailnet address (100.64.0.0/10) or loopback; the server refuses any other. An app fetches a single-use
  ticket from `/ws/ticket` through your layer and calls Playwright 1.63's `connect()` with it in `x-autoro-ticket`.

## Tools (MCP)

- Start here: `help` (the whole guide: tool order, sessions, signing in, every error)
- Session: `session_begin`, `session_list`, `session_status`, `page_switch`, `session_end`
- Page: `page_tree`, `page_image`, `open_url`, `fill_field`, `click_element`, `select_option`, `scroll_to_element`,
  `wait_for_element`
- Logins: `stored_login_clear` (forget a site's stored login)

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
