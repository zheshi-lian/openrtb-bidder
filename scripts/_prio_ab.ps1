# scripts/_prio_ab.ps1 - A/B: commit stall rate of mysqld at Normal vs AboveNormal priority class (runtime attribute only,
# nothing persisted, mysqld is not restarted). Each leg runs scripts/_probe_commit_corr.js and prints its summary line.
# usage: powershell -File scripts/_prio_ab.ps1 [legs=4] [secondsPerLeg=40]
param([int]$legs = 4, [int]$secPerLeg = 40)
$ErrorActionPreference = 'Stop'
$db = Get-Process mysqld | Sort-Object WorkingSet64 -Descending | Select-Object -First 1
$svc = Get-Process -Id (Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object -First 1).OwningProcess
Write-Output ("mysqld pid " + $db.Id + " start " + $db.PriorityClass + " ; service pid " + $svc.Id + " " + $svc.PriorityClass)
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
for ($i = 0; $i -lt $legs; $i++) {
  $want = if ($i % 2 -eq 0) { 'Normal' } else { 'AboveNormal' }
  if ($db.PriorityClass.ToString() -ne $want) { $db.PriorityClass = $want }
  Start-Sleep -Seconds 2
  $load1 = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  $out = & node (Join-Path $PSScriptRoot '_probe_commit_corr.js') $secPerLeg 200 8 2>&1 | Select-Object -First 1
  Write-Output ("leg " + ($i + 1) + "  mysqld=" + $db.PriorityClass + "  " + $out + "   [machine CPU load ~" + $load1 + "%]")
}
$db.PriorityClass = 'Normal'
Write-Output ("restored: mysqld=" + $db.PriorityClass)
