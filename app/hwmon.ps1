# JTomBall和她刚出生的肥鱼仔

﻿$ErrorActionPreference = 'Stop'
# Windows-native hardware snapshot: ACPI thermal zones + performance counters.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$result = [ordered]@{
  ok        = $true
  updatedAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  thermalZones = @()
  maxTemp   = $null
  cpuLoad   = $null
  memUsedGB = $null
  memTotalGB = $null
  error     = ''
}

try {
  $zones = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop
  $temps = @()
  foreach ($z in $zones) {
    try {
      $celsius = [math]::Round(($z.CurrentTemperature / 10.0) - 273.15, 1)
      $temps += $celsius
    } catch {}
  }
  $result.thermalZones = $temps
  if ($temps.Count -gt 0) {
    $result.maxTemp = ($temps | Measure-Object -Maximum).Maximum
  }
} catch {
  $result.error = 'thermal-unavailable'
}

try {
  $total = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction Stop
  $result.cpuLoad = [int]$total.PercentProcessorTime
} catch {
  $result.error = ($result.error + ';cpu-unavailable')
}

try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
  $result.memUsedGB = [math]::Round((($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB), 1)
  $result.memTotalGB = [math]::Round(($os.TotalVisibleMemorySize / 1MB), 1)
} catch {
  $result.error = ($result.error + ';mem-unavailable')
}

$result | ConvertTo-Json -Compress
