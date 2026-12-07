# JTomBall和她刚出生的肥鱼仔

﻿$ErrorActionPreference = 'Stop'
# Daily brief: read today's calendar, write the reminder payload, and show a
# Windows toast with a "知道了" button (protocol activation -> dismiss-handler).
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$outDir = Join-Path $env:APPDATA 'FishPet'
$outFile = Join-Path $outDir 'daily-brief.json'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$today = Get-Date
$events = @()
$ok = $false
$errorText = ''

try {
  $outlook = New-Object -ComObject Outlook.Application
  $ns = $outlook.GetNamespace('MAPI')
  $cal = $ns.GetDefaultFolder(9)
  $filter = "[Start] >= '" + $today.ToString('MM/dd/yyyy 00:00') + "' AND [Start] <= '" + $today.ToString('MM/dd/yyyy 23:59') + "'"
  $restricted = $cal.Items.Restrict($filter)
  foreach ($item in $restricted) {
    $subject = ''
    $startText = ''
    $endText = ''
    try { $subject = [string]$item.Subject } catch {}
    try { $startText = $item.Start.ToString('yyyy-MM-dd HH:mm') } catch {}
    try { $endText = $item.End.ToString('yyyy-MM-dd HH:mm') } catch {}
    $events += [ordered]@{
      subject = $subject
      start   = $startText
      end     = $endText
    }
  }
  $ok = $true
} catch {
  $errorText = $_.Exception.Message
}

$payload = [ordered]@{
  ok        = $ok
  updatedAt = $today.ToString('yyyy-MM-dd HH:mm:ss')
  date      = $today.ToString('yyyy-MM-dd')
  events    = $events
  error     = $errorText
}
$json = $payload | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($outFile, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output ('WROTE events=' + $events.Count + ' ok=' + $ok)

# --- Windows toast with the "知道了" button ---
$lines = @()
foreach ($e in $events) {
  $time = ''
  if ($e.start) { $time = $e.start.ToString().Substring(11, 5) }
  $lines += ($time + ' ' + $e.subject)
}
$bodyText = if ($lines.Count -gt 0) { $lines -join '；' } else { '今天没有安排，悠闲的一天呢～' }
$bodyText = [System.Security.SecurityElement]::Escape($bodyText)

$toastXml = '<?xml version="1.0" encoding="utf-8"?>'
$toastXml += '<toast activationType="protocol" launch="fishpet-dismiss:ack">'
$toastXml += '<visual><binding template="ToastGeneric">'
$toastXml += '<text>大肥鱼的日程提醒</text>'
$toastXml += '<text>' + $bodyText + '</text>'
$toastXml += '</binding></visual>'
$toastXml += '<actions><action content="知道了" activationType="protocol" arguments="fishpet-dismiss:ack" /></actions>'
$toastXml += '</toast>'

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
  $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
  $doc.LoadXml($toastXml)
  $toast = New-Object Windows.UI.Notifications.ToastNotification($doc)
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('FishPet')
  $notifier.Show($toast)
  Write-Output 'TOAST SHOWN'
} catch {
  Write-Output ('TOAST FAILED: ' + $_.Exception.Message)
}
