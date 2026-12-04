# JTomBall和她刚出生的肥鱼仔

$ErrorActionPreference = 'Stop'
# Windows Geolocation via WinRT. Prints one compact JSON object on success.
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Devices.Geolocation.Geolocator, Windows.Devices.Geolocation, ContentType = WindowsRuntime]
  $geo = New-Object Windows.Devices.Geolocation.Geolocator
  $geo.DesiredAccuracy = [Windows.Devices.Geolocation.PositionAccuracy]::Default
  $op = $geo.GetGeopositionAsync()
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  $task = $asTaskGeneric.MakeGenericMethod([Windows.Devices.Geolocation.Geoposition]).Invoke($null, @($op))
  if (-not $task.Wait(9000)) { throw 'timeout' }
  $pos = $task.Result
  $out = [ordered]@{
    latitude  = [double]$pos.Coordinate.Point.Position.Latitude
    longitude = [double]$pos.Coordinate.Point.Position.Longitude
    accuracy  = [double]$pos.Coordinate.Accuracy
  }
  Write-Output ($out | ConvertTo-Json -Compress)
} catch {
  Write-Output ('{"error":"' + ($_.Exception.Message -replace '"', "'") + '"}')
  exit 1
}
