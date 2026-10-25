$procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'"
foreach ($p in $procs) {
  $cl = $p.CommandLine
  if ($cl -like '*server.js*') { $role = 'MAIN' }
  elseif ($cl -like '*media-server*') { $role = 'MEDIA' }
  elseif ($cl -like '*family*') { $role = 'FAMILY' }
  else { $role = 'other' }
  Write-Output ("{0,-7} PID={1,-8} {2}" -f $role, $p.ProcessId, $cl.Substring(0, [Math]::Min(120, $cl.Length)))
}
$wd = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*watchdog*' }
foreach ($w in $wd) { Write-Output ("WATCHDOG PID={0} {1}" -f $w.ProcessId, $w.CommandLine) }
if (-not $wd) { Write-Output 'WATCHDOG none' }
# 8080 监听归属
$conn = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
if ($conn) { Write-Output ("LISTEN8080 PID=" + ($conn.OwningProcess -join ',')) } else { Write-Output 'LISTEN8080 none' }
