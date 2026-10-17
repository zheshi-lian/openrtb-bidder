# ============================================================
#  set-profile.ps1 —— 把当前 shell / 即将启动的服务切到指定档位
#  档位定义见 deploy/env_profiles.js（唯一事实源，本脚本只读它，不重复定义开关）
#
#  用法（必须在 openrtb-bidder 目录下执行，且用 . 方式点入以写入当前 shell）：
#    . .\deploy\set-profile.ps1 -Profile staging
#    . .\deploy\set-profile.ps1 -Profile prod -Restart
#    . .\deploy\set-profile.ps1 -Profile staging -ApplyPlatformMode -AdminUser admin -AdminPass xxx -Restart
# ============================================================
param(
  [ValidateSet('local', 'staging', 'prod')]
  [string]$Profile = 'staging',
  [switch]$Restart,
  [switch]$ApplyPlatformMode,
  [string]$AdminUser = 'admin',
  [string]$AdminPass = '',
  [string]$BaseUrl = 'http://127.0.0.1:8080'
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Definition)
Set-Location $root
$NODE = 'C:\Program Files\nodejs\node.exe'

Write-Host "=== 切换到档位：$Profile ==="

# 1) 从唯一事实源取该档位环境变量（排除元字段）
$raw = & $NODE (Join-Path $root 'deploy/env_profiles.js') $Profile 2>$null
if (-not $raw) { Write-Host '  [FAIL] deploy/env_profiles.js 未返回任何变量'; return }
foreach ($line in $raw) {
  if ($line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') { continue }
  $k = $Matches[1]; $v = $Matches[2].Trim()
  Set-Item -Path ("Env:" + $k) -Value $v
  Write-Host ("  env {0} = {1}" -f $k, $v)
}

# 2) 可选：把平台模式写进 DB（system_config.platform_mode）
if ($ApplyPlatformMode) {
  if (-not $AdminPass) { Write-Host '  [skip] 未给 -AdminPass，跳过平台模式切换' }
  else {
    $mode = if ($Profile -eq 'local') { 'test' } else { 'production' }
    try {
      $body = @{ mode = $mode; password = $AdminPass } | ConvertTo-Json
      $r = Invoke-RestMethod -Uri ($BaseUrl + '/api/platform/mode') -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 10
      Write-Host ("  platform_mode -> " + $mode + " : " + (ConvertTo-Json $r -Compress))
    } catch {
      Write-Host ("  [warn] 平台模式切换失败：" + $_.Exception.Message)
    }
  }
}

# 3) 可选：重启主服务（改了开关必须重启才生效）
if ($Restart) {
  Write-Host '  [restart] 停止 8080 占用进程 ...'
  try {
    $conns = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
      $pid8080 = $c.OwningProcess
      if ($pid8080 -and $pid8080 -ne $PID) {
        try { Stop-Process -Id $pid8080 -Force -ErrorAction Stop; Write-Host ("    killed PID=" + $pid8080) } catch {}
      }
    }
  } catch {}
  Start-Sleep -Seconds 2
  & $NODE '--check' 'server.js' | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Host '  [FAIL] server.js 语法检查未通过，不启动'; return }
  $log = Join-Path $root 'server_staging.log'
  $err = Join-Path $root 'server_staging.err'
  $p = Start-Process -FilePath $NODE -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden `
       -RedirectStandardOutput $log -RedirectStandardError $err -PassThru
  Write-Host ("  [start] server.js PID=" + $p.Id + "  日志=" + $log)
  Start-Sleep -Seconds 6
}

# 4) 回读校验：sim 座席是否真的关了、参拍方有哪些
try {
  $d = Invoke-RestMethod -Uri ($BaseUrl + '/api/dsp/active') -TimeoutSec 8
  Write-Host ("  参拍方 count=" + $d.count + " real=" + $d.real_count + " sim座席数=" + $d.external_simulated_count + " sim开关=" + $d.external_sim_enabled)
  $e = Invoke-RestMethod -Uri ($BaseUrl + '/api/env') -TimeoutSec 8
  Write-Host ("  platform_mode=" + $e.platform_mode + "  is_prod=" + $e.is_prod + "  ecpm_prime_rank=" + $e.ecpm_prime_rank)
  if ($Profile -ne 'local' -and $d.external_simulated_count -gt 0) {
    Write-Host '  [WARN] 本档位不允许 sim 参拍，但仍有 sim 座席 —— 检查 ENABLE_EXTERNAL_DSP_SIM 与进程是否已重启'
  }
} catch { Write-Host ('  [warn] 回读校验失败：' + $_.Exception.Message) }
Write-Host '=== DONE ==='
