# scripts/_probe_io_ts.ps1 - sample per-process I/O every N seconds and print a timestamped table (to correlate stalls with who is using the disk).
# ASCII only (Windows PowerShell 5.1 mis-reads BOM-less UTF-8 files).
# Usage: powershell -File scripts/_probe_io_ts.ps1 -Seconds 150 -Every 10 -Top 6
param([int]$Seconds = 120, [int]$Every = 10, [int]$Top = 6)
function Snap {
  $h = @{}
  Get-CimInstance Win32_Process | ForEach-Object { $h[[int]$_.ProcessId] = @($_.Name, [double]$_.ReadTransferCount, [double]$_.WriteTransferCount, [double]$_.ReadOperationCount, [double]$_.WriteOperationCount) }
  return $h
}
$t0 = Get-Date
$prev = Snap
while (((Get-Date) - $t0).TotalSeconds -lt $Seconds) {
  Start-Sleep -Seconds $Every
  $cur = Snap
  $rows = foreach ($k in $cur.Keys) {
    $p = $prev[$k]
    if ($p -and $cur[$k]) {
      $d = $cur[$k]
      [pscustomobject]@{ Name = $d[0]; Pid = $k; ReadKB = [math]::Round(($d[1] - $p[1]) / 1KB); WriteKB = [math]::Round(($d[2] - $p[2]) / 1KB); Reads = [int]($d[3] - $p[3]); Writes = [int]($d[4] - $p[4]) }
    }
  }
  $my = $rows | Where-Object { $_.Name -eq 'mysqld.exe' }
  $top = $rows | Sort-Object { $_.ReadKB + $_.WriteKB } -Descending | Select-Object -First $Top
  ('--- {0:HH:mm:ss}  (last {1}s)  mysqld: read {2}KB write {3}KB  writes {4}  | total sampled: read {5}KB write {6}KB' -f (Get-Date), $Every, ($my | Measure-Object ReadKB -Sum).Sum, ($my | Measure-Object WriteKB -Sum).Sum, ($my | Measure-Object Writes -Sum).Sum, ($rows | Measure-Object ReadKB -Sum).Sum, ($rows | Measure-Object WriteKB -Sum).Sum)
  $top | ForEach-Object { '      {0,-26} pid {1,-6} read {2,8}KB  write {3,8}KB  (wops {4,6}  rops {5,6})' -f $_.Name, $_.Pid, $_.ReadKB, $_.WriteKB, $_.Writes, $_.Reads }
  $prev = $cur
}
