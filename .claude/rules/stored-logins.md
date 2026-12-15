---
paths:
  - "backend/app/src/storage.ts"
  - "backend/app/src/context.ts"
  - "backend/core/src/cipher.ts"
  - "backend/core/src/paths.ts"
  - "backend/api/src/handlers/**"
  - "backend/test/unit/app/storage.test.ts"
  - "backend/test/unit/core/cipher.test.ts"
  - "backend/test/unit/core/paths.test.ts"
  - "backend/test/integration/storage-wiring.test.ts"
---
# Stored logins
- Stored logins are never plaintext at rest: AES-256-GCM under a per-account key derived from `AUTORO_STATE_KEY` — session cookies are password-equivalent (rule 11, ABR-005)
- Cookies are stored only on `session_end(loggedIn=true)` — never on expiry, takeover or error — and never over a stored login holding twice as many (FWL-025, FWL-026)
- Login-provider cookies (Google, Naver, Kakao, Apple) go to `idp-<domain>.enc` and into every session of the account; any other third-party cookie is dropped (FWL-070)
- A logged-out session is not an error, and `storedLogin` only says a stored context was injected — no selector-based login checks (FWL-045, FWL-046)
- Stored logins are cleared only through the agent's `stored_login_clear`; there is no admin screen, and a file that does not decrypt counts as none (ABR-005, ABR-019)
- The data root is `%LOCALAPPDATA%\Frony\AutoroBrowser` (or `AUTORO_DATA_DIR`), never FronyBrowser v0's (ABR-006)
