param(
    [Parameter(Mandatory = $true)][int]$ParentPid,
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [string]$Reason = "manual",
    [string]$NotifyConfig = ""
)

# Standalone restart script for FishPet (ASUS / FU / Unified).
# ASCII-only so Windows PowerShell 5.1 parses it safely on any locale.
# While waiting for Windows UAC (consent.exe) on relaunch, notifies and asks the user via Telegram Bot.

$ErrorActionPreference = "Stop"
$workRoot = Join-Path $env:LOCALAPPDATA 'FishPet-Updates'
$logFile = Join-Path $workRoot 'restart.log'

# Clear Electron node-mode env vars so the relaunched process starts as Electron.
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_NO_ATTACH_CONSOLE -ErrorAction SilentlyContinue

function Write-RestartLog([string]$message) {
    try {
        New-Item -ItemType Directory -Path $workRoot -Force | Out-Null
        Add-Content -LiteralPath $logFile -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $message) -Encoding UTF8
    } catch {}
}

function Load-TelegramConfig([string]$hintPath) {
    $candidates = @()
    if ($hintPath) { $candidates += $hintPath }
    $candidates += (Join-Path $env:APPDATA 'fishpet\pet-notify.json')
    $candidates += (Join-Path $env:APPDATA 'FishPet\pet-notify.json')
    $candidates += (Join-Path $env:APPDATA 'FishPet-Unified\pet-notify.json')
    $candidates += (Join-Path $env:APPDATA 'FishPet-GLM\pet-notify.json')
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {
            try {
                $raw = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
                $cfg = $raw | ConvertFrom-Json
                if ($cfg -and $cfg.telegram -and $cfg.telegram.enabled -ne $false -and $cfg.telegram.botToken -and $cfg.telegram.chatId) {
                    if ($cfg.events -and $cfg.events.uacAlert -eq $false) { return $null }
                    return @{
                        token  = [string]$cfg.telegram.botToken
                        chatId = [string]$cfg.telegram.chatId
                    }
                }
            } catch {}
        }
    }
    return $null
}

function Invoke-TgApi([hashtable]$tg, [string]$method, [string]$jsonBody, [int]$timeoutSec = 8) {
    if (-not $tg) { return $null }
    try {
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
        $uri = "https://api.telegram.org/bot$($tg.token)/$method"
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($jsonBody)
        return Invoke-RestMethod -Uri $uri -Method Post -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec $timeoutSec
    } catch {
        return $null
    }
}

function Get-FishPetElectronPids([string]$dir) {
    $prefix = $dir.TrimEnd('\') + '\'
    $list = @()
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction SilentlyContinue
        foreach ($p in $procs) {
            if ($p.ExecutablePath -and $p.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
                $list += [int]$p.ProcessId
            }
        }
    } catch {}
    return $list
}

function Test-UacConsentWaiting {
    try {
        $c = Get-Process -Name 'consent' -ErrorAction SilentlyContinue
        return ($null -ne $c -and @($c).Count -gt 0)
    } catch {
        return $false
    }
}

function Restore-LastGoodRollback([string]$workDir, [string]$targetAppDir) {
    $rbRoot = Join-Path $workDir 'rollbacks'
    if (-not (Test-Path -LiteralPath $rbRoot -PathType Container)) { return $null }
    $chosenDir = $null
    $chosenId = ""
    $goodFile = Join-Path $rbRoot 'last-good.txt'
    if (Test-Path -LiteralPath $goodFile -PathType Leaf) {
        try {
            $gid = ([System.IO.File]::ReadAllText($goodFile, [System.Text.Encoding]::UTF8)).Trim()
            if ($gid) {
                $cand = Join-Path $rbRoot $gid
                if (Test-Path -LiteralPath (Join-Path $cand 'app') -PathType Container) {
                    $chosenDir = $cand
                    $chosenId = $gid
                }
            }
        } catch {}
    }
    if (-not $chosenDir) {
        try {
            $dirs = @(Get-ChildItem -LiteralPath $rbRoot -Directory -Filter 'rb-*' | Sort-Object LastWriteTime -Descending)
            foreach ($d in $dirs) {
                $metaPath = Join-Path $d.FullName 'meta.json'
                if (Test-Path -LiteralPath $metaPath -PathType Leaf) {
                    try {
                        $m = ([System.IO.File]::ReadAllText($metaPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
                        if ($m -and $m.verified -eq $true -and (Test-Path -LiteralPath (Join-Path $d.FullName 'app') -PathType Container)) {
                            $chosenDir = $d.FullName
                            $chosenId = $d.Name
                            break
                        }
                    } catch {}
                }
            }
            if (-not $chosenDir -and $dirs.Count -ge 2) {
                $fallback = $dirs[1]
                if (Test-Path -LiteralPath (Join-Path $fallback.FullName 'app') -PathType Container) {
                    $chosenDir = $fallback.FullName
                    $chosenId = $fallback.Name
                }
            }
        } catch {}
    }
    if (-not $chosenDir) { return $null }
    try {
        $srcApp = Join-Path $chosenDir 'app'
        Copy-Item -Path (Join-Path $srcApp '*') -Destination $targetAppDir -Recurse -Force
        Write-RestartLog "auto-rollback restored snapshot=$chosenId into $targetAppDir"
        return $chosenId
    } catch {
        Write-RestartLog ("auto-rollback restore failed: " + $_.Exception.Message)
        return $null
    }
}

try {
    Write-RestartLog "restart-pet started reason=$Reason pid=$ParentPid install=$InstallDir"

    # Wait up to 8s for graceful exit, then force-stop if still alive.
    $graceDeadline = (Get-Date).AddSeconds(8)
    while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $graceDeadline) {
            try {
                Stop-Process -Id $ParentPid -Force -ErrorAction SilentlyContinue
                Write-RestartLog "force-stopped lingering parent pid=$ParentPid"
            } catch {}
            break
        }
        Start-Sleep -Milliseconds 150
    }

    $waitDeadline = (Get-Date).AddSeconds(5)
    while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $waitDeadline) { break }
        Start-Sleep -Milliseconds 150
    }

    Start-Sleep -Milliseconds 450

    $electron = Join-Path $InstallDir 'runtime\electron.exe'
    $appDir = Join-Path $InstallDir 'app'
    if (-not (Test-Path -LiteralPath $electron -PathType Leaf)) {
        Write-RestartLog "restart-pet failed: electron missing at $electron"
        exit 1
    }

    $tg = Load-TelegramConfig $NotifyConfig

    # Launch asynchronously so if UAC blocks Start-Process, we can notify and interact via TeleBot.
    $launchJob = Start-Job -ScriptBlock {
        param($exePath, $appPath, $workDir)
        try {
            Start-Process -FilePath $exePath -ArgumentList @("`"$appPath`"") -WorkingDirectory $workDir
            return "OK"
        } catch {
            return ("ERR:" + $_.Exception.Message)
        }
    } -ArgumentList $electron, $appDir, $InstallDir

    $uacFirstSeen = $null
    $uacNotified = $false
    $tgOffset = 0
    $userMuted = $false
    $startedOk = $false
    $watchDeadline = (Get-Date).AddSeconds(120)

    while ((Get-Date) -lt $watchDeadline) {
        $livePids = @(Get-FishPetElectronPids $InstallDir)
        if ($livePids.Count -gt 0) {
            $startedOk = $true
            break
        }

        $consentUp = Test-UacConsentWaiting
        if ($consentUp) {
            if (-not $uacFirstSeen) { $uacFirstSeen = Get-Date }
            if ($tg -and (-not $uacNotified) -and (((Get-Date) - $uacFirstSeen).TotalSeconds -ge 2.2)) {
                $uacNotified = $true
                Write-RestartLog "UAC consent.exe detected during restart; notifying via Telegram Bot"
                # Fetch current update offset so we only process fresh taps
                $peek = Invoke-TgApi $tg "getUpdates" '{"timeout":0,"limit":5}' 5
                if ($peek -and $peek.ok -and $peek.result) {
                    foreach ($u in $peek.result) {
                        if ([int]$u.update_id -ge $tgOffset) { $tgOffset = [int]$u.update_id + 1 }
                    }
                }
                # Chinese message encoded via JSON \uXXXX escapes (100% locale-safe in PS 5.1)
                $chatIdJson = ($tg.chatId -replace '[\\"]', '')
                $askBody = '{"chat_id":"' + $chatIdJson + '","text":"\uD83D\uDEE1\uFE0F \u5927\u80A5\u9C7C\u684C\u5BA0\u91CD\u542F\u4E2D\uFF0C\u7535\u8111\u7AEF\u6B63\u5728\u7B49\u5F85\u4F60\u786E\u8BA4 UAC \u7BA1\u7406\u5458\u6388\u6743\n\n\u8BF7\u95EE\u73B0\u5728\u65B9\u4FBF\u56DE\u7535\u8111\u70B9\u51FB\u300C\u662F\u300D\u5417\uFF1F\uFF08\u70B9\u5B8C\u540E\u6211\u4F1A\u7ACB\u523B\u901A\u77E5\u4F60\u684C\u5BA0\u5DF2\u6062\u590D\u8FD0\u884C\uFF09","reply_markup":{"inline_keyboard":[[{"text":"\u2705 \u6211\u8FD9\u5C31\u53BB\u70B9\u300C\u662F\u300D","callback_data":"uacr:go"},{"text":"\uD83D\uDD0D \u518D\u67E5\u4E00\u6B21\u72B6\u6001","callback_data":"uacr:check"}],[{"text":"\uD83D\uDD15 \u77E5\u9053\u4E86\uFF0C\u5148\u522B\u63D0\u9192","callback_data":"uacr:mute"}]]}}'
                Invoke-TgApi $tg "sendMessage" $askBody 8 | Out-Null
            }
        }

        # While waiting for UAC and old Electron is already gone, poll Telegram callbacks briefly
        if ($uacNotified -and $tg) {
            $pollBody = '{"offset":' + $tgOffset + ',"timeout":2,"allowed_updates":["callback_query"]}'
            $upd = Invoke-TgApi $tg "getUpdates" $pollBody 6
            if ($upd -and $upd.ok -and $upd.result) {
                foreach ($u in $upd.result) {
                    if ([int]$u.update_id -ge $tgOffset) { $tgOffset = [int]$u.update_id + 1 }
                    $cb = $u.callback_query
                    if (-not $cb) { continue }
                    $cbId = ([string]$cb.id) -replace '[\\"]', ''
                    $cbData = [string]$cb.data
                    $cbChat = ""
                    if ($cb.message -and $cb.message.chat) { $cbChat = ([string]$cb.message.chat.id) -replace '[\\"]', '' }
                    if ($cbChat -and ($cbChat -ne $tg.chatId)) { continue }

                    if ($cbData -eq "uacr:go") {
                        Invoke-TgApi $tg "answerCallbackQuery" ('{"callback_query_id":"' + $cbId + '","text":"\u597D\u7684\uFF0C\u7B49\u4F60\u70B9\u5B8C UAC \u6211\u7ACB\u523B\u901A\u77E5\u4F60\uFF5E"}') 5 | Out-Null
                    } elseif ($cbData -eq "uacr:mute") {
                        $userMuted = $true
                        Invoke-TgApi $tg "answerCallbackQuery" ('{"callback_query_id":"' + $cbId + '","text":"\u5DF2\u9759\u97F3\u672C\u6B21 UAC \u63D0\u9192"}') 5 | Out-Null
                    } elseif ($cbData -eq "uacr:check") {
                        $stillWait = Test-UacConsentWaiting
                        $nowLive = @(Get-FishPetElectronPids $InstallDir).Count -gt 0
                        $ans = if ($nowLive) { '\u684C\u5BA0\u5DF2\u6210\u529F\u542F\u52A8\uFF01' } elseif ($stillWait) { 'UAC \u7A97\u53E3\u4ECD\u5728\u7B49\u5F85\u786E\u8BA4\u4E2D\u2026' } else { 'UAC \u7A97\u53E3\u5DF2\u5173\u95ED\uFF0C\u6B63\u5728\u68C0\u67E5\u684C\u5BA0\u8FDB\u7A0B\u2026' }
                        Invoke-TgApi $tg "answerCallbackQuery" ('{"callback_query_id":"' + $cbId + '","text":"' + $ans + '"}') 5 | Out-Null
                    }
                }
            }
        } else {
            Start-Sleep -Milliseconds 450
        }

        if ($launchJob.State -in @('Completed', 'Failed', 'Stopped') -and (-not (Test-UacConsentWaiting))) {
            Start-Sleep -Milliseconds 900
            if (@(Get-FishPetElectronPids $InstallDir).Count -gt 0) {
                $startedOk = $true
            }
            break
        }
    }

    $jobRes = ""
    try {
        if ($launchJob.State -eq 'Completed') { $jobRes = (Receive-Job $launchJob | Out-String).Trim() }
        Remove-Job $launchJob -Force -ErrorAction SilentlyContinue
    } catch {}

    if ($startedOk) {
        Write-RestartLog "restart-pet relaunched ok reason=$Reason"
        if ($uacNotified -and $tg -and (-not $userMuted)) {
            $chatIdJson = ($tg.chatId -replace '[\\"]', '')
            $okBody = '{"chat_id":"' + $chatIdJson + '","text":"\u2705 UAC \u6388\u6743\u5DF2\u901A\u8FC7\uFF0C\u5927\u80A5\u9C7C\u684C\u5BA0\u5DF2\u6062\u590D\u8FD0\u884C\uFF01"}'
            Invoke-TgApi $tg "sendMessage" $okBody 6 | Out-Null
        }
        # Startup-crash watchdog: verify Electron stays alive for 6s; if it dies immediately, auto-rollback.
        if ($Reason -ne 'rollback') {
            Start-Sleep -Seconds 6
            $stillLive = @(Get-FishPetElectronPids $InstallDir)
            if ($stillLive.Count -eq 0) {
                Write-RestartLog "startup crash detected within 6s after reason=$Reason; attempting auto-rollback"
                $restoredId = Restore-LastGoodRollback $workRoot $appDir
                if ($restoredId) {
                    try {
                        Start-Process -FilePath $electron -ArgumentList @("`"$appDir`"") -WorkingDirectory $InstallDir
                        Write-RestartLog "auto-rollback relaunched electron with snapshot=$restoredId"
                        if ($tg) {
                            $chatIdJson = ($tg.chatId -replace '[\\"]', '')
                            $safeId = ($restoredId -replace '[\\"]', '')
                            $rbBody = '{"chat_id":"' + $chatIdJson + '","text":"\uD83D\uDEE1\uFE0F \u68C0\u6D4B\u5230\u5927\u80A5\u9C7C\u91CD\u542F\u540E 6 \u79D2\u5185\u542F\u52A8\u95EA\u9000\uFF0C\u5DF2\u81EA\u52A8\u56DE\u6EDA\u81F3\u7A33\u5B9A\u5FEB\u7167 ' + $safeId + ' \u5E76\u91CD\u65B0\u62C9\u8D77\uFF01"}'
                            Invoke-TgApi $tg "sendMessage" $rbBody 8 | Out-Null
                        }
                    } catch {
                        Write-RestartLog ("auto-rollback relaunch error: " + $_.Exception.Message)
                    }
                }
            }
        }
    } else {
        Write-RestartLog "restart-pet did not detect electron after UAC wait jobRes=$jobRes"
        if ($uacNotified -and $tg -and (-not $userMuted)) {
            $chatIdJson = ($tg.chatId -replace '[\\"]', '')
            $failBody = '{"chat_id":"' + $chatIdJson + '","text":"\u26A0\uFE0F UAC \u6388\u6743\u5DF2\u53D6\u6D88\u6216\u7B49\u5F85\u8D85\u65F6\uFF0C\u5927\u80A5\u9C7C\u684C\u5BA0\u6682\u672A\u542F\u52A8\uFF08\u56DE\u7535\u8111\u540E\u53CC\u51FB\u684C\u9762\u56FE\u6807\u5373\u53EF\u542F\u52A8\uFF09\u3002"}'
            Invoke-TgApi $tg "sendMessage" $failBody 6 | Out-Null
        }
    }
} catch {
    Write-RestartLog ("restart-pet error: " + $_.Exception.Message)
}
