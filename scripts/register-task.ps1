<#
.SYNOPSIS
  Register (or re-register) the "AutoroBrowser Server" scheduled task on the home server.

.DESCRIPTION
  Runs ON the server as the account that owns the checkout, from an elevated shell (ssh as an admin is).
  Boot trigger, S4U logon type, no time limit, single instance, runs C:\Users\<account>\autoro-browser-server.cmd.

  ★ S4U runs with nobody logged on and stores no password. Headful Chrome works there: measured on the previous home server on
    2026-10-09, Chrome 154 started from an S4U task, rendered Coupang's login page and took screenshots. Its virtual
    screen is 1024x768 and Chrome fits its window to the screen, so pages render at about 1024x690 - still the
    desktop layout on Coupang's home and search results.
  ★ A second trigger re-checks every 10 minutes. MultipleInstances = IgnoreNew makes it a no-op while the server is
    running, and it restarts a server that crashed or one the scheduler still believes is running. The sibling Frony
    services use the same settings (HomeServerInfo, "운영").

.EXAMPLE
  powershell -NoProfile -File scripts\register-task.ps1
#>
param(
    [string]$TaskName = "AutoroBrowser Server",
    [string]$Launcher = "$env:USERPROFILE\autoro-browser-server.cmd"
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Launcher)) { throw "launcher not found: $Launcher" }

$action = New-ScheduledTaskAction -Execute $Launcher
$boot = New-ScheduledTaskTrigger -AtStartup
$recheck = New-ScheduledTaskTrigger -Once -At "00:00" -RepetitionInterval (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Limited

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($boot, $recheck) -Settings $settings -Principal $principal | Out-Null
"registered: $TaskName -> $Launcher (S4U as $env:USERNAME, at startup + every 10 min)"
