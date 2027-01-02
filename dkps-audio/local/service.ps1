# Viec can quyen Administrator cho setup.bat va khoi-dong-lai.bat. Tac vu Task Scheduler: DkpsAudioDuPhong.
#   protect   chi Administrators va SYSTEM duoc sua thu muc cai; .env va data-local khong cho nguoi khac doc
#   stop      dung ban du phong cua thu muc nay, cong phai duoc tra lai
#   resume    chay lai tac vu neu da co (sau khi cap nhat hong)
#   install   mo cong tren Windows Firewall, tao tac vu tu chay khi bat may (tai khoan SYSTEM, khong can ai dang nhap)
#   start     chay tac vu va cho app tra loi
param(
    [Parameter(Mandatory = $true)][ValidateSet('protect', 'stop', 'install', 'start', 'resume')][string]$Action,
    [int]$Port = 8005
)
$ErrorActionPreference = 'Stop'
$task = 'DkpsAudioDuPhong'
$rule = 'DKPS Audio du phong'
$dir = Split-Path -Parent $PSScriptRoot

function Find-Running($name, $needle) {
    Get-CimInstance Win32_Process -Filter "Name='$name'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
}

function Set-Access($path, [string[]]$grants) {
    & icacls.exe $path /inheritance:r /grant:r $grants | Out-Null
    if ($LASTEXITCODE) { throw "khong dat duoc quyen cho $path" }
}

try {
    if ($Action -eq 'protect') {
        # tac vu chay bang SYSTEM: ai sua duoc file o day la co quyen cao nhat tren may
        $data = Join-Path $dir 'data-local'
        New-Item -ItemType Directory -Force $data | Out-Null
        # *S-1-5-18 = SYSTEM, *S-1-5-32-544 = Administrators, *S-1-5-32-545 = Users
        Set-Access $dir @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)RX')
        Set-Access (Join-Path $dir '.env') @('*S-1-5-18:F', '*S-1-5-32-544:F')
        Set-Access $data @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F')
    }
    elseif ($Action -eq 'resume') {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Start-ScheduledTask -TaskName $task }
    }
    elseif ($Action -eq 'stop') {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
        # tat vong lap cua run.bat truoc, neu khong no mo lai node sau 10 giay
        $found = @(Find-Running 'cmd.exe' (Join-Path $dir 'run.bat')) +
                 @(Find-Running 'node.exe' (Join-Path $dir 'dist-local\server\main.js'))
        foreach ($p in $found) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
        # ban chay kieu khac (npm run local:start, thu muc khac) con giu cong thi ban moi khong len duoc: bao, khong tu tat
        for ($i = 0; $i -lt 10; $i++) {
            $held = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
            if (-not $held.Count) { break }
            Start-Sleep -Seconds 1
        }
        if ($held.Count) { throw "cong $Port van do tien trinh so $($held[0].OwningProcess) giu, hay tat no roi chay lai" }
    }
    elseif ($Action -eq 'install') {
        Remove-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue
        New-NetFirewallRule -DisplayName $rule -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port | Out-Null

        $run = New-ScheduledTaskAction -Execute "`"$(Join-Path $dir 'run.bat')`"" -Argument 'auto' -WorkingDirectory $dir
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $trigger.Delay = 'PT30S'          # cho mang san sang
        # mac dinh Task Scheduler tu dung tac vu sau 72 gio: phai tat gioi han nay
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable `
            -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        Register-ScheduledTask -TaskName $task -Action $run -Trigger $trigger -Settings $settings -Principal $principal `
            -Description 'Ban du phong Dang ky phat song Audio (run.bat auto)' -Force | Out-Null
    }
    else {
        Start-ScheduledTask -TaskName $task
        for ($i = 0; $i -lt 60; $i++) {
            try {
                if ((Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3).ok) { exit 0 }
            } catch {}
            Start-Sleep -Seconds 1
        }
        Write-Host '      [loi] App khong tra loi sau 60 giay. Xem logs\console.log'
        exit 1
    }
} catch {
    Write-Host "      [loi] $($_.Exception.Message)"
    exit 1
}
