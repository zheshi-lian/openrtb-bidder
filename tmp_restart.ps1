$ErrorActionPreference = 'SilentlyContinue'
function Get-8080 { $c = Get-NetTCPConnection -LocalPort 8080 -State Listen; if ($c) { return $c.OwningProcess } return 0 }
$before = Get-8080
Write-Host ("before: 8080 owner PID=" + $before)
if ($before) { Stop-Process -Id $before -Force; Write-Host ("killed PID " + $before) }
$free = $false
for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 500; if (-not (Get-8080)) { $free = $true; Write-Host ("port free after ~" + [math]::Round($i*0.5,1) + "s"); break } }
if (-not $free) { Write-Host "WARN port still held after 15s" }
$up = $false
for ($i = 0; $i -lt 45; $i++) { Start-Sleep -Seconds 1; $p = Get-8080; if ($p) { $up = $true; Write-Host ("8080 back via watchdog, owner PID=" + $p + " after ~" + $i + "s"); break } }
if (-not $up) {
  Write-Host "watchdog did not restore in 45s -> running start_stack.ps1"
  & powershell -NoProfile -ExecutionPolicy Bypass -File start_stack.ps1
  for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Seconds 1; $p = Get-8080; if ($p) { $up = $true; Write-Host ("8080 back via start_stack, owner PID=" + $p); break } }
}
Write-Host ("FINAL: 8080 " + $(if (Get-8080) { "UP PID=" + (Get-8080) } else { "DOWN" }))
