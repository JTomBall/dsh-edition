<#
  将当前 Windows 大肥鱼的配置无缝打包，方便直接拷贝到 Mac mini 的 ~/fishpet-hub-data/
  注意：本脚本生成的目录含你本机的 Telegram/Apple/MEGA 配置，切勿上传到 GitHub！
#>
param(
  [string]$OutDir = "$env:USERPROFILE\Desktop\fishpet-hub-data-export"
)

$ErrorActionPreference = 'Stop'
$srcRoot = Join-Path $env:APPDATA 'fishpet'
if (-not (Test-Path $srcRoot)) {
  throw "未找到 Windows 大肥鱼数据目录：$srcRoot"
}

if (Test-Path $OutDir) { Remove-Item -Recurse -Force $OutDir }
New-Item -ItemType Directory -Path (Join-Path $OutDir 'user-accounts') -Force | Out-Null

# 复制根配置（通知、语音、提醒、视觉与日常日志）
foreach ($fn in @('pet-notify.json', 'pet-voice.json', 'pet-reminders.json', 'vision.json', 'partner-journal.json')) {
  $p = Join-Path $srcRoot $fn
  if (Test-Path $p) { Copy-Item $p (Join-Path $OutDir $fn) -Force }
}

# 复制用户账户与自选/持仓/哨兵/盯梢/邮箱快递/日历配置
$uaSrc = Join-Path $srcRoot 'user-accounts'
if (Test-Path $uaSrc) {
  foreach ($fn in @(
    'market-watch.json',
    'portfolio.json',
    'profit-guards.json',
    'market-ritual.json',
    'price-watch.json',
    'mail-parcel.json',
    'game-calendar-config.json',
    'apple-ics.json',
    'mega-vault.json',
    'deepseek-balance.json'
  )) {
    $p = Join-Path $uaSrc $fn
    if (Test-Path $p) { Copy-Item $p (Join-Path $OutDir "user-accounts\$fn") -Force }
  }
}

# 自动读取本机有线网卡 MAC 与 IP 写入 hub-config.json 模板
$nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and ($_.Name -like '*Ethernet*' -or $_.Name -like '*イーサネット*' -or $_.InterfaceDescription -like '*GbE*') } | Select-Object -First 1
$mac = if ($nic) { $nic.MacAddress } else { 'BC-FC-E7-1A-CF-F0' }
$ipObj = Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias $nic.Name -ErrorAction SilentlyContinue | Select-Object -First 1
$ip = if ($ipObj) { $ipObj.IPAddress } else { '192.168.1.7' }

$tokenBytes = New-Object byte[] 24
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($tokenBytes)
$apiToken = ($tokenBytes | ForEach-Object { $_.ToString('x2') }) -join ''

$hubCfg = [ordered]@{
  petName          = '大肥鱼'
  mapProvider      = 'google'
  httpBind         = '0.0.0.0'
  httpPort         = 18790
  apiToken         = $apiToken
  subnetBroadcast  = ($ip -replace '\.\d+$', '.255')
  wolTargets       = @(
    [ordered]@{
      name  = 'asus'
      label = '主力 ASUS 台式机'
      mac   = $mac
      ip    = $ip
    }
  )
  homeAssistant    = [ordered]@{
    url   = 'http://127.0.0.1:8123'
    token = ''
  }
  xiaoaiSpeaker    = [ordered]@{
    enabled       = $false
    entityId      = ''
    lanIp         = ''
    alsoPlayOnMac = $true
  }
  dailyBriefCronHm = '08:00'
}
$hubCfg | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $OutDir 'hub-config.json') -Encoding UTF8

Write-Host "✅ 已导出大肥鱼 Mac mini 迁移包到：$OutDir"
Write-Host "   • 已自动写入本机有线网卡 MAC=$mac IP=$ip"
Write-Host "   • 拷贝到 Mac mini 的 ~/fishpet-hub-data/ 后重启 com.fishpet.hub 即可无缝接管！"
Write-Host "   ⚠️ 注意：导出目录含个人配置，传输完成后请从桌面删除，切勿上传公开仓库。"
