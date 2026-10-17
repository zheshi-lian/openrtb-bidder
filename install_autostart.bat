@echo off
chcp 65001 >nul
REM ============================================================
REM  开机自启计划任务（重新）注册 / 更新
REM
REM  作用：把 stack 启动脚本注册为 Windows 计划任务 "ADX_Stack_AutoStart"，
REM        触发条件 ONSTART + SYSTEM 账户，无需登录即拉起：
REM          MySQL267 / redisadx / Cloudflared 服务
REM          + node server.js (8080，已由 start_stack.ps1 启动)
REM          + media-server (8081)
REM          + 外层看门狗 watchdog.ps1
REM
REM  用法：右键「以管理员身份运行」本文件即可（重跑会用 /F 覆盖旧任务，幂等）。
REM  注意：server.js 已取代被删除的 cluster.js；若旧任务曾指向 cluster.js，
REM        本文件会一并把它纠正为 start_stack.ps1（同环境、同入口）。
REM ============================================================
set "ROOT=%~dp0"
set "TASK=ADX_Stack_AutoStart"
set "PS=%ROOT%start_stack.ps1"
set "PWSH=C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
set "CMD=%PWSH% -NoProfile -ExecutionPolicy Bypass -File \"%PS%\""

echo [*] 正在注册/更新开机自启任务：%TASK%
echo     -> 触发: ONSTART (SYSTEM, 无需登录)
echo     -> 命令: %CMD%

schtasks /Create /TN "%TASK%" /TR "%CMD%" /SC ONSTART /RU "SYSTEM" /RL HIGHEST /DELAY 0000:30 /F
if "%ERRORLEVEL%"=="0" (
  echo [OK] 已注册/更新任务 %TASK%。重启后将在登录前自动拉起 ADX 全栈。
) else (
  echo [ERR] 注册失败（错误码 %ERRORLEVEL%）。
  echo       请确认以「管理员身份」运行本文件，且系统版本支持 schtasks /Create。
)

REM ── 看门狗独立成任务：常驻兜底 8080 主服务崩溃（与全栈启动任务解耦，
REM    即使全栈任务进程退出，看门狗仍由本任务保持运行；其脚本内含重复实例去重）。
set "WD=ADX_Watchdog"
set "WDCMD=%PWSH% -NoProfile -ExecutionPolicy Bypass -File \"%ROOT%scripts\watchdog.ps1\""
schtasks /Create /TN "%WD%" /TR "%WDCMD%" /SC ONSTART /RU "SYSTEM" /RL HIGHEST /DELAY 0001:00 /F
if "%ERRORLEVEL%"=="0" (
  echo [OK] 已注册/更新看门狗任务 %WD%（崩溃自动拉起 8080）。
) else (
  echo [ERR] 看门狗注册失败（错误码 %ERRORLEVEL%）。
)
echo.
echo 手动验证：schtasks /Query /TN "%TASK%"
echo 手动验证：schtasks /Query /TN "%WD%"
pause
