param(
  [int]$AutoHide = 1,
  [int]$PollMs = 450
)

$ErrorActionPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Threading;
using System.Runtime.InteropServices;

public static class FishPetDshWindowCtl {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);

  public const int SW_HIDE = 0;
  public const int SW_SHOW = 5;
  public const int SW_RESTORE = 9;
  public const uint GW_OWNER = 4;

  public static List<IntPtr> FindDshWindows(HashSet<uint> pids, HashSet<IntPtr> trackedHidden) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid)) return true;
      if (trackedHidden.Contains(h)) {
        list.Add(h);
        return true;
      }
      if (!IsWindowVisible(h)) return true;
      if (GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
      var cls = new StringBuilder(128);
      GetClassName(h, cls, 128);
      if (!cls.ToString().StartsWith("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase)) return true;
      var title = new StringBuilder(256);
      GetWindowText(h, title, 256);
      if (title.Length == 0) return true;
      list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static void ForceShow(IntPtr h) {
    if (!IsWindow(h)) return;
    ShowWindow(h, SW_SHOW);
    if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
    SetForegroundWindow(h);
  }
}

public class FishPetStdinQueue {
  public readonly ConcurrentQueue<string> Queue = new ConcurrentQueue<string>();
  public volatile bool Eof = false;
  public void Start() {
    var th = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          Queue.Enqueue(line.Trim());
        }
      } catch {}
      Eof = true;
    });
    th.IsBackground = true;
    th.Start();
  }
}
'@

$reader = New-Object FishPetStdinQueue
$reader.Start()

$hidden = New-Object 'System.Collections.Generic.HashSet[IntPtr]'
$autoHideOnMin = ($AutoHide -ne 0)
$hideNextAppearUntil = [DateTime]::MinValue
$lastStateSig = ''

function Get-DshPids {
  $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
  Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | ForEach-Object {
    [void]$set.Add([uint32]$_.Id)
  }
  return $set
}

function Prune-DeadHidden {
  $dead = New-Object 'System.Collections.Generic.List[IntPtr]'
  foreach ($h in $hidden) {
    if (-not [FishPetDshWindowCtl]::IsWindow($h)) { [void]$dead.Add($h) }
  }
  foreach ($h in $dead) { [void]$hidden.Remove($h) }
}

function Emit-State([string]$eventName, [int]$dshProcCount) {
  $isHidden = ($hidden.Count -gt 0)
  $running = ($dshProcCount -gt 0)
  $sig = "$running|$isHidden|$autoHideOnMin"
  if ($eventName -ne 'tick' -or $sig -ne $script:lastStateSig) {
    $script:lastStateSig = $sig
    $json = '{"event":"' + $eventName + '","running":' + ($running.ToString().ToLower()) + ',"hidden":' + ($isHidden.ToString().ToLower()) + ',"autoHide":' + ($autoHideOnMin.ToString().ToLower()) + ',"hiddenCount":' + $hidden.Count + '}'
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  }
}

function Hide-Dsh([string]$reason) {
  $pids = Get-DshPids
  $wins = [FishPetDshWindowCtl]::FindDshWindows($pids, $hidden)
  foreach ($h in $wins) {
    if ([FishPetDshWindowCtl]::IsWindowVisible($h)) {
      [void][FishPetDshWindowCtl]::ShowWindow($h, [FishPetDshWindowCtl]::SW_HIDE)
      [void]$hidden.Add($h)
    }
  }
  Emit-State $reason $pids.Count
}

function Show-Dsh([string]$reason) {
  $pids = Get-DshPids
  $wins = [FishPetDshWindowCtl]::FindDshWindows($pids, $hidden)
  foreach ($h in $hidden) {
    [FishPetDshWindowCtl]::ForceShow($h)
  }
  $hidden.Clear()
  foreach ($h in $wins) {
    if ([FishPetDshWindowCtl]::IsIconic($h) -or (-not [FishPetDshWindowCtl]::IsWindowVisible($h))) {
      [FishPetDshWindowCtl]::ForceShow($h)
    } else {
      [void][FishPetDshWindowCtl]::SetForegroundWindow($h)
    }
  }
  Emit-State $reason $pids.Count
}

try {
  while ($true) {
    $cmd = $null
    while ($reader.Queue.TryDequeue([ref]$cmd)) {
      if ($cmd -eq 'quit') {
        Show-Dsh 'quit-restore'
        exit 0
      } elseif ($cmd -eq 'hide') {
        Hide-Dsh 'manual-hide'
      } elseif ($cmd -eq 'show') {
        $hideNextAppearUntil = [DateTime]::MinValue
        Show-Dsh 'manual-show'
      } elseif ($cmd -eq 'hide-next') {
        $hideNextAppearUntil = [DateTime]::UtcNow.AddSeconds(20)
      } elseif ($cmd -eq 'auto:1') {
        $autoHideOnMin = $true
        $pids = Get-DshPids
        Emit-State 'config' $pids.Count
      } elseif ($cmd -eq 'auto:0') {
        $autoHideOnMin = $false
        $pids = Get-DshPids
        Emit-State 'config' $pids.Count
      } elseif ($cmd -eq 'status') {
        $pids = Get-DshPids
        Emit-State 'status' $pids.Count
      }
    }

    if ($reader.Eof) {
      Show-Dsh 'eof-restore'
      exit 0
    }

    Prune-DeadHidden
    $pids = Get-DshPids
    $wins = [FishPetDshWindowCtl]::FindDshWindows($pids, $hidden)

    $shownExt = New-Object 'System.Collections.Generic.List[IntPtr]'
    foreach ($h in $hidden) {
      if ([FishPetDshWindowCtl]::IsWindowVisible($h) -and (-not [FishPetDshWindowCtl]::IsIconic($h))) {
        [void]$shownExt.Add($h)
      }
    }
    foreach ($h in $shownExt) { [void]$hidden.Remove($h) }

    if ([DateTime]::UtcNow -lt $hideNextAppearUntil) {
      foreach ($h in $wins) {
        if ([FishPetDshWindowCtl]::IsWindowVisible($h)) {
          [void][FishPetDshWindowCtl]::ShowWindow($h, [FishPetDshWindowCtl]::SW_HIDE)
          [void]$hidden.Add($h)
          $hideNextAppearUntil = [DateTime]::MinValue
          Emit-State 'launch-hidden' $pids.Count
        }
      }
    } elseif ($autoHideOnMin) {
      $minHit = $false
      foreach ($h in $wins) {
        if ([FishPetDshWindowCtl]::IsWindowVisible($h) -and [FishPetDshWindowCtl]::IsIconic($h)) {
          [void][FishPetDshWindowCtl]::ShowWindow($h, [FishPetDshWindowCtl]::SW_HIDE)
          [void]$hidden.Add($h)
          $minHit = $true
        }
      }
      if ($minHit) { Emit-State 'minimize-hide' $pids.Count }
    }

    Emit-State 'tick' $pids.Count
    Start-Sleep -Milliseconds $PollMs
  }
} finally {
  foreach ($h in $hidden) {
    [FishPetDshWindowCtl]::ForceShow($h)
  }
}
