# JTomBall和她刚出生的肥鱼仔

$ErrorActionPreference = 'Stop'
# Returns the monitor rect of the current foreground window as "left,top,right,bottom".
# Empty output when no foreground window is available.
$code = @'
using System;
using System.Runtime.InteropServices;

public class FGWin {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MONITORINFO {
    public int cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public uint dwFlags;
  }

  public static string GetForegroundMonitorRect() {
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero) return "";
    IntPtr mon = MonitorFromWindow(hwnd, 2); // MONITOR_DEFAULTTONEAREST
    if (mon == IntPtr.Zero) return "";
    MONITORINFO mi = new MONITORINFO();
    mi.cbSize = Marshal.SizeOf(mi);
    if (!GetMonitorInfo(mon, ref mi)) return "";
    return mi.rcMonitor.Left + "," + mi.rcMonitor.Top + "," + mi.rcMonitor.Right + "," + mi.rcMonitor.Bottom;
  }
}
'@
Add-Type -TypeDefinition $code
Write-Output ([FGWin]::GetForegroundMonitorRect())
