param(
  [int]$IntervalMs = 2000
)

$ErrorActionPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class FishPetForegroundProbe {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MONITORINFO {
    public uint cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public uint dwFlags;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

  [DllImport("user32.dll")]
  public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);

  [DllImport("user32.dll")]
  public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
}
'@

$minimumInterval = 1000
if ($IntervalMs -lt $minimumInterval) { $IntervalMs = $minimumInterval }

while ($true) {
  try {
    $hwnd = [FishPetForegroundProbe]::GetForegroundWindow()
    [uint32]$windowPid = 0
    if ($hwnd -ne [IntPtr]::Zero) {
      [void][FishPetForegroundProbe]::GetWindowThreadProcessId($hwnd, [ref]$windowPid)
    }

    $processName = $null
    if ($windowPid -gt 0) {
      $process = Get-Process -Id $windowPid -ErrorAction SilentlyContinue
      if ($process) { $processName = [string]$process.ProcessName }
    }

    $last = New-Object FishPetForegroundProbe+LASTINPUTINFO
    $last.cbSize = [uint32][Runtime.InteropServices.Marshal]::SizeOf($last)
    $idleSec = 0
    if ([FishPetForegroundProbe]::GetLastInputInfo([ref]$last)) {
      $delta = [int64][Environment]::TickCount - [int64]$last.dwTime
      $idleMs = ($delta + 4294967296L) % 4294967296L
      $idleSec = [int64][math]::Floor($idleMs / 1000)
    }

    $fullscreen = $false
    if ($hwnd -ne [IntPtr]::Zero) {
      $windowRect = New-Object FishPetForegroundProbe+RECT
      if ([FishPetForegroundProbe]::GetWindowRect($hwnd, [ref]$windowRect)) {
        $monitor = [FishPetForegroundProbe]::MonitorFromWindow($hwnd, 2)
        if ($monitor -ne [IntPtr]::Zero) {
          $monitorInfo = New-Object FishPetForegroundProbe+MONITORINFO
          $monitorInfo.cbSize = [uint32][Runtime.InteropServices.Marshal]::SizeOf($monitorInfo)
          if ([FishPetForegroundProbe]::GetMonitorInfo($monitor, [ref]$monitorInfo)) {
            $tolerance = 2
            $fullscreen =
              [math]::Abs($windowRect.Left - $monitorInfo.rcMonitor.Left) -le $tolerance -and
              [math]::Abs($windowRect.Top - $monitorInfo.rcMonitor.Top) -le $tolerance -and
              [math]::Abs($windowRect.Right - $monitorInfo.rcMonitor.Right) -le $tolerance -and
              [math]::Abs($windowRect.Bottom - $monitorInfo.rcMonitor.Bottom) -le $tolerance
          }
        }
      }
    }

    $locked = $processName -match '^(LockApp|LogonUI)$'
    $payload = [ordered]@{
      sampledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      pid = [int64]$windowPid
      processName = $processName
      idleSec = [int64]$idleSec
      fullscreen = [bool]$fullscreen
      locked = [bool]$locked
    }
    [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine('{"error":"probe-failed"}')
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds $IntervalMs
}
