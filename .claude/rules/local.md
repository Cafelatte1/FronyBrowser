---
paths:
  - "backend/api/src/local/**"
  - "backend/api/src/mcp/**"
  - "backend/api/guide*.md"
  - "scripts/build-npm.mjs"
  - "scripts/smoke-npm.mjs"
  - "package.json"
  - "server.json"
  - ".github/workflows/publish.yml"
---
# The npm package: the local stdio mode
- `npx fronybrowser` runs `backend/api/src/local/main.ts` over stdio on the user's own computer: the same handlers, `scrub` and browser pool as the server, with no gateway, account, vault, pay grant, Test Mode, WS channel or memory floor; it never changes how the server runs (ABR-049)
- Only the instructions, `guide-local.md`, the `session_begin`, `fill_field` and `click_element` descriptions and the `next` of errors that speak of the server or the vault (`localResult`) differ by mode, and `vault_list` is not registered locally; every server string stays byte-identical, which `mcp.test.ts` checks (ABR-049)
- `guide-local.md` pulls sections that read the same in both modes from `guide.md` with `<!-- shared: <heading> -->`; renaming such a `guide.md` section breaks the local guide (ABR-049)
- Local stored logins are encrypted under a random key written on first run to `state.key` in the data root — as safe as the user account's files, the owner's choice; never a persistent Chrome profile, which rule 14 forbids (ABR-049, 2026-12-18)
- The local data root is `FRONYBROWSER_DATA_DIR`, else `fronybrowser` under LOCALAPPDATA, `~/Library/Application Support` or the XDG data home, never the server's or v0's; local Chrome keeps the machine's locale and time zone (ABR-049, ABR-006)
- stdout carries only MCP: the local mode logs to stderr, and shuts the browser pool down when stdin closes (ABR-049)
- `src/local/main.ts` and its bundle `dist/npm/fronybrowser.js` both sit two levels under `backend/api/`, so the `import.meta.url` paths to the guides and `package.json` hold in both; move one, move the other (ABR-049)
- A `v*` tag publishes npm (trusted publishing) and the MCP Registry from `publish.yml` as well as being the server's release; `package.json`, `package-lock.json` and both versions in `server.json` move together (ABR-049)
