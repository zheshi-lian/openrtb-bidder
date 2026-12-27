# scripts/_probe_faults_sampler.ps1 - read-only sampler used by scripts/_probe_stall.js (keep this file ASCII-only)
# The OS performance counters (Memory / Process) are not available on this machine, so the numbers are taken straight
# from the system interfaces instead: GlobalMemoryStatusEx (available RAM), GetProcessMemoryInfo (per-process cumulative
# page faults and working set), GetProcessTimes (per-process CPU time) - for the service on 8080 and for mysqld.
# Every loop prints one CSV line:
#   utc-ms, available MB, service page faults, service working set bytes, mysqld page faults, mysqld working set bytes,
#   service kernel time, service user time, mysqld kernel time, mysqld user time   (CPU times in 100 ns units)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MemProbe {
  [StructLayout(LayoutKind.Sequential)]
  public struct MEMORYSTATUSEX { public uint dwLength; public uint dwMemoryLoad; public ulong ullTotalPhys; public ulong ullAvailPhys; public ulong ullTotalPageFile; public ulong ullAvailPageFile; public ulong ullTotalVirtual; public ulong ullAvailVirtual; public ulong ullAvailExtendedVirtual; }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_MEMORY_COUNTERS { public uint cb; public uint PageFaultCount; public UIntPtr PeakWorkingSetSize; public UIntPtr WorkingSetSize; public UIntPtr QuotaPeakPagedPoolUsage; public UIntPtr QuotaPagedPoolUsage; public UIntPtr QuotaPeakNonPagedPoolUsage; public UIntPtr QuotaNonPagedPoolUsage; public UIntPtr PagefileUsage; public UIntPtr PeakPagefileUsage; }
  [StructLayout(LayoutKind.Sequential)]
  public struct FILET { public uint Lo; public uint Hi; }
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetProcessTimes(IntPtr h, out FILET cre, out FILET exit, out FILET kernel, out FILET user);
  [DllImport("psapi.dll", SetLastError = true)] public static extern bool GetProcessMemoryInfo(IntPtr hProcess, out PROCESS_MEMORY_COUNTERS pmem, int cb);
}
"@
$svc = (Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object -First 1).OwningProcess
$db = (Get-Process mysqld | Sort-Object WorkingSet64 -Descending | Select-Object -First 1).Id
$hSvc = [MemProbe]::OpenProcess(0x0410, $false, $svc)
$hDb = [MemProbe]::OpenProcess(0x0410, $false, $db)
$ms = New-Object MemProbe+MEMORYSTATUSEX
$ms.dwLength = [Runtime.InteropServices.Marshal]::SizeOf($ms)
$size = [Runtime.InteropServices.Marshal]::SizeOf([Type][MemProbe+PROCESS_MEMORY_COUNTERS])
function ToHundredNs($f) { return ([uint64]$f.Lo + ([uint64]$f.Hi -shl 32)) }
Write-Output ("# svc=" + $svc + " db=" + $db)
while ($true) {
  [void][MemProbe]::GlobalMemoryStatusEx([ref]$ms)
  $a = New-Object MemProbe+PROCESS_MEMORY_COUNTERS
  $b = New-Object MemProbe+PROCESS_MEMORY_COUNTERS
  [void][MemProbe]::GetProcessMemoryInfo($hSvc, [ref]$a, $size)
  [void][MemProbe]::GetProcessMemoryInfo($hDb, [ref]$b, $size)
  $c1 = New-Object MemProbe+FILET; $e1 = New-Object MemProbe+FILET; $k1 = New-Object MemProbe+FILET; $u1 = New-Object MemProbe+FILET
  $c2 = New-Object MemProbe+FILET; $e2 = New-Object MemProbe+FILET; $k2 = New-Object MemProbe+FILET; $u2 = New-Object MemProbe+FILET
  [void][MemProbe]::GetProcessTimes($hSvc, [ref]$c1, [ref]$e1, [ref]$k1, [ref]$u1)
  [void][MemProbe]::GetProcessTimes($hDb, [ref]$c2, [ref]$e2, [ref]$k2, [ref]$u2)
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Write-Output ("{0},{1},{2},{3},{4},{5},{6},{7},{8},{9}" -f $ts, [math]::Round($ms.ullAvailPhys / 1MB, 1), $a.PageFaultCount, $a.WorkingSetSize, $b.PageFaultCount, $b.WorkingSetSize, (ToHundredNs $k1), (ToHundredNs $u1), (ToHundredNs $k2), (ToHundredNs $u2))
  Start-Sleep -Milliseconds 40
}
