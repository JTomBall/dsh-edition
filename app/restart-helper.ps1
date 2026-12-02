param(
    [Parameter(Mandatory = $true)][int]$ParentPid,
    [Parameter(Mandatory = $true)][string]$InstallDir
)

# Relaunch helper for the incremental-patch path: the patch only overwrites
# app/ files, there is no installer to start the new version afterwards.
# Keep this file ASCII-only so Windows PowerShell parses it safely.

$ErrorActionPreference = "Stop"
$workRoot = Join-Path $env:LOCALAPPDATA 'FishPet-Updates'
$logFile = Join-Path $workRoot 'restart.log'

# Electron must not inherit these: with ELECTRON_RUN_AS_NODE set it starts in
# node mode and dies with "Cannot find module 'electron'".
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_NO_ATTACH_CONSOLE -ErrorAction SilentlyContinue

function Write-RestartLog([string]$message) {
    New-Item -ItemType Directory -Path $workRoot -Force | Out-Null
    Add-Content -LiteralPath $logFile -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message) -Encoding UTF8
}

try {
    Write-RestartLog "restart helper started pid=$ParentPid install=$InstallDir"
    $deadline = (Get-Date).AddSeconds(60)
    while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $deadline) { break }
        Start-Sleep -Milliseconds 200
    }
    Start-Sleep -Milliseconds 600
    $electron = Join-Path $InstallDir 'runtime\electron.exe'
    $appDir = Join-Path $InstallDir 'app'
    if (Test-Path -LiteralPath $electron -PathType Leaf) {
        Start-Process -FilePath $electron -ArgumentList @("`"$appDir`"") -WorkingDirectory $InstallDir
        Write-RestartLog "relaunched new version"
    } else {
        Write-RestartLog "electron missing: $electron"
    }
} catch {
    Write-RestartLog ("restart failed: " + $_.Exception.Message)
}
