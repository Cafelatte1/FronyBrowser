---
paths:
  - "scripts/**"
  - "backend/core/src/settings.ts"
  - "backend/api/src/main.ts"
  - "backend/test/unit/core/settings.test.ts"
  - "docs/deploy.md"
---
# The launcher and the home server
- The scheduled task "AutoroBrowser Server" runs the launcher (`scripts/autoro-browser-server.cmd.example` is its template) on loopback port 9440 behind a Cloudflare tunnel; the gateway publishes `/mcp` and `/ws/ticket`, and the same tunnel publishes the WS channel (tailnet, port 9441) as `AUTORO_WS_PUBLIC_URL`. Hosts, tunnel and moving machines are in `docs/deploy.md`, addresses and access in HomeServerInfo
- Secrets: `AB_SECRET_KEY` (the gateway's per-service secret), `AUTORO_STATE_KEY` (stored logins, tickets, the vault's salt; the server does not start without it), `AUTORO_GRANT_KEY` (pay grants; missing, a grant-flagged fill answers `grant_invalid`)
- WS channel: `AUTORO_WS_HOST` (a tailnet or loopback address; unset, the channel is off), `AUTORO_WS_PORT` (9441), `AUTORO_WS_PUBLIC_URL` (`wss://<host>/ws`, returned as `publicUrl`), `AUTORO_WS_CAPS` (`<account UUID>=<n>`, comma-separated)
- Vault: `AUTORO_VAULT_ACCOUNT` (the one account whose vault opens; unset, the vault is off), `AUTORO_VAULT_TTL` (`30d`); the rest: `AUTORO_DATA_DIR`, `AUTORO_PORT`, `AUTORO_SESSION_TTL`, `AUTORO_BROWSER_IDLE`
- Any other `AUTORO_` name is reported at start as unknown, and a malformed `AUTORO_WS_PUBLIC_URL` or `AUTORO_WS_CAPS` stops the start — an unknown name may be a mistyped secret, so only its name is reported, never its value (ABR-024, ABR-037)
