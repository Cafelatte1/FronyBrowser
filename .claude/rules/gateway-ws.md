---
paths:
  - "backend/api/src/http.ts"
  - "backend/api/src/ws-channel.ts"
  - "backend/api/src/vault-*.ts"
  - "backend/api/src/main.ts"
  - "backend/core/src/ws-ticket.ts"
  - "backend/test/integration/http.test.ts"
  - "backend/test/integration/ws-channel.test.ts"
  - "backend/test/unit/api/ws-frames.test.ts"
  - "backend/test/unit/core/ws-ticket.test.ts"
---
# The ways in: the gateway and the WS channel
- The only ways in are `/mcp` and `/ws/ticket` through the gateway and the WS channel with a ticket: the HTTP server listens on loopback, the WS channel only on a tailnet address, and the vault page and `/vault/*` never answer through the tunnel (rule 10, ABR-037)
- The gateway sends `X-Gateway-Secret`, equal to `AB_SECRET_KEY`, and `X-Customer-Id`, the account (ABR-019)
- `/ws/ticket` returns a single-use 60-second ticket with `url` (tailnet) and `publicUrl` (tunnel); the app sends it in `x-autoro-ticket` and speaks Playwright's own `connect()` protocol at patchright's major.minor (ABR-022, ABR-037)
- A WS connection is taken only with a valid ticket in `x-autoro-ticket`, never in the URL, and nothing launches before it; through Cloudflare only a `/ws` upgrade is taken, with a ping every 30 s between frames (ABR-022, ABR-037)
- The WS channel launches a fresh browser per connection on a throwaway profile, with no vault value and no stored login, and closes it when the connection ends (ABR-022)
- `AUTORO_WS_CAPS` caps a listed account's concurrent connections before Chrome starts, and the memory floor applies to every connection (ABR-037)
