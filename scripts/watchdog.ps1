# ============================================================
#  zhuque ADX —— 外层看门狗（兜底 server.js 主进程崩溃）
#  每 20s 探活 :8080；若端口掉且本地没有 server.js 进程在拉起，则重跑 start_stack.ps1
#  （start_stack 幂等：已监听的端口会跳过，仅补起缺失的 server.js）。
#  由 ScheduledTask "ADX_Watchdog" 在 SYSTEM 下常驻运行。
# ============================================================
$root = Split-Path -Parent $MyInvocation.MyCommand.Definition          # scripts/
$proj = Split-Path -Parent $root
$stack = Join-Path $proj 'start_stack.ps1'

# 避免重复实例：重复部署/重启 start_stack 时可能再拉起一个看门狗，需去重
$others = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*watchdog.ps1*' -and $_.ProcessId -ne $PID }
if ($others) { Write-Host '[watchdog] another instance already running, exit'; exit 0 }

while ($true) {
  $up8080 = $false; $up8081 = $false; $up8442 = $false
  try { if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) { $up8080 = $true } } catch {}
  # 2026-10-28 修复盲区：此前只探活 8080，8081（媒体端）挂掉后无人拉起，
  # 且 8080 正常时 watchdog 根本不会触发 → 媒体端会一直缺失。这里一并纳入探活。
  try { if (Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue) { $up8081 = $true } } catch {}
  # 2026-10-30 R6：8442（Sites 子应用）纳入探活——掉线同样重跑 start_stack（幂等补起）。
  try { if (Get-NetTCPConnection -LocalPort 8442 -State Listen -ErrorAction SilentlyContinue) { $up8442 = $true } } catch {}
  $up = ($up8080 -and $up8081)
  $missing = @(); if (-not $up8080) { $missing += '8080' }; if (-not $up8081) { $missing += '8081' }
  # 8442 只告警不触发整栈重启：它挂了单独补起即可（start_stack 幂等会跳过已健康的 8080/8081）
  if (-not $up8442) {
    $nextProc = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match 'next.*start' -and $_.CreationDate -gt (Get-Date).AddMinutes(-3) })
    if ($nextProc.Count -eq 0) {
      Write-Host ("[watchdog $(Get-Date -Format 'HH:mm:ss')] 8442(sites) down -> rerun start_stack (幂等补起)")
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $stack
    }
  }
  if (-not $up) {
    # 按【缺失的服务分别】判重（2026-10-28 修正两处缺陷）：
    #  1) 此前统一用 -like '*server.js*'：8080 刚重启过（进程落在 3 分钟窗口内）就会被判定为
    #     "正在拉起" → 8081 缺失时被一直阻塞，永远等不到补起（实测 90s+ 不恢复）。
    #  2) -like 不区分大小写，'*server.js*' 会误匹配 appServer.js（媒体端），判重对象混淆。
    # 现改为：哪个端口缺失就看对应脚本的进程，并用「分隔符/行首 + 文件名 + 分隔符或行尾」精确匹配。
    $waiting = @()
    if (-not $up8080) {
      $l = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
             Where-Object { $_.CommandLine -and ($_.CommandLine -match '(^|[\s\\/])server\.js(\s|$)') -and $_.CreationDate -gt (Get-Date).AddMinutes(-3) })
      if ($l.Count -gt 0) { $waiting += '8080(starting)' }
    }
    if (-not $up8081) {
      $l = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
             Where-Object { $_.CommandLine -and ($_.CommandLine -match '(^|[\s\\/])appServer\.js(\s|$)') -and $_.CreationDate -gt (Get-Date).AddMinutes(-3) })
      if ($l.Count -gt 0) { $waiting += '8081(starting)' }
    }
    if ($waiting.Count -gt 0) {
      Write-Host ("[watchdog $(Get-Date -Format 'HH:mm:ss')] " + ($missing -join ',') + " down，但 " + ($waiting -join ',') + " 正在拉起 -> wait")
    } else {
      Write-Host ("[watchdog $(Get-Date -Format 'HH:mm:ss')] " + ($missing -join ',') + " down & 无进程在拉起 -> restart stack")
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $stack
    }
  }
  Start-Sleep -Seconds 20
}
