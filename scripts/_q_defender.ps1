# scripts/_q_defender.ps1 - read-only: Windows Defender real-time status and exclusions (is the MySQL data dir scanned on every write?)
# ASCII only on purpose (Windows PowerShell 5.1 mis-reads BOM-less UTF-8 files).
$ErrorActionPreference = 'Continue'
'=== Defender status ==='
try {
  $s = Get-MpComputerStatus
  ('realtime={0} | engine={1} | sig={2} (updated {3}) | behaviorMonitor={4} | ioav={5} | onAccess={6}' -f $s.RealTimeProtectionEnabled, $s.AMEngineVersion, $s.AntivirusSignatureVersion, $s.AntivirusSignatureLastUpdated, $s.BehaviorMonitorEnabled, $s.IoavProtectionEnabled, $s.OnAccessProtectionEnabled)
} catch { 'Get-MpComputerStatus failed: ' + $_.Exception.Message }
try {
  $p = Get-MpPreference
  ('disableRealtime={0} | disableOnAccessScan={1} | disableBehavior={2} | disableIOAV={3}' -f $p.DisableRealtimeMonitoring, $p.DisableAccessScanning, $p.DisableBehaviorMonitoring, $p.DisableIOAVProtection)
  '--- excluded paths ---'; $p.ExclusionPath | ForEach-Object { '  ' + $_ }
  '--- excluded processes ---'; $p.ExclusionProcess | ForEach-Object { '  ' + $_ }
  '--- excluded extensions ---'; ($p.ExclusionExtension | Sort-Object) -join ', '
} catch { 'Get-MpPreference failed: ' + $_.Exception.Message }
'=== are MySQL paths covered by an exclusion? ==='
$paths = @('D:\mysql\Data', 'D:\mysql', 'C:\Program Files\MySQL\MySQL Server 26.7', 'D:\mysql\innodb_temp', 'D:\mysql\Uploads')
$ex = @($p.ExclusionPath)
foreach ($x in $paths) {
  $hit = $false
  foreach ($e in $ex) { if ($e) { $e2 = $e.TrimEnd('\'); if ($x -like ($e2 + '*') -or $x -like $e) { $hit = $true } } }
  $msg = 'NOT excluded (scanned on write)'
  if ($hit) { $msg = 'excluded' }
  ('  {0} => {1}' -f $x, $msg)
}
'=== security-related processes ==='
Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'MsMpEng|NisSrv|freebuff|SecurityHealth|Defender|HipsDaemon|360|QQPC|kxetray|ZhuDongFangYu|SentinelAgent|CrowdStrike|Trend|McShield|avp\.exe|ekrn' } | Group-Object Name | ForEach-Object { ('  {0} x{1}' -f $_.Name, $_.Count) }
'=== registered antivirus products ==='
try { Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { ('  {0} | state=0x{1:X} | {2}' -f $_.displayName, $_.productState, $_.pathToSignedProductExe) } } catch { '  query failed: ' + $_.Exception.Message }
