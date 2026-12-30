param([Parameter(Mandatory=$true)][string]$Zip,[Parameter(Mandatory=$true)][string]$AppDir,[Parameter(Mandatory=$true)][string]$ExpectedVersion,[Parameter(Mandatory=$true)][string]$Channel)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Resolve-Path -LiteralPath $AppDir).Path)
$temp=Join-Path ([IO.Path]::GetTempPath()) ('FishPetUpdate-'+[Guid]::NewGuid().ToString('N'))
$stage=Join-Path $temp 'stage'
$backup=Join-Path $temp 'backup'
$changes=New-Object System.Collections.ArrayList
$restoreFailed=$false

function Get-FileSha256Hex([string]$p) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $fs = [IO.File]::OpenRead($p)
    try {
      return ([BitConverter]::ToString($sha.ComputeHash($fs))).Replace('-', '').ToLowerInvariant()
    } finally { $fs.Dispose() }
  } finally { $sha.Dispose() }
}

function Stop-LockedToolHelpers([string]$appRoot) {
  $toolsPrefix = (Join-Path $appRoot 'tools').TrimEnd('\') + '\'
  try {
    $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath.StartsWith($toolsPrefix, [StringComparison]::OrdinalIgnoreCase)
    })
    foreach ($p in $procs) {
      Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($procs.Count -gt 0) { Start-Sleep -Milliseconds 450 }
  } catch {}
}

function Copy-WithRetry([string]$src, [string]$dst, [string]$appRoot) {
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    try {
      [IO.File]::Copy($src, $dst, $true)
      return
    } catch [IO.IOException] {
      if ($attempt -eq 1) { Stop-LockedToolHelpers $appRoot }
      if ($attempt -ge 4) { throw }
      Start-Sleep -Milliseconds (250 * $attempt)
    }
  }
}

try {
  Expand-Archive -LiteralPath $Zip -DestinationPath $stage
  $package=Get-Content -LiteralPath (Join-Path $stage 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
  $version=if($Channel -eq 'asus'){ $ExpectedVersion+'-asus' }else{ $ExpectedVersion }
  $validVersions = @($version, $ExpectedVersion)
  if($package.name -ne 'dsh-fishpet' -or ($validVersions -notcontains $package.version)){
    throw ("Patch package version mismatch: got=" + $package.version + " expected=" + $version)
  }
  $files=@(Get-ChildItem -LiteralPath $stage -Recurse -Force -File | Sort-Object @{Expression={$_.FullName -eq (Join-Path $stage 'package.json')}},FullName)
  $toolsStopped = $false
  foreach($file in $files){
    $rel=$file.FullName.Substring($stage.Length+1)
    $dest=Join-Path $root $rel
    $parent=Split-Path $dest -Parent
    for($candidate=$dest;$candidate -ne $root;$candidate=Split-Path $candidate -Parent){
      if((Test-Path -LiteralPath $candidate) -and ((Get-Item -LiteralPath $candidate -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Patch target contains a reparse point'}
    }
    # Skip copying unchanged binaries/DLLs under tools\ so running hardware helpers never cause sharing-violation failures
    if(($rel -match '^(?:tools|vendor)[\\/]') -and [IO.File]::Exists($dest)){
      try {
        if((Get-Item -LiteralPath $file.FullName).Length -eq (Get-Item -LiteralPath $dest).Length){
          if((Get-FileSha256Hex $file.FullName) -eq (Get-FileSha256Hex $dest)){
            continue
          }
        }
      } catch {}
    }
    if(($rel -match '^tools[\\/]') -and !$toolsStopped){
      Stop-LockedToolHelpers $root
      $toolsStopped = $true
    }
    $saved=$null
    if([IO.File]::Exists($dest)){
      $saved=Join-Path $backup $rel
      [IO.Directory]::CreateDirectory((Split-Path $saved -Parent)) | Out-Null
      [IO.File]::Copy($dest,$saved)
    }
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $null=$changes.Add(@{dest=$dest;saved=$saved})
    Copy-WithRetry $file.FullName $dest $root
  }
} catch {
  [Console]::Error.WriteLine('[apply-edition-update] ' + $_.Exception.Message)
  for($i=$changes.Count-1;$i -ge 0;$i--){
    $change=$changes[$i]
    try {
      if($change.saved){[IO.File]::Copy($change.saved,$change.dest,$true)}else{[IO.File]::Delete($change.dest)}
    }catch{$restoreFailed=$true}
  }
  throw
} finally {
  if(!$restoreFailed -and [IO.Directory]::Exists($temp) -and ([IO.Path]::GetDirectoryName($temp).TrimEnd('\') -eq [IO.Path]::GetTempPath().TrimEnd('\')) -and ([IO.Path]::GetFileName($temp) -match '^FishPetUpdate-[a-f0-9]{32}$')){
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
