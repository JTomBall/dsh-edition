# JTomBall和她刚出生的肥鱼仔

﻿$ErrorActionPreference = 'Stop'
# Protocol handler for the toast "知道了" button: record the acknowledgment so
# the desktop pet can respond with a voice line.
$outDir = Join-Path $env:APPDATA 'FishPet'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outFile = Join-Path $outDir 'dismiss.json'
$payload = [ordered]@{
  at   = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  kind = 'ack'
}
$payload | ConvertTo-Json -Compress | Set-Content -LiteralPath $outFile -Encoding UTF8
Write-Output ('WROTE ' + $outFile)
