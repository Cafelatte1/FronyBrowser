# Deploying FronyBrowser on the home server

**When to read**: setting up, updating, repairing or moving FronyBrowser on the Windows home server it runs on
**Who does what**: this repo's session sets up the machine and the tunnel; the FronyClaude session owns the gateway row and HomeServerInfo
**Code**: `scripts/` (launcher template, task registration, deploy), `backend/api/src/main.ts` (settings), `backend/api/src/http.ts` (the gateway check), `backend/api/src/ws-channel.ts` (the WS channel), `backend/api/src/vault-admin.ts`, `vault-console.ts` and `backend/api/vault-console/` (the operator's vault and its page)

FronyBrowser is one server process on the home server with two ways in. Agents reach the MCP server only through the
Frony gateway: `api.frony.app/mcp/frony/browser` (`/mcp/autoro/browser` is an alias until every connector has moved) → the server's Cloudflare tunnel → `http://127.0.0.1:9440/mcp`.
Apps fetch a WS ticket the same way (`api.frony.app/autoro-browser/ws/ticket` → `http://127.0.0.1:9440/ws/ticket`) and
connect with Playwright to `ws://<the server's tailnet IP>:9441/ws` on the tailnet, or from a cloud app to
`wss://<tunnel host>/ws`, which the same tunnel forwards to that address (ABR-037). The HTTP server binds
loopback only and opens its gateway paths only when the gateway's secret and an account id come with the request; the
WS channel binds the tailnet address only and takes nothing without a ticket. Every MCP session and every WS connection is a headful Google
Chrome window in the scheduled task's non-interactive session — nobody sees it, and nothing needs a display. One
account, the operator's company, also has a vault here, which the operator fills and unlocks from a page on the
tailnet (§8).

## 1. What the machine needs

| Need | Check | Why |
|---|---|---|
| Windows 11, Node.js 22 or later | `node --version` | the server runs from TypeScript source through `tsx` |
| Google Chrome (not Chromium) | `"C:\Program Files\Google\Chrome\Application\chrome.exe" --version` | every session is headful Chrome; without it `session_begin` fails with `browser_unavailable` |
| git | `git --version` | the checkout pulls this public repo over HTTPS, so the non-interactive server needs no key |
| cloudflared as a Windows service | `Get-Service cloudflared` | the only way in from outside the tailnet |
| Tailscale, and a firewall rule for the WS port | `tailscale ip -4`; `Get-NetFirewallRule -DisplayName "AutoroBrowser WS (tailnet)"` | the WS channel listens on the tailnet address alone |

Measured on a 16 GB home server on 2026-10-09: a session on an ordinary shopping page costs about
0.4 GB, and ten took the machine's available memory from 6.4 GB to 2.4 GB. The server refuses new sessions while less
than 1.5 GB is available, so the other services on the same machine keep their room.

## 2. Checkout

```powershell
git clone https://github.com/Cafelatte1/FronyBrowser.git $env:USERPROFILE\projects\autoro-browser
```

The folder keeps the name `autoro-browser`, which the launcher and the task point at. A checkout made before the repo
went public moves with `git remote set-url origin https://github.com/Cafelatte1/FronyBrowser.git`; its own v0.x
release tags clash with the public repo's, which is why `deploy.ps1` fetches tags with `--force`.

## 3. Launcher and secrets

Copy `scripts/autoro-browser-server.cmd.example` to `C:\Users\<account>\autoro-browser-server.cmd`, outside the
checkout, and fill it. No secret is ever typed into a conversation or printed: generate the three random ones in
place, for example with

```powershell
$f = "$env:USERPROFILE\autoro-browser-server.cmd"
$r = { $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') }) }
(Get-Content $f) -replace '^set AB_SECRET_KEY=.*', "set AB_SECRET_KEY=$(& $r)" -replace '^set AUTORO_STATE_KEY=.*', "set AUTORO_STATE_KEY=$(& $r)" -replace '^set AUTORO_GRANT_KEY=.*', "set AUTORO_GRANT_KEY=$(& $r)" | Set-Content $f
```

| Variable | Value | Without it |
|---|---|---|
| `AB_SECRET_KEY` | random; the gateway holds the same value under the same name, piped there from this file | the server does not start |
| `AUTORO_STATE_KEY` | random; never typed again | the server does not start. Changing it makes every stored login unreadable, and each site logs in once more |
| `AUTORO_GRANT_KEY` | random; FronyShopping holds the same value under the same name in its Vercel env, piped there from this file | the server warns at start, and every `.pay.pin` fill fails with `grant_invalid` |
| `AUTORO_VAULT_ACCOUNT` | the operator company's account id, the `X-Customer-Id` the gateway sends for its keys (FronyPlatform knows it) | the vault is off: `/vault/*` answers 404 and every vault key fill is `vault_not_open` |
| `AUTORO_PORT` | `9440` | — |
| `AUTORO_DATA_DIR` | `C:\Users\<account>\AppData\Local\Frony\AutoroBrowser` | — (that is the default) |
| `AUTORO_SESSION_TTL` / `AUTORO_BROWSER_IDLE` | `15m` / `5m` by default | — |
| `AUTORO_VAULT_TTL` | `30d` by default — how long the vault stays open after it is opened | — |
| `AUTORO_WS_HOST` | the machine's tailnet IP (`tailscale ip -4`); the server refuses any address outside 100.64.0.0/10 or loopback | the WS channel is off and `/ws/ticket` answers 404 |
| `AUTORO_WS_PORT` | `9441` | — (that is the default) |
| `AUTORO_WS_PUBLIC_URL` | `wss://<tunnel host>/ws` (the host is in HomeServerInfo) | tickets carry no `publicUrl`; the tunnel path still works |
| `AUTORO_WS_CAPS` | `<account UUID>=<n>`, comma-separated, such as `=4` for an agent VM's account | no account has a cap; every one keeps the memory floor alone |

The data folder holds `vault.enc` (the operator's vault, §8), `test-mode.json` (Test Mode, §8), `sessions\<account>\` (stored logins, AES-256-GCM
under a per-account key), `keypads\`, the audit log and `logs\server.log`.

## 4. Scheduled task

From an elevated shell on the server (ssh as an admin is one):

```powershell
powershell -NoProfile -File $env:USERPROFILE\projects\autoro-browser\scripts\register-task.ps1
```

"AutoroBrowser Server" runs the launcher as the account, S4U, at startup and every 10 minutes (a no-op while it runs).

## 5. Tunnel

Add the host to the server's cloudflared config, the one the service reads
(`C:\Windows\System32\config\systemprofile\.cloudflared\config.yml`), above the final 404:

```yaml
  - hostname: <tunnel host>
    path: ^/(mcp|ws/ticket)$
    service: http://127.0.0.1:9440
  - hostname: <tunnel host>
    path: ^/ws$
    service: http://<tailnet IP>:9441
```

then `cloudflared tunnel route dns --overwrite-dns <tunnel> <tunnel host>` and `Restart-Service cloudflared` (both
names are in HomeServerInfo). Check both sides: `https://<tunnel host>/mcp` and `/ws/ticket` answer 401 without the secret, `/ws` without a
ticket answers 401, and `/vault`, `/health` or `/` answers 404.

The `/ws` rule is for cloud apps (ABR-037). cloudflared runs on this machine, so it reaches the tailnet address
without a rule of its own, and the WS port refuses anything that came through Cloudflare other than a `/ws` upgrade.
Tailnet apps skip the tunnel. Open the port on the tailnet alone, from an elevated shell:

```powershell
New-NetFirewallRule -DisplayName "AutoroBrowser WS (tailnet)" -Direction Inbound -Protocol TCP -LocalPort 9441 -LocalAddress (tailscale ip -4) -RemoteAddress 100.64.0.0/10 -Action Allow
```

From another tailnet machine, `ws://<tailnet IP>:9441/ws` without a ticket answers 401; a plain HTTP GET answers 426.
If Tailscale has no address yet when the server starts, `logs\server.log` says so and the server tries again every 30
seconds.

## 6. Gateway

The FronyClaude session adds the `autoro-browser` service row (upstream `https://<tunnel host>`,
`secret_env` `AB_SECRET_KEY`) and sets `AB_SECRET_KEY` on the gateway's Vercel project from the launcher, over ssh,
without printing it. Both sides must hold the same value; a mismatch shows as 401 on every call. `/ws/ticket` needs no
row of its own: the gateway's GET proxy forwards `/autoro-browser/<path>` for any key holding the service.

## 7. Deploy and update

Releases are tags. On the server:

```powershell
powershell -NoProfile -File $env:USERPROFILE\projects\autoro-browser\scripts\deploy.ps1 -Tag vX.Y.Z
```

It asks the running server to hand an open vault over, stops the task and anything it left running, checks out the
tag, runs `npm ci`, starts the task, waits for `/health` and reports whether the vault is open. Open sessions end with
the restart; stored logins survive it, and so does an open vault, through `vault-handoff.enc`, which the new process
reads and deletes; the vault still locks when it would have. Any other restart — a crash, a reboot — leaves the vault
locked.

The release commit bumps the version in `package.json`, `package-lock.json` and both places in `server.json`: the same
tag publishes the npm package (the local mode) and its MCP Registry listing through `.github/workflows/publish.yml`,
which stops when the four disagree. It installs the packed tarball and starts it over stdio before publishing, and
skips npm for a version npm already has, so the Registry listing and the GitHub release still follow. The `npm`
environment it runs in should require the owner's approval, and npm's trusted publisher for `fronybrowser` names this
repo, `publish.yml` and that environment. npm takes a trusted publisher only for a package that exists: the first
version is published by hand (`npm publish` on the owner's machine), and its tag then runs the rest.

## 8. The operator's vault

Open `http://<tailnet IP>:9441/vault` from any tailnet device — the WS channel's port and firewall rule, so nothing
more to open. It is FronyBrowser v0's vault console: the rail shows whether the vault is open and its key groups — Personal, Card
and Passport, typed on any site; OAuth, the Google, Apple, Kakao and Naver sign-ins, each typed only on its provider's
sign-in page; then one per platform — coupang, kurly and kyobobook from the start, under
FronyShopping's platform ids and origins — whose rows are login ID, login password and payment PIN and which has one
site. A platform the user signs in to through Google, Apple, Kakao or Naver has that provider picked at "Sign in with"
instead (`sign-in.json` in the data folder, no secret in it): its ID and password rows go away and agents are told to
press that button. Any group takes more keys ("Add a key to this group"), every row has a pay grant check, and "Save
this group" writes the values you typed. Creating the vault asks for the passphrase twice; after that the tab
remembers a passphrase that worked until it reloads, so saving, deleting and changing a grant do not ask again. The
Test Mode pill in the rail rehearses payments without typing a grant-flagged key, and clicking a key name holds that
key back from test runs; the switch lives in `test-mode.json` in the data folder and survives restarts. The vault
locks itself 30 days after it was last opened (`AUTORO_VAULT_TTL`); the rail counts down, and Extend, or any save,
starts the 30 days again. Reset vault
deletes the vault without the passphrase — the way out of a forgotten one. The
page answers only under the IP address: a tailnet name such as MagicDNS's is refused, so a page on another site cannot
reach it by rebinding a name.

The same from the server itself, in the checkout, in an interactive ssh session (`ssh -t`):

```powershell
npm run vault -- set coupang.login.id --site https://www.coupang.com   # the first set creates the vault and its passphrase
npm run vault -- set coupang.login.password --site https://www.coupang.com
npm run vault -- set coupang.pay.pin --site https://www.coupang.com
npm run vault -- status    # account, file, open or locked, key names and sites
npm run vault -- unlock    # after it locked itself, or after any restart that was not a deploy
npm run vault -- rm <key>
```

Either way the passphrase and the values go to the server process, which writes the file under a key from the
passphrase and `AUTORO_STATE_KEY`. A wrong passphrase holds every passphrase request for three seconds. Keys are `<platform>.login.id`,
`.login.password` and `.pay.pin`, which need `--site`, the origin the value may be typed on (any subdomain counts),
and any other `group.subject.field`, typed on any site without it. The passphrase is stored nowhere: forgetting it,
or changing `AUTORO_STATE_KEY`, means Reset vault on the page (or deleting `vault.enc`) and setting every key again.

## 9. Moving to another machine

Done once, to the current server, on 2026-10-17 (ABR-033). Set up §1–§2 and the WS firewall rule on the new machine
first, and copy the launcher across unchanged but for `AUTORO_WS_HOST` (`scp -3` from a client, so no secret is
printed or left on the client): `AUTORO_STATE_KEY` must stay, because the stored logins and the vault file are keyed to
it, and so must `AB_SECRET_KEY` and `AUTORO_GRANT_KEY`, which the gateway and FronyShopping hold. Register the task
(§4) only at the cut-over: its 10-minute trigger would otherwise start an empty server before the data arrives.

The cut-over keeps the vault open, because the deploy handoff is keyed to `AUTORO_STATE_KEY`, not to the machine. On
the old machine disable the task, `POST http://127.0.0.1:9440/vault/handoff`, then stop it as `deploy.ps1` does; pipe
the data folder across (`ssh <old> "tar -cf - -C <...>\Frony AutoroBrowser" | ssh <new> "tar -xf - -C <...>\Frony"`)
and register and run the task on the new machine — all within the handoff's ten minutes, or the vault waits for an
unlock. Then move the tunnel (§5: the rule on the new machine, `route dns --overwrite-dns`, the rule off the old one),
check §5's answers and the vault page at the new address, and remove the old machine's task, firewall rule, launcher,
checkout and data folder, whose `vault-handoff.enc` was never consumed there. The gateway
row does not change while the host name stays; the vault page and the WS `url` in a ticket take the new tailnet IP.

## Failures

| Symptom | Cause | Fix |
|---|---|---|
| 401 on every call through the gateway | `AB_SECRET_KEY` differs between the gateway and the launcher | pipe the launcher's value to the gateway again, redeploy the gateway |
| error 1033 / 530 from the tunnel host | cloudflared is down | `Restart-Service cloudflared` |
| 502 from the tunnel | the server is not running | `deploy.ps1` without a tag restarts it; read `logs\server.log` |
| `browser_unavailable` | Chrome is missing or failed to start; the audit log's `action_failed` record says which (`not_installed` / `launch_failed`) | install or repair Chrome |
| `session_limit`, or 503 on a WS connect | less than 1.5 GB of memory available | wait for sessions to end; look for another process eating memory |
| 401 on a WS connect | no ticket, or one that is used, older than 60 seconds or from another `AUTORO_STATE_KEY`; the audit log's `ws_refused` record says which | fetch a fresh ticket for every connect |
| WS connect times out | the firewall rule is missing, the app is not on the tailnet, or `AUTORO_WS_HOST` is not this machine's tailnet IP | check the rule and `logs\server.log` |
| 503 `session_limit` on a WS connect with memory to spare | the account is at its `AUTORO_WS_CAPS` cap; the audit log's `ws_refused` record says `account_cap` | close a connection first |
| `storedLogin: false` on every session | `AUTORO_STATE_KEY` was changed | each site logs in once more |
| `vault_not_open` on the operator's account | the vault locked itself, or the server restarted other than by `deploy.ps1` | unlock it on the vault page |
| the vault page answers 403 | it was opened under a name rather than the tailnet IP, or the page was not loaded from this server | open `http://<tailnet IP>:9441/vault` |
| `grant_invalid` on a `.pay.pin` fill | `AUTORO_GRANT_KEY` differs from FronyShopping's, or the grant is stale or for another session; the audit log's `grant_denied` record says which | set the same value on both sides and restart, or let the agent take a fresh grant |
| `npm run vault` says the server does not answer | the task is not running | `deploy.ps1` without a tag restarts it |
