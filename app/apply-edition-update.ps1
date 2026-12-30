param([Parameter(Mandatory=$true)][string]$Zip,[Parameter(Mandatory=$true)][string]$AppDir,[Parameter(Mandatory=$true)][string]$ExpectedVersion,[Parameter(Mandatory=$true)][string]$Channel)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Resolve-Path -LiteralPath $AppDir).Path)
$temp=Join-Path ([IO.Path]::GetTempPath()) ('FishPetUpdate-'+[Guid]::NewGuid().ToString('N'))
$stage=Join-Path $temp 'stage'
$backup=Join-Path $temp 'backup'
$changes=New-Object System.Collections.ArrayList
$restoreFailed=$false
$asideFiles=New-Object System.Collections.ArrayList

function Get-FileSha256Hex([string]$p) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $fs = [IO.File]::OpenRead($p)
    try {
      return ([BitConverter]::ToString($sha.ComputeHash($fs))).Replace('-', '').ToLowerInvariant()
    } finally { $fs.Dispose() }
  } finally { $sha.Dispose() }
}

function Remove-StaleAsideFiles([string]$appRoot) {
  try {
    Get-ChildItem -LiteralPath $appRoot -Recurse -Force -File -Filter '*.updating-old-*' -ErrorAction SilentlyContinue | ForEach-Object {
      try { [IO.File]::Delete($_.FullName) } catch {}
    }
  } catch {}
}

function Stop-LockedAppHelpers([string]$appRoot) {
  $appPrefix = $appRoot.TrimEnd('\') + '\'
  $stopped = 0
  try {
    $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
      $_.ProcessId -ne $PID -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($appPrefix, [StringComparison]::OrdinalIgnoreCase)
    })
    foreach ($p in $procs) {
      try {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        $stopped++
      } catch {}
    }
  } catch {}
  if ($stopped -eq 0) {
    try {
      Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.Id -ne $PID -and $_.Path -and $_.Path.StartsWith($appPrefix, [StringComparison]::OrdinalIgnoreCase)
      } | ForEach-Object {
        try {
          Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
          $stopped++
        } catch {}
      }
    } catch {}
  }
  if ($stopped -gt 0) { Start-Sleep -Milliseconds 450 }
}

function Copy-WithRetry([string]$src, [string]$dst, [string]$appRoot) {
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    try {
      [IO.File]::Copy($src, $dst, $true)
      return $null
    } catch [IO.IOException] {
      if ($attempt -le 2) { Stop-LockedAppHelpers $appRoot }
      if ($attempt -ge 4) {
        if ([IO.File]::Exists($dst)) {
          $aside = $dst + '.updating-old-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
          try {
            [IO.File]::Move($dst, $aside)
            [IO.File]::Copy($src, $dst, $true)
            $null = $asideFiles.Add($aside)
            return $aside
          } catch {
            if ([IO.File]::Exists($aside) -and -not [IO.File]::Exists($dst)) {
              try { [IO.File]::Move($aside, $dst) } catch {}
            }
            throw
          }
        }
        throw
      }
      Start-Sleep -Milliseconds (250 * $attempt)
    }
  }
  return $null
}

try {
  Remove-StaleAsideFiles $root
  Expand-Archive -LiteralPath $Zip -DestinationPath $stage
  $package=Get-Content -LiteralPath (Join-Path $stage 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
  $version=if($Channel -eq 'asus'){ $ExpectedVersion+'-asus' }else{ $ExpectedVersion }
  $validVersions = @($version, $ExpectedVersion)
  if($package.name -ne 'dsh-fishpet' -or ($validVersions -notcontains $package.version)){
    throw ("Patch package version mismatch: got=" + $package.version + " expected=" + $version)
  }
  $files=@(Get-ChildItem -LiteralPath $stage -Recurse -Force -File | Sort-Object @{Expression={$_.FullName -eq (Join-Path $stage 'package.json')}},FullName)
  $helpersStopped = $false
  foreach($file in $files){
    $rel=$file.FullName.Substring($stage.Length+1)
    $dest=Join-Path $root $rel
    $parent=Split-Path $dest -Parent
    for($candidate=$dest;$candidate -ne $root;$candidate=Split-Path $candidate -Parent){
      if((Test-Path -LiteralPath $candidate) -and ((Get-Item -LiteralPath $candidate -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Patch target contains a reparse point'}
    }
    $isBinary = ($rel -match '^(?:tools|vendor)[\\/]') -or ($rel -match '\.(?:exe|dll|node|pdb)$')
    # Skip copying unchanged binaries/DLLs anywhere under app\ so running helpers (e.g. activity-probe.exe, tools\*) never trigger sharing-violation errors
    if($isBinary -and [IO.File]::Exists($dest)){
      try {
        if((Get-Item -LiteralPath $file.FullName).Length -eq (Get-Item -LiteralPath $dest).Length){
          if((Get-FileSha256Hex $file.FullName) -eq (Get-FileSha256Hex $dest)){
            continue
          }
        }
      } catch {}
    }
    if($isBinary -and !$helpersStopped){
      Stop-LockedAppHelpers $root
      $helpersStopped = $true
    }
    $saved=$null
    if([IO.File]::Exists($dest)){
      $saved=Join-Path $backup $rel
      [IO.Directory]::CreateDirectory((Split-Path $saved -Parent)) | Out-Null
      [IO.File]::Copy($dest,$saved)
    }
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $aside = Copy-WithRetry $file.FullName $dest $root
    $null=$changes.Add(@{dest=$dest;saved=$saved;aside=$aside})
  }
  foreach($a in $asideFiles){
    try { if([IO.File]::Exists($a)){ [IO.File]::Delete($a) } } catch {}
  }
} catch {
  [Console]::Error.WriteLine('[apply-edition-update] ' + $_.Exception.Message)
  for($i=$changes.Count-1;$i -ge 0;$i--){
    $change=$changes[$i]
    try {
      if($change.aside -and [IO.File]::Exists($change.aside)){
        if([IO.File]::Exists($change.dest)){ [IO.File]::Delete($change.dest) }
        [IO.File]::Move($change.aside, $change.dest)
      } elseif($change.saved){
        [IO.File]::Copy($change.saved,$change.dest,$true)
      } else {
        [IO.File]::Delete($change.dest)
      }
    }catch{$restoreFailed=$true}
  }
  throw
} finally {
  if(!$restoreFailed -and [IO.Directory]::Exists($temp) -and ([IO.Path]::GetDirectoryName($temp).TrimEnd('\') -eq [IO.Path]::GetTempPath().TrimEnd('\')) -and ([IO.Path]::GetFileName($temp) -match '^FishPetUpdate-[a-f0-9]{32}$')){
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
