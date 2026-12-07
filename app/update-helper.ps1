param(
    [Parameter(Mandatory = $true)][int]$ParentPid,
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [Parameter(Mandatory = $true)][string]$SetupFile,
    [Parameter(Mandatory = $true)][string]$WorkRoot
)

$ErrorActionPreference = "Stop"
$logFile = Join-Path $WorkRoot "update.log"

# 从桌宠或终端继承来的这两个变量会让 electron 以 node 模式启动
# （报 "Cannot find module 'electron'" 后立刻退出），更新完的自动启动必须在干净环境里。
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_NO_ATTACH_CONSOLE -ErrorAction SilentlyContinue

function Write-UpdateLog([string]$message) {
    New-Item -ItemType Directory -Path $WorkRoot -Force | Out-Null
    $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message
    Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}

function Start-FishPet([string]$root) {
    $electron = Join-Path $root "runtime\electron.exe"
    $appDir = Join-Path $root "app"
    if (-not (Test-Path -LiteralPath $electron -PathType Leaf)) { return }
    Start-Process `
        -FilePath $electron `
        -ArgumentList @("`"$appDir`"") `
        -WorkingDirectory $root
}

function Test-PathInside([string]$child, [string]$root) {
    try {
        $childPath = [System.IO.Path]::GetFullPath($child)
        $rootPath = [System.IO.Path]::GetFullPath($root).TrimEnd(
            [System.IO.Path]::DirectorySeparatorChar,
            [System.IO.Path]::AltDirectorySeparatorChar
        ) + [System.IO.Path]::DirectorySeparatorChar
        return $childPath.StartsWith($rootPath, [System.StringComparison]::OrdinalIgnoreCase)
    } catch {
        return $false
    }
}

try {
    New-Item -ItemType Directory -Path $WorkRoot -Force | Out-Null
    Write-UpdateLog "setup helper started pid=$ParentPid install=$InstallDir"

    $deadline = (Get-Date).AddSeconds(60)
    while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $deadline) {
            throw "FishPet did not exit within 60 seconds."
        }
        Start-Sleep -Milliseconds 250
    }

    if (-not (Test-Path -LiteralPath $SetupFile -PathType Leaf)) {
        throw "Downloaded installer is missing: $SetupFile"
    }

    # 这是 NSIS 安装包，不是 Inno Setup：静默参数只有 /S。
    # 之前写的 /VERYSILENT 它根本不认，所以每次都会把安装向导弹出来。
    $arguments = @(
        "/S"
    )

    Write-UpdateLog "starting verified one-click setup in silent update mode"
    $process = Start-Process `
        -FilePath $SetupFile `
        -ArgumentList $arguments `
        -Wait `
        -PassThru
    Write-UpdateLog "Setup exit=$($process.ExitCode)"
    if ($process.ExitCode -ne 0) {
        throw "Setup failed with exit code $($process.ExitCode)."
    }

    Write-UpdateLog "new version installed"
    Start-Sleep -Seconds 2
    if (Test-PathInside $SetupFile $WorkRoot) {
        Remove-Item -LiteralPath $SetupFile -Force -ErrorAction SilentlyContinue
    }
    if (-not (Get-Process -Name "electron" -ErrorAction SilentlyContinue |
        Where-Object {
            try {
                [string]::Equals(
                    [System.IO.Path]::GetFullPath($_.Path),
                    [System.IO.Path]::GetFullPath((Join-Path $InstallDir "runtime\electron.exe")),
                    [System.StringComparison]::OrdinalIgnoreCase
                )
            } catch {
                $false
            }
        })) {
        Start-FishPet $InstallDir
    }
    Write-UpdateLog "new version launched"
} catch {
    Write-UpdateLog ("update failed: " + $_.Exception.Message)
    Start-FishPet $InstallDir
    exit 1
}
