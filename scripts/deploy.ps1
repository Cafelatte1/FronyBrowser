<#
.SYNOPSIS
  Deploy a release tag to the home server, or just restart the server.

.DESCRIPTION
  Runs ON the server, from its checkout. Stops the "AutoroBrowser Server" scheduled task and the processes it
  started, optionally checks out -Tag and runs npm ci, then starts the task again and waits for /health.

  Open sessions die with the restart: agents get session_not_found and begin again, and apps on the WS channel are
  disconnected. Stored logins are on disk and survive. An open vault is handed to the new process through a
  short-lived file; a server that dies any other way comes back with the vault locked.

.EXAMPLE
  powershell -NoProfile -File scripts\deploy.ps1 -Tag v0.4.0   # release: checkout + npm ci + restart
  powershell -NoProfile -File scripts\deploy.ps1               # restart only

  From a dev PC over Tailscale:
  ssh <server> "powershell -NoProfile -File C:\Users\<account>\projects\autoro-browser\scripts\deploy.ps1 -Tag v0.4.0"
#>
param(
    [string]$Tag,
    [string]$TaskName = "AutoroBrowser Server",
    [int]$Port = 9440
)
$ErrorActionPreference = "Continue"
Set-Location (Split-Path -Parent $PSScriptRoot)

# 0. vault handoff (ABR-024) - a server with its vault open leaves an encrypted file that the next process reads and
#    deletes at start, so the vault stays open across the restart. 409 is a locked vault, 404 a server without one.
try {
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/vault/handoff" -TimeoutSec 10 | Out-Null
    "vault handoff: ok"
} catch {
    $status = $_.Exception.Response.StatusCode.value__
    if ($status -eq 409) { "vault handoff: not needed - the vault is locked" }
    elseif ($status -eq 404) { "vault handoff: not needed - the vault is off on this server" }
    else { "vault handoff: none ($(if ($status) { $status } else { 'no server answering' })) - the vault will be locked" }
}

# 1. stop — the task, then any server process it left, then any Chrome a killed server left behind.
#    Only browsers launched by an automation driver carry --remote-debugging-pipe, so a person's Chrome is never touched.
schtasks /End /TN $TaskName 2>$null | Out-Null
$server = { Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*backend*api*src*main.ts*" } }
for ($i = 0; $i -lt 20 -and (& $server); $i++) { Start-Sleep 1 }
& $server | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like "*--remote-debugging-pipe*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep 1

# 2. checkout + install (release only)
$failed = $false
if ($Tag) {
    git fetch --tags --force --quiet
    git checkout --quiet $Tag
    if ($LASTEXITCODE -ne 0) {
        "checkout $Tag failed - restarting what is checked out"
        $failed = $true
    } else {
        npm ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { "npm ci failed (exit $LASTEXITCODE)"; $failed = $true }
    }
}
"at: $(git describe --tags)"

# 3. start — always, so a failed step never leaves the server down
schtasks /Run /TN $TaskName | Out-Null
$health = $null
for ($i = 0; $i -lt 30 -and -not $health; $i++) {
    Start-Sleep 1
    try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2 } catch { }
}
if ($health) { "health: ok, version $($health.version)" } else { "health: no answer on port $Port - read the server log"; $failed = $true }
try {
    $vault = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/vault/status" -TimeoutSec 5
    "vault: $(if ($vault.open) { "open, $($vault.keys.Count) keys" } else { "locked - unlock it on the vault page (/vault on the WS port)" })"
} catch { }
if ($failed) { exit 1 }
