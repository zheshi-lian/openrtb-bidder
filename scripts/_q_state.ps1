# scripts/_q_state.ps1 - read-only: service + mysqld processes (pid, start time, priority, memory), machine memory
$ErrorActionPreference = 'Continue'
$svcPid = (Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object -First 1).OwningProcess
$p = Get-Process -Id $svcPid
Write-Output ("service pid {0} start {1} priority {2} WS {3:N0}MB private {4:N0}MB" -f $p.Id, $p.StartTime.ToString('MM-dd HH:mm:ss'), $p.PriorityClass, ($p.WorkingSet64/1MB), ($p.PrivateMemorySize64/1MB))
foreach ($m in (Get-Process mysqld | Sort-Object StartTime)) {
  $cl = (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $m.Id)).CommandLine
  if ($cl.Length -gt 150) { $cl = $cl.Substring(0, 150) }
  Write-Output ("mysqld pid {0} start {1} priority {2} WS {3:N0}MB private {4:N0}MB  cmd: {5}" -f $m.Id, $m.StartTime.ToString('MM-dd HH:mm:ss'), $m.PriorityClass, ($m.WorkingSet64/1MB), ($m.PrivateMemorySize64/1MB), $cl)
}
$os = Get-CimInstance Win32_OperatingSystem
Write-Output ("machine: boot {0}  total {1:N1} GB  free {2:N1} GB" -f $os.LastBootUpTime.ToString('MM-dd HH:mm:ss'), ($os.TotalVisibleMemorySize/1MB), ($os.FreePhysicalMemory/1MB))
