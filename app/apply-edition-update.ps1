param([Parameter(Mandatory=$true)][string]$Zip,[Parameter(Mandatory=$true)][string]$AppDir,[Parameter(Mandatory=$true)][string]$ExpectedVersion,[Parameter(Mandatory=$true)][string]$Channel)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Resolve-Path -LiteralPath $AppDir).Path)
$temp=Join-Path ([IO.Path]::GetTempPath()) ('FishPetUpdate-'+[Guid]::NewGuid().ToString('N'))
$stage=Join-Path $temp 'stage'
$backup=Join-Path $temp 'backup'
$changes=New-Object System.Collections.ArrayList
$restoreFailed=$false
try {
  Expand-Archive -LiteralPath $Zip -DestinationPath $stage
  $package=Get-Content -LiteralPath (Join-Path $stage 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
  $version=if($Channel -eq 'asus'){ $ExpectedVersion+'-asus' }else{ $ExpectedVersion }
  if($package.name -ne 'dsh-fishpet' -or $package.version -cne $version){throw 'Patch package version mismatch'}
  $files=@(Get-ChildItem -LiteralPath $stage -Recurse -Force -File | Sort-Object @{Expression={$_.FullName -eq (Join-Path $stage 'package.json')}},FullName)
  foreach($file in $files){
    $rel=$file.FullName.Substring($stage.Length+1)
    $dest=Join-Path $root $rel
    $parent=Split-Path $dest -Parent
    for($candidate=$dest;$candidate -ne $root;$candidate=Split-Path $candidate -Parent){
      if((Test-Path -LiteralPath $candidate) -and ((Get-Item -LiteralPath $candidate -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Patch target contains a reparse point'}
    }
    $saved=$null
    if([IO.File]::Exists($dest)){
      $saved=Join-Path $backup $rel
      [IO.Directory]::CreateDirectory((Split-Path $saved -Parent)) | Out-Null
      [IO.File]::Copy($dest,$saved)
    }
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $null=$changes.Add(@{dest=$dest;saved=$saved})
    [IO.File]::Copy($file.FullName,$dest,$true)
  }
} catch {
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
