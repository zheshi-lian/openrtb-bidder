# scripts/_q_svc2.ps1 — 只读：上次开机时间、my.ini 文件信息、会重启机器/服务的计划任务、当前数据库连接里的长查询
"当前时间: " + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
$os = Get-CimInstance Win32_OperatingSystem
"上次开机: " + $os.LastBootUpTime.ToString('yyyy-MM-dd HH:mm:ss')
$f = Get-Item 'D:\mysql\my.ini'
('my.ini: 修改于 {0}  大小 {1} 字节' -f $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'), $f.Length)
$b = [IO.File]::ReadAllBytes('D:\mysql\my.ini')
$latin = [Text.Encoding]::GetEncoding(28591)
$txt = $latin.GetString($b)
('my.ini 头 3 字节: {0:X2} {1:X2} {2:X2} | CRLF 数 {3} | LF 数 {4}' -f $b[0], $b[1], $b[2], ([regex]::Matches($txt, "`r`n")).Count, ([regex]::Matches($txt, "`n")).Count)
$i = $txt.IndexOf('log-error=')
'log-error 行的字节: ' + (($b[$i..($i + 23)] | ForEach-Object { $_.ToString('X2') }) -join ' ')
"--- 动作里含 重启/关机/mysql/redis/看门狗 的计划任务 ---"
Get-ScheduledTask | Where-Object { (($_.Actions | ForEach-Object { [string]$_.Execute + ' ' + [string]$_.Arguments }) -join ' ; ') -match 'shutdown|restart|reboot|mysqld|MySQL|redis|supervisor|start_stack|launch8080' } | ForEach-Object {
  $info = $_ | Get-ScheduledTaskInfo
  ('{0} | 状态={1} | 上次运行={2} | 下次={3} | {4}' -f $_.TaskName, $_.State, $info.LastRunTime, $info.NextRunTime, (($_.Actions | ForEach-Object { ([string]$_.Execute + ' ' + [string]$_.Arguments) }) -join ' ; '))
}
"--- 动作里含 shutdown 的全部任务（无论名字）---"
Get-ScheduledTask | Where-Object { (($_.Actions | ForEach-Object { [string]$_.Execute + ' ' + [string]$_.Arguments }) -join ' ; ') -match 'shutdown\.exe|Restart-Computer|Stop-Computer' } | ForEach-Object { $_.TaskName + ' | ' + $_.State }
