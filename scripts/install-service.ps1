# Installs the todo server as a Windows Scheduled Task, either for the current user or as SYSTEM.
param(
    [switch]$RegisterSystem,
    [string]$BunPath
)
$ErrorActionPreference = 'Stop'

$Name = 'pond-todo'
$Root = Split-Path -Parent $PSScriptRoot
$serverJs = Join-Path $Root 'server\server.js'
$log = Join-Path $Root 'server\data\pond-todo.log'

function Info($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "error: $msg" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }
function Quote($s) { "'" + ($s -replace "'", "''") + "'" }

function Stop-Existing {
    Stop-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name = 'bun.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($serverJs, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Register-PondTask($bun, [bool]$asSystem) {
    New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
    $command = "`$env:NODE_ENV = 'production'; Set-Location -LiteralPath $(Quote $Root); " +
        "& $(Quote $bun) $(Quote $serverJs) 2>&1 | Out-File -LiteralPath $(Quote $log) -Append -Encoding utf8"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand $encoded" -WorkingDirectory $Root
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
    if ($asSystem) {
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    } else {
        $user = "$env:USERDOMAIN\$env:USERNAME"
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    }
    Info "Registering the '$Name' task"
    Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Pond Todo' -Force | Out-Null
    Start-ScheduledTask -TaskName $Name
}

if ($RegisterSystem) {
    try {
        Stop-Existing
        Register-PondTask $BunPath $true
    } catch { Fail "could not register the task: $($_.Exception.Message)" }
    Info "Pond Todo is running as the '$Name' service (SYSTEM)"
    Read-Host 'Press Enter to close'
    exit 0
}

if (-not (Test-Path "$Root\.env")) { Fail "$Root\.env is missing; copy .env.example to .env and fill it in first" }
$bun = (Get-Command bun -ErrorAction SilentlyContinue).Source
if (-not $bun) { Fail 'bun was not found in PATH; install it from https://bun.sh' }

# Choose how to run
Write-Host ''
Write-Host 'By default Pond Todo runs as your user and starts when you log on.'
Write-Host 'Running as SYSTEM starts it at boot, even with nobody logged in'
$asSystem = (Read-Host 'Install as SYSTEM instead? [y/N]') -match '^(y|yes)$'

# Check for an existing service -------------------------------------------------------
$existing = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
if ($existing) {
    Info "A '$Name' service already exists (state: $($existing.State))"
    $answer = Read-Host 'Rebuild and replace it? [y/N]'
    if ($answer -notmatch '^(y|yes)$') { Info 'Leaving the existing service unchanged'; Read-Host 'Press Enter to close'; exit 0 }
}

# Build
Info 'Installing dependencies and building'
Push-Location $Root
try {
    & $bun install --production
    if ($LASTEXITCODE -ne 0) { Fail 'bun install failed' }
    & $bun run build
    if ($LASTEXITCODE -ne 0) { Fail 'build failed' }
} finally { Pop-Location }

# Install the service
if ($asSystem) {
    Info 'Administrator access is needed to register the SYSTEM task'
    try {
        $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -RegisterSystem -BunPath `"$bun`""
        Start-Process powershell -Verb RunAs -Wait -ArgumentList $argList
    } catch {
        Fail 'administrator access was declined'
    }
    $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
    if (-not $task -or $task.Principal.UserId -ne 'SYSTEM') { Fail 'the SYSTEM task was not registered' }
    Info "Pond Todo is running as the '$Name' service (SYSTEM)"
} else {
    try {
        Stop-Existing
        Register-PondTask $bun $false
    } catch {
        if ($existing) { Fail "could not replace the existing task (it may have been installed as SYSTEM; rerun and choose SYSTEM, or remove it from an administrator prompt): $($_.Exception.Message)" }
        Fail "could not register the task: $($_.Exception.Message)"
    }
    Info "Pond Todo is running as the '$Name' task for $env:USERNAME (starts at logon)"
}
Info "Status:  Get-ScheduledTask -TaskName $Name"
Info "Logs:    $log"
Read-Host 'Press Enter to close'
