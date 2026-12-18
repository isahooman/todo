# Installs Pond Todo as a background task that starts when Windows boots (Task Scheduler, no extra software needed).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1
$ErrorActionPreference = 'Stop'

$Name = 'pond-todo'
$Root = Split-Path -Parent $PSScriptRoot

function Info($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "error: $msg" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

# Windows asks for administrator approval here, like sudo does on Linux ---------------
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
    Info 'Administrator access is needed to install the service'
    try {
        Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    } catch {
        Fail 'administrator access was declined'
    }
    exit 0
}

if (-not (Test-Path "$Root\.env")) { Fail "$Root\.env is missing; copy .env.example to .env and fill it in first" }
$bun = (Get-Command bun -ErrorAction SilentlyContinue).Source
if (-not $bun) { Fail 'bun was not found in PATH; install it from https://bun.sh' }

# Check for an existing service -------------------------------------------------------
$existing = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
if ($existing) {
    Info "A '$Name' service already exists (state: $($existing.State))"
    $answer = Read-Host 'Rebuild and replace it? [y/N]'
    if ($answer -notmatch '^(y|yes)$') { Info 'Leaving the existing service unchanged'; Read-Host 'Press Enter to close'; exit 0 }
    Stop-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
    # Stopping the task does not always stop the server it started.
    Get-CimInstance Win32_Process -Filter "Name = 'bun.exe'" |
        Where-Object { $_.CommandLine -like "*$Root*server.js*" -or $_.CommandLine -like '*server/server.js*' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

# Build -------------------------------------------------------------------------------
Info 'Installing dependencies and building'
Push-Location $Root
try {
    & $bun install --production
    if ($LASTEXITCODE -ne 0) { Fail 'bun install failed' }
    & $bun run build
    if ($LASTEXITCODE -ne 0) { Fail 'build failed' }
} finally { Pop-Location }

# Install the service -----------------------------------------------------------------
$log = Join-Path $Root 'server\data\pond-todo.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

$command = "set NODE_ENV=production&& `"$bun`" server/server.js >> `"$log`" 2>&1"
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$command`"" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable

Info "Registering the '$Name' task"
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Pond Todo' -Force | Out-Null
Start-ScheduledTask -TaskName $Name

Info "Pond Todo is running as the '$Name' service"
Info "Status:  Get-ScheduledTask -TaskName $Name"
Info "Logs:    $log"
Read-Host 'Press Enter to close'
