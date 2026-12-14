# scripts/_mysql_restart.ps1 - restart the Windows service MySQL267 so that my.ini changes take effect, with timing.
# ASCII only on purpose: Windows PowerShell 5.1 reads a BOM-less file as ANSI and non-ASCII text breaks string literals.
# Stop -> Start only, never kills a process. If stop or start fails it stops here and reports the state.
$ErrorActionPreference = 'Continue'
$name = 'MySQL267'
$t0 = Get-Date
$s = Get-Service $name
('state before: {0}' -f $s.Status)
if ($s.Status -ne 'Running') { 'service is not running, abort'; exit 2 }
try {
  Stop-Service -Name $name
  $s.WaitForStatus('Stopped', '00:03:00')
} catch { ('stop failed: ' + $_.Exception.Message); ('state now: ' + (Get-Service $name).Status); exit 3 }
('stopped after {0:N1}s' -f ((Get-Date) - $t0).TotalSeconds)
try {
  Start-Service -Name $name
  $s.WaitForStatus('Running', '00:03:00')
} catch { ('start failed: ' + $_.Exception.Message); ('state now: ' + (Get-Service $name).Status); exit 4 }
('running again, stop+start took {0:N1}s' -f ((Get-Date) - $t0).TotalSeconds)
$p = Get-CimInstance Win32_Process -Filter "Name='mysqld.exe'" | Sort-Object CreationDate -Descending | Select-Object -First 1
('new mysqld pid={0} started {1:HH:mm:ss}' -f $p.ProcessId, $p.CreationDate)
