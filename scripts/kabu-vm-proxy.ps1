<#
.SYNOPSIS
  Zero-dependency Windows VM HTTP Reverse Proxy for kabuステーション API (18080/18081 -> 18082/18083).
  Bypasses Windows HTTP.SYS localhost-only URL ACL cleanly by rewriting Host header to localhost.
#>
param(
  [switch]$InstallAutoStart
)

$ErrorActionPreference = 'Stop'

if ($InstallAutoStart) {
  $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
  $lnk = Join-Path $startup 'kabu-vm-proxy.lnk'
  $wsh = New-Object -ComObject WScript.Shell
  $sc = $wsh.CreateShortcut($lnk)
  $sc.TargetPath = 'powershell.exe'
  $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`""
  $sc.WindowStyle = 7
  $sc.Save()
  try {
    netsh advfirewall firewall add rule name="KabuVMProxy18082" dir=in action=allow protocol=TCP localport=18082 | Out-Null
    netsh advfirewall firewall add rule name="KabuVMProxy18083" dir=in action=allow protocol=TCP localport=18083 | Out-Null
  } catch {}
  Write-Host "Installed auto-start shortcut & firewall rules (18082->18080, 18083->18081)."
  exit 0
}

Add-Type -AssemblyName System.Net.Http

function Start-KabuProxyWorker {
  param([int]$ListenPort, [int]$TargetPort)
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $ps = [powershell]::Create()
  $ps.Runspace = $rs
  [void]$ps.AddScript({
    param($lPort, $tPort)
    Add-Type -AssemblyName System.Net.Http
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add("http://+:$lPort/")
    $listener.Start()
    $http = New-Object System.Net.Http.HttpClient
    $http.Timeout = [TimeSpan]::FromSeconds(15)
    while ($listener.IsListening) {
      try {
        $ctx = $listener.GetContext()
        $req = $ctx.Request
        $res = $ctx.Response
        $targetUrl = "http://localhost:$tPort$($req.RawUrl)"
        $msg = New-Object System.Net.Http.HttpRequestMessage ([System.Net.Http.HttpMethod]::new($req.HttpMethod)), $targetUrl
        $msg.Headers.Host = "localhost:$tPort"
        foreach ($hk in $req.Headers.AllKeys) {
          if ($hk -match '^(Host|Content-Length|Connection|Transfer-Encoding)$') { continue }
          try { [void]$msg.Headers.TryAddWithoutValidation($hk, $req.Headers[$hk]) } catch {}
        }
        if ($req.HasEntityBody) {
          $ms = New-Object System.IO.MemoryStream
          $req.InputStream.CopyTo($ms)
          $content = New-Object System.Net.Http.ByteArrayContent (,$ms.ToArray())
          if ($req.ContentType) {
            try { $content.Headers.TryAddWithoutValidation('Content-Type', $req.ContentType) | Out-Null } catch {}
          }
          $msg.Content = $content
        }
        $up = $http.SendAsync($msg).GetAwaiter().GetResult()
        $res.StatusCode = [int]$up.StatusCode
        if ($up.Content.Headers.ContentType) { $res.ContentType = $up.Content.Headers.ContentType.ToString() }
        $bytes = $up.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
        $res.OutputStream.Close()
      } catch {
        try {
          $ctx.Response.StatusCode = 502
          $errBytes = [Text.Encoding]::UTF8.GetBytes('{"Code":-502,"Message":"kabu-vm-proxy upstream error"}')
          $ctx.Response.OutputStream.Write($errBytes, 0, $errBytes.Length)
          $ctx.Response.OutputStream.Close()
        } catch {}
      }
    }
  }).AddArgument($ListenPort).AddArgument($TargetPort)
  [void]$ps.BeginInvoke()
  return $ps
}

$wLive = Start-KabuProxyWorker -ListenPort 18082 -TargetPort 18080
$wSim  = Start-KabuProxyWorker -ListenPort 18083 -TargetPort 18081
Write-Host "kabu-vm-proxy active: :18082 -> localhost:18080 (live), :18083 -> localhost:18081 (sim)"
while ($true) { Start-Sleep -Seconds 60 }
