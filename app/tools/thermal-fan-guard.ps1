# ============================================================================
# Thermal Fan Guard — 温度警报自动 100% 拉满全部风扇守护脚本（ASUS NCT6798D）
# ----------------------------------------------------------------------------
# 用法示例：
#   正常守护（默认 CPU>=90C 或 GPU>=85C 自动 100% 全风扇，降温后自动恢复原转速）：
#     powershell -ExecutionPolicy Bypass -File .\thermal-fan-guard.ps1
#   自定义阈值：
#     powershell -ExecutionPolicy Bypass -File .\thermal-fan-guard.ps1 -CpuAlertC 88 -GpuAlertC 82
#   干跑测试（仅测温与模拟，不改风扇转速）：
#     powershell -ExecutionPolicy Bypass -File .\thermal-fan-guard.ps1 -TestMode
# ============================================================================
param(
    [double]$CpuAlertC       = 90.0,   # CPU 触发警报温度 (°C)
    [double]$CpuEmergencyC   = 95.0,   # CPU 紧急瞬时触发温度 (°C，不等待防抖)
    [double]$GpuAlertC       = 85.0,   # GPU 触发警报温度 (°C)
    [double]$GpuEmergencyC   = 90.0,   # GPU 紧急瞬时触发温度 (°C，不等待防抖)
    [double]$CpuRestoreC     = 72.0,   # 自动恢复原转速的 CPU 安全线 (°C)
    [double]$GpuRestoreC     = 68.0,   # 自动恢复原转速的 GPU 安全线 (°C)
    [int]$IntervalSec        = 5,      # 采样间隔（秒）
    [int]$ConsecutiveHits    = 2,      # 连续超标几次才拉满（防 14900K 1 秒瞬时睿频尖峰误触）
    [int]$CoolHoldSec        = 30,     # 降回安全线后持续多少秒再恢复原转速
    [switch]$NoAutoRestore,            # 加此开关则拉满后不自动恢复，需手动调整
    [switch]$TestMode                  # 干跑测试一次即退出，不实际写入风扇
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$FanCtlExe  = 'C:\Users\11564\AppData\Local\Programs\FishPet\app\tools\lhm-fanctl.exe'
$SensorExe  = 'C:\Users\11564\AppData\Local\Programs\FishPet\app\tools\sensor\fishpet-sensor.exe'
$LhmUrl     = 'http://127.0.0.1:8085/data.json'
$LogFile    = Join-Path $env:APPDATA 'FishPet\thermal-fan-guard.log'

function Write-GuardLog([string]$msg, [string]$color = 'Gray') {
    $line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    Write-Host $line -ForegroundColor $color
    try {
        New-Item -ItemType Directory -Path (Split-Path $LogFile) -Force | Out-Null
        Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
    } catch {}
}

function Read-LhmHttpTemps {
    try {
        $data = Invoke-RestMethod -Uri $LhmUrl -TimeoutSec 2
        if (-not $data) { return $null }
        $cpuList = New-Object System.Collections.Generic.List[double]
        $gpuTemp = $null
        $walk = {
            param($node)
            if ($node.Type -eq 'Temperature' -and $node.Value -and $node.Value -ne '-') {
                $name = [string]$node.Text
                if ($node.Value -match '([-+]?\d+(?:\.\d+)?)') {
                    $v = [double]$Matches[1]
                    if ($name -match 'GPU') {
                        if ($name -match 'GPU Core' -and $null -eq $gpuTemp) { $gpuTemp = $v }
                    } elseif ($name -match 'Package|Core Max|Core Average|CCD|CPU Core' -and $name -notmatch 'Distance') {
                        if ($v -gt 0 -and $v -lt 130) { $cpuList.Add($v) }
                    }
                }
            }
            if ($node.Children) { foreach ($c in $node.Children) { & $walk $c } }
        }
        & $walk $data
        $cpuMax = if ($cpuList.Count -gt 0) { ($cpuList | Measure-Object -Maximum).Maximum } else { $null }
        if ($null -ne $cpuMax -or $null -ne $gpuTemp) {
            return [PSCustomObject]@{ CpuC = $cpuMax; GpuC = $gpuTemp; Source = 'lhm-http' }
        }
    } catch {}
    return $null
}

function Read-HeadlessSensorTemps {
    if (-not (Test-Path -LiteralPath $SensorExe)) { return $null }
    try {
        $raw = & $SensorExe --once 2>$null
        if ($raw) {
            $j = $raw | ConvertFrom-Json
            if ($j -and $j.ok) {
                return [PSCustomObject]@{
                    CpuC   = if ($null -ne $j.maxTemp) { [double]$j.maxTemp } else { $null }
                    GpuC   = if ($null -ne $j.gpuTemp) { [double]$j.gpuTemp } else { $null }
                    Source = 'fishpet-sensor'
                }
            }
        }
    } catch {}
    return $null
}

function Read-NvidiaSmiTemp {
    try {
        $out = & nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits 2>$null
        if ($out -and ($out.Trim() -match '(\d+(?:\.\d+)?)')) {
            return [double]$Matches[1]
        }
    } catch {}
    return $null
}

function Get-Temperatures {
    $res = Read-LhmHttpTemps
    if (-not $res) { $res = Read-HeadlessSensorTemps }
    if (-not $res) { $res = [PSCustomObject]@{ CpuC = $null; GpuC = $null; Source = 'nvidia-smi' } }
    if ($null -eq $res.GpuC) {
        $nv = Read-NvidiaSmiTemp
        if ($null -ne $nv) { $res.GpuC = $nv }
    }
    return $res
}

function Get-FanChannels {
    if (-not (Test-Path -LiteralPath $FanCtlExe)) { return @() }
    try {
        $raw = & $FanCtlExe list 2>$null
        if (-not $raw) { return @() }
        $parsed = $raw | ConvertFrom-Json
        if ($parsed -is [System.Array]) { return $parsed }
        if ($parsed) { return @($parsed) }
    } catch {}
    return @()
}

function Set-AllFansPercent([int]$pct, [hashtable]$perChannelMap = $null) {
    $fans = Get-FanChannels
    $changed = @()
    foreach ($f in $fans) {
        if (-not $f.name) { continue }
        $target = $pct
        if ($perChannelMap -and $perChannelMap.ContainsKey($f.name)) {
            $target = [int]$perChannelMap[$f.name]
        }
        $target = [Math]::Max(0, [Math]::Min(100, $target))
        if ($TestMode) {
            $changed += "$($f.name)->${target}%(dry)"
            continue
        }
        try {
            $out = & $FanCtlExe set $f.name "$target" 2>$null
            if ($LASTEXITCODE -eq 0) { $changed += "$($f.name)->${target}%" }
        } catch {}
    }
    return $changed
}

# --- Startup Info ---
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)
Write-GuardLog ("Thermal Fan Guard 启动 | Admin=$isAdmin | CPU>=$CpuAlertC`C (紧急>=$CpuEmergencyC`C) | GPU>=$GpuAlertC`C (紧急>=$GpuEmergencyC`C) | 恢复<=$CpuRestoreC/$GpuRestoreC`C | 间隔=${IntervalSec}s") 'Cyan'
if (-not $isAdmin -and -not $TestMode) {
    Write-GuardLog "警告：当前未以管理员权限运行，lhm-fanctl.exe 可能无法写入主板风扇通道，请右键以管理员身份运行或使用 启动温度满转守护.bat！" 'Yellow'
}

if ($TestMode) {
    $t = Get-Temperatures
    $fans = @(Get-FanChannels)
    $cpuStr = if ($null -ne $t.CpuC) { [string]$t.CpuC } else { 'N/A' }
    $gpuStr = if ($null -ne $t.GpuC) { [string]$t.GpuC } else { 'N/A' }
    Write-GuardLog ("TEST 测温结果 [{0}]: CPU={1}C | GPU={2}C | 检测到风扇通道数={3}" -f $t.Source, $cpuStr, $gpuStr, $fans.Count) 'Green'
    if ($fans.Count -gt 0) {
        $sim = Set-AllFansPercent -pct 100
        Write-GuardLog ("TEST 模拟 100% 满转: " + ($sim -join ', ')) 'Yellow'
    } else {
        Write-GuardLog "TEST 提示：未提权时 lhm-fanctl.exe list 返回 0 通道属正常现象，管理员运行即可控制全部 NCT6798D 通道。" 'Yellow'
    }
    exit 0
}

$overheatStreak = 0
$boostActive    = $false
$savedFanSpeeds = @{}
$coolSince      = $null

while ($true) {
    $t = Get-Temperatures
    $cpu = $t.CpuC
    $gpu = $t.GpuC

    $cpuOver  = ($null -ne $cpu -and $cpu -ge $CpuAlertC)
    $gpuOver  = ($null -ne $gpu -and $gpu -ge $GpuAlertC)
    $isEmerg  = ($null -ne $cpu -and $cpu -ge $CpuEmergencyC) -or ($null -ne $gpu -and $gpu -ge $GpuEmergencyC)

    if ($cpuOver -or $gpuOver) {
        $overheatStreak++
        $coolSince = $null
        if (-not $boostActive -and ($isEmerg -or $overheatStreak -ge $ConsecutiveHits)) {
            # Save current speeds before blasting to 100%
            $savedFanSpeeds = @{}
            foreach ($f in (Get-FanChannels)) {
                if ($f.name -and $null -ne $f.value) {
                    $savedFanSpeeds[$f.name] = [int][Math]::Round([double]$f.value)
                }
            }
            $applied = Set-AllFansPercent -pct 100
            $boostActive = $true
            $reason = @()
            if ($cpuOver) { $reason += ("CPU {0:N1}C" -f $cpu) }
            if ($gpuOver) { $reason += ("GPU {0:N1}C" -f $gpu) }
            Write-GuardLog ("🔥 温度警报触发 ({0})！已强制 100% 拉满所有风扇: {1}" -f ($reason -join ' / '), ($applied -join ', ')) 'Red'
        }
    } else {
        $overheatStreak = 0
        if ($boostActive -and -not $NoAutoRestore) {
            $cpuSafe = ($null -eq $cpu -or $cpu -le $CpuRestoreC)
            $gpuSafe = ($null -eq $gpu -or $gpu -le $GpuRestoreC)
            if ($cpuSafe -and $gpuSafe) {
                if (-not $coolSince) { $coolSince = Get-Date }
                if (((Get-Date) - $coolSince).TotalSeconds -ge $CoolHoldSec) {
                    $restored = if ($savedFanSpeeds.Count -gt 0) {
                        Set-AllFansPercent -pct 50 -perChannelMap $savedFanSpeeds
                    } else {
                        Set-AllFansPercent -pct 50
                    }
                    $boostActive = $false
                    $coolSince = $null
                    $cpuVal = if ($null -ne $cpu) { $cpu } else { 0 }
                    $gpuVal = if ($null -ne $gpu) { $gpu } else { 0 }
                    Write-GuardLog ("✅ 温度已安全回落 (CPU={0:N1}C / GPU={1:N1}C)，自动恢复原风扇转速: {2}" -f $cpuVal, $gpuVal, ($restored -join ', ')) 'Green'
                }
            } else {
                $coolSince = $null
            }
        }
    }

    Start-Sleep -Seconds $IntervalSec
}
