---
paths:
  - "backend/api/src/**"
  - "backend/app/src/**"
  - "backend/core/src/scrubber.ts"
  - "backend/core/src/variants.ts"
  - "backend/core/src/resolve.ts"
  - "backend/core/src/audit.ts"
  - "backend/core/src/image.ts"
  - "backend/core/src/types.ts"
  - "backend/test/unit/core/scrubber.test.ts"
  - "backend/test/unit/core/variants.test.ts"
  - "backend/test/integration/snapshot.test.ts"
---
# What may leave the process
Numbered rules; code cites them as `규칙 N`.
- A vault value goes from `resolve.ts` through `app` and CDP to the page, never into a response or a log — no secret reaches a model (rule 3)
- Every response, to program callers too, leaves through `backend/api/src/egress.ts:scrub`, which turns each value into `[REDACTED:key]` in every variant (`scrubber.ts`, `variants.ts`); `page_image`'s PNG bytes are the one exception, so it masks every input field in every frame, the payment iframe included, before the shot (rule 3, FWL-062)
- Never serialize `input` / `textarea` / contenteditable values on any page, vault-filled or not, and never photograph them — the caller has no reason to read back what it typed (rule 1)
- The feature whitelist is `backend/api/src/handlers/`: no `evaluate`, HTML dump, console or network handler — one such path defeats the plain-text scrubber (rule 2)
- A fill's frame origin is read from the browser for the frame the target element is in, never taken as an argument — card fields sit in a cross-origin PG iframe, and the audit must say where a value went (rule 4)
- The audit log holds metadata only — never values, raw exception messages or grant tokens, since a Playwright error can carry the typed value; a dialog is logged by type and answer, never text (rule 5, ABR-036)
- No Playwright trace, video or HAR, ever — the worst case writes the whole browsing context to disk (rule 6)
- `types.ts` brands `ScrubbedResponse` (only `scrub` makes one, so a handler returning a plain object fails to compile) and `SafeSnapshot` (only `app/snapshot.ts` makes one, the return type of the `ActionTarget` port in `ports.ts`) — never cast around them (rules 1, 3)
