# JTomBall和她刚出生的肥鱼仔

param(
  [string]$Action = 'read',
  [string]$Start = '',
  [string]$End = '',
  [string]$Subject = '',
  [string]$Body = '',
  [int]$ReminderMinutes = 15
)

$ErrorActionPreference = 'Stop'

# Force UTF-8 so Chinese/Japanese event text survives the console pipe.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Emit-Json($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
}

try {
  $outlook = New-Object -ComObject Outlook.Application
  $ns = $outlook.GetNamespace('MAPI')
  $cal = $ns.GetDefaultFolder(9) # olFolderCalendar

  if ($Action -eq 'read') {
    $items = $cal.Items
    $items.Sort('[Start]')
    $items.IncludeRecurrences = $true
    $filter = "[Start] >= '$Start' AND [Start] <= '$End'"
    $restricted = $items.Restrict($filter)
    $events = @()
    foreach ($item in $restricted) {
      $bodyText = ''
      try { $bodyText = [string]$item.Body } catch {}
      if ($bodyText.Length -gt 120) { $bodyText = $bodyText.Substring(0, 120) }
      $events += [ordered]@{
        subject  = [string]$item.Subject
        start    = $item.Start.ToString('yyyy-MM-dd HH:mm')
        end      = $item.End.ToString('yyyy-MM-dd HH:mm')
        location = [string]$item.Location
        body     = $bodyText
      }
    }
    Emit-Json @{ ok = $true; events = $events }
    exit 0
  }

  if ($Action -eq 'create') {
    if (-not $Subject) { Emit-Json @{ ok = $false; error = 'subject-required' }; exit 1 }
    if (-not $Start) { Emit-Json @{ ok = $false; error = 'start-required' }; exit 1 }
    $startAt = [datetime]::Parse($Start)
    $endAt = if ($End) { [datetime]::Parse($End) } else { $startAt.AddHours(1) }
    $appt = $cal.Items.Add(1) # olAppointmentItem
    $appt.Subject = $Subject
    $appt.Start = $startAt
    $appt.End = $endAt
    if ($Body) { $appt.Body = $Body }
    $appt.ReminderSet = $true
    $appt.ReminderMinutesBeforeStart = $ReminderMinutes
    $appt.Save()
    Emit-Json @{
      ok      = $true
      subject = [string]$appt.Subject
      start   = $appt.Start.ToString('yyyy-MM-dd HH:mm')
      end     = $appt.End.ToString('yyyy-MM-dd HH:mm')
    }
    exit 0
  }

  Emit-Json @{ ok = $false; error = 'unknown-action' }
  exit 1
} catch {
  Emit-Json @{ ok = $false; error = ($_.Exception.Message -replace '"', "'") }
  exit 1
}
