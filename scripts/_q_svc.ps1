# scripts/_q_svc.ps1 — 只读：MySQL 是怎么跑的（服务名/启动命令/运行账号/状态）、当前 shell 是否管理员权限、相关进程
"=== 名字含 mysql/redis 的服务 ==="
Get-CimInstance Win32_Service | Where-Object { $_.Name -match 'mysql|redis' -or $_.PathName -match 'mysqld|redis' } |
  ForEach-Object { '{0} | 状态={1} | 启动={2} | 运行账号={3} | {4}' -f $_.Name, $_.State, $_.StartMode, $_.StartName, $_.PathName }
"=== mysqld / redis 进程 ==="
Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'mysqld|redis' } |
  ForEach-Object { 'pid={0} {1} 启动于 {2:yyyy-MM-dd HH:mm:ss} | {3}' -f $_.ProcessId, $_.Name, $_.CreationDate, ([string]$_.CommandLine -replace '\s+', ' ') }
"=== 当前 shell 权限 ==="
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$pr = New-Object Security.Principal.WindowsPrincipal($id)
'用户={0} | 管理员提升={1}' -f $id.Name, $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
whoami /groups | Select-String 'S-1-16-'
"=== 物理盘 ==="
Get-PhysicalDisk | ForEach-Object { '{0} | {1} | {2} GB | 总线={3} | 介质={4}' -f $_.DeviceId, $_.FriendlyName, [math]::Round($_.Size / 1GB), $_.BusType, $_.MediaType }
Get-Disk | ForEach-Object { '磁盘{0} 号={1} | 分区样式={2} | {3}' -f $_.Number, $_.FriendlyName, $_.PartitionStyle, ($_.Location -replace '\s+', ' ') }
