param(
    [Parameter(Mandatory = $true)][int]$ParentPid,
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [string]$Reason = "manual"
)

# Standalone restart script for FishPet (DSH / Local GLM).
# ASCII-only so Windows PowerShell 5.1 parses it safely on any locale.

$ErrorActionPreference = "Stop"
$workRoot = Join-Path $env:LOCALAPPDATA 'FishPet-Updates'
$logFile = Join-Path $workRoot 'restart.log'

# Clear Electron node-mode env vars so the relaunched process starts as Electron.
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_NO_ATTACH_CONSOLE -ErrorAction SilentlyContinue

function Write-RestartLog([string]$message) {
    try {
        New-Item -ItemType Directory -Path $workRoot -Force | Out-Null
        Add-Content -LiteralPath $logFile -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message) -Encoding UTF8
    } catch {}
}

try {
    Write-RestartLog "restart-pet started reason=$Reason pid=$ParentPid install=$InstallDir"

    # Wait up to 8s for graceful exit, then force-stop if still alive.
    $graceDeadline = (Get-Date).AddSeconds(8)
    while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $graceDeadline) {
            try {
                Stop-Process -Id $ParentPid -Force -ErrorAction SilentlyContinue
                Write-RestartLog "force-stopped lingering parent pid=$ParentPid"
            } catch {}
            break
        }
        Start-Sleep -Milliseconds 150
    }

    $waitDeadline = (Get-Date).AddSeconds(5)
    while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $waitDeadline) { break }
        Start-Sleep -Milliseconds 150
    }

    Start-Sleep -Milliseconds 450

    $electron = Join-Path $InstallDir 'runtime\electron.exe'
    $appDir = Join-Path $InstallDir 'app'
    if (Test-Path -LiteralPath $electron -PathType Leaf) {
        Start-Process -FilePath $electron -ArgumentList @("`"$appDir`"") -WorkingDirectory $InstallDir
        Write-RestartLog "restart-pet relaunched ok reason=$Reason"
    } else {
        Write-RestartLog "restart-pet failed: electron missing at $electron"
    }
} catch {
    Write-RestartLog ("restart-pet error: " + $_.Exception.Message)
}
