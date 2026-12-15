# Pay grant contract (FWL-022)

**When to read**: when changing the grant token format, or integrating a caller that issues grants
**Code**: `backend/core/src/grant.ts`, `backend/api/src/handlers/impl.ts` (`fill`)
**Status**: the issuer is FronyShopping, for the operator's own company alone (user decision 2026-10-16, ABR-024). Only
that account has a vault here, so no other account ever reaches this check.

The issuer lives in another repo and has to match this byte for byte, which is why this document exists. Everything
else about grants is in the code.

---

A key to an irreversible action — a payment password — is never filled without proof that the payment is a legitimate transaction. That proof is the pay grant.

FronyBrowser does not decide whether the action is right — it holds no business logic. That judgment belongs to the issuer, the service that owns the decision (for a purchase: the shopping service, after its own checks pass), and the pay grant hands that verdict to FronyBrowser as **one signed token**. The two servers never call each other — they share one symmetric key (`AUTORO_GRANT_KEY` on this side), and the token travels through the agent's hands. Even if the agent is prompt-injected, it cannot forge the signature, so passing the token through it is not itself a risk.

| Role | Who |
|---|---|
| Issue | the grant issuer — the calling service that owns the decision; for a purchase, the shopping service once its own checks for that session pass |
| Carry | the agent (passed as-is in `fill_field`'s `grant` argument) |
| Verify | FronyBrowser `fill_field`, only for keys carrying the `grant` flag — every `<platform>.pay.pin` and the card password unless the operator unticks it (`backend/core/src/grant.ts`) |

## Token format

```
pg1.<payloadSeg>.<sigSeg>
```

- `payloadSeg` = base64url (no padding) of the UTF-8 JSON payload
- `sigSeg` = base64url (no padding) of `HMAC-SHA256(key = secret string UTF-8, message = payloadSeg as an ASCII string)` — the signature covers the **`payloadSeg` string itself**, not the decoded JSON.
- Both segments must be canonical: exactly what a standard base64url encoder without padding writes — no `=`, no whitespace, no `+` or `/`, and the unused bits of the last character zero (ABR-045). Node's `Buffer.toString('base64url')` writes exactly that.

Payload:

```json
{
  "v": 1,
  "txn_id": "<issuer's correlation id>",
  "session_id": "<FronyBrowser sessionId>",
  "iat": 1800000000,
  "exp": 1800000300
}
```

| Field | Type | Meaning |
|---|---|---|
| `v` | fixed `1` | any other value → `malformed` |
| `txn_id` | string | the issuer's correlation id, for joining audits — its meaning is the issuer's |
| `session_id` | string | the **FronyBrowser-issued** sessionId; used from another session is rejected |
| `iat` | integer (unix seconds) | issue time |
| `exp` | integer (unix seconds) | `iat + 300` — TTL fixed at 300 seconds |

`iat`/`exp` must be integers (`Number.isInteger`); otherwise `malformed`. **Fields FronyBrowser does not know are ignored** (FWL-072): an issuer may carry its own values — a spending cap, an order reference — inside the signed payload for its own audit. FronyBrowser never reads them and has not judged amounts since FWL-055. (`max_total` used to be required; it is now just such a field.)

## Verification order (fail-closed)

`verifyPayGrant(token, key, { sessionId, nowMs, used })` checks in this order and stops at the first failure:

1. Splitting on `.` must yield exactly 3 parts with prefix `pg1`, and each segment must re-encode to itself (decode, then encode base64url without padding), or → `malformed`
2. Recompute the HMAC over `payloadSeg` and compare with `timingSafeEqual`; a length mismatch also counts as → `bad_signature`
3. Payload JSON parsing/field validation failure → `malformed`
4. `exp * 1000 <= nowMs` → `expired` (the boundary value counts as expired)
5. `session_id !== sessionId` → `session_mismatch`
6. grant already used → `reused`
7. Pass → verification only. `used` is added by the caller (the `fill` handler) **only after the fill actually succeeds** (single-use, FWL-033) — a failed attempt (e.g. `element_not_actionable`) does not burn the grant, so the same grant can be retried.

`used` holds the decoded signature bytes (hex), not the token string (ABR-045). Node's base64url decoder accepts several spellings of the same bytes, so a used token re-spelled with padding, whitespace or other unused bits would otherwise pass again until it expired; step 1 refuses those spellings, and the signature bytes cannot be re-spelled.

Three layers of defense: **signature** (forgery), **`exp` 300s** (replay window), **session binding + single-use** (replay). The `used` set lives only in the FronyBrowser process and is empty after a restart, but by then most tokens have already expired.

## Failure codes seen by the caller

| Code | When | retriable |
|---|---|---|
| `grant_required` | key requires a grant but no `grant` argument was given | false |
| `grant_invalid` | the grant was rejected for any of reasons 1–6 above | false |

**Which step failed is never told to the caller.** The reason (`malformed`/`bad_signature`/`expired`/`session_mismatch`/`reused`/`no_grant_key`) is recorded only in the audit log's `grant_denied` event's `reason` field — this avoids giving a caller a way to refine and retry a forged token.

The audit log never records the token itself (rule 5). A successful fill that consumed a grant carries `grant: true` and the grant's `txn_id` as `txn`, which joins it to the issuer's transaction whether or not the caller passed a `traceId` (ABR-034).

## Sprite keypads

One simple-pay PIN keypad (inside the provider's iframe) has no digit anywhere in the DOM: each key is `<a class="pad-key" data-key="N">` showing one 25×26 cell of a per-session sprite PNG, and the shuffle is baked into that PNG. The caller passes `keypad: { keySelector, cellSelector, resolver: "sprite-template" }` on `fill` (FWL-038, selectors moved caller-side in FWL-055): the browser adapter reads the computed `background-image` data URL and `background-position` of every `cellSelector` element under `keySelector`, and `backend/core/src/keypad-sprite.ts` crops each cell to its alpha bounding box and compares it byte-for-byte with the glyph templates in `keypad-glyphs.ts` (generated from a captured sprite; a second capture from another session matches exactly, see `backend/test/unit/core/keypad-sprite.test.ts`). The fill then clicks the keys in PIN order.

With `keypad: true` (ABR-032) the caller passes no selectors: the adapter collects every visible element with a data-PNG background in the ref's frame, the key for each being its nearest button or link, and `findSpriteDigits` counts only the cells that match a digit template exactly — blank cells and other images in the same sprite are ignored, and all ten digits must be found once each. A keypad whose keys are labelled with their digit (`aria-label`, text or an image `alt`) is tried first, under the same exactly-once rule.

Fail-closed: not exactly ten cells, more than one sprite image, a cell matching zero or several templates, the same digit twice, or a key count that changes between resolving and clicking → `keypad_unresolved` (not retriable) and nothing is clicked. No sprite, cell, or resolved digit leaves the process; the audit `fill` record carries only `mode: keypad`, `resolver` and `len`. A changed glyph set on the site means a new capture and regenerated templates, never approximate matching.

## Test Mode and the issuer

Test Mode (FWL-035, renamed in FWL-056) rehearses a checkout without paying. It is a setting of this server, a
switch on its vault page — not a policy flag and not something the token carries.

What the issuer has to know: while it is on, a `fill` on a grant-flagged key still runs every check above and
**consumes the grant**, but nothing is typed. A keypad is read to the end and nothing pressed (ABR-032); a keypad the server cannot read answers
`keypad_unresolved` and leaves the grant unconsumed, as any failed fill does. The agent is told: the fill answers `dryRun: true` and `vault_list`
shows `testMode: true` (ABR-030). The PIN field therefore reaches the payment step empty and the run should end with
the issuer's own abort path, not a payment. Grants carry no test flag and the switch is global, never per key.

## Operations

The `grant` flag is stored per key and set on the vault page: every `<platform>.pay.pin` and the card password carry
it unless the operator unticks one; login IDs and passwords do not. A key with the flag on is never filled without a
grant.

- If `AUTORO_GRANT_KEY` is unset, every grant-flagged fill fails closed with `grant_invalid`, and the server warns at
  start-up. It never silently skips verification.
- **This server and the issuing service must hold the same key.** Here it is `AUTORO_GRANT_KEY` in the server's
  launcher ([deploy.md](deploy.md)); the issuer keeps its copy in its own configuration. Changing it means updating
  both and restarting this server; updating only one turns every issued token into a `bad_signature`, which surfaces
  only at the payment step.
- The key is a shared secret and is never committed — it lives only in those two configurations.
