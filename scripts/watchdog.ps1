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
  $up8080 = $false; $up8081 = $false
  try { if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) { $up8080 = $true } } catch {}
  # 2026-10-28 修复盲区：此前只探活 8080，8081（媒体端）挂掉后无人拉起，
  # 且 8080 正常时 watchdog 根本不会触发 → 媒体端会一直缺失。这里一并纳入探活。
  try { if (Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue) { $up8081 = $true } } catch {}
  $up = ($up8080 -and $up8081)
  $missing = @(); if (-not $up8080) { $missing += '8080' }; if (-not $up8081) { $missing += '8081' }
  if (-not $up) {
    # 是否已有 server.js 正在拉起（避免重复启动产生双主）。
    # 2026-10-27 修复盲区：此前只要存在任何 server.js 进程就等待 —— 一个挂在其他端口的
    # 残留实例（如冒烟测试忘了杀的 8094）会让 8080 真挂时永远不重拉。现在只把
    # 【3 分钟内新起】的 server.js 视为"正在拉起"；更老的进程视为残留，不阻塞重启。
    $launching = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
      Where-Object { $_.CommandLine -like '*server.js*' -and $_.CreationDate -gt (Get-Date).AddMinutes(-3) }
    if (-not $launching) {
      Write-Host ("[watchdog $(Get-Date -Format 'HH:mm:ss')] 8080 down & no server.js -> restart stack")
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $stack
    } else {
      Write-Host ("[watchdog] 8080 down but server.js starting, wait...")
    }
  }
  Start-Sleep -Seconds 20
}
