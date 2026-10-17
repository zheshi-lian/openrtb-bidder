@echo off
chcp 65001 >nul
REM ============================================================
REM  模型漂移巡检计划任务（重新）注册 / 更新
REM
REM  作用：每天 04:10 跑一次影子流量回放（用【真实】click/conv 标签评估在线预估的 AUC），
REM        低于门槛即以非零退出码结束（任务历史里可直接看到失败），明细落到 logs\shadow_result.json。
REM
REM  两条路互为兜底：
REM    ① 服务内调度：start_stack.ps1 里 SHADOW_DRIFT=1 → 每日 04:10，结果进 alerts 表
REM       + ALERT_WEBHOOK 机器人 + SSE 推给看板，可用 POST /api/ml/shadow-drift 手动触发
REM    ② 本计划任务：外部 CLI，即使服务没开 SHADOW_DRIFT 也能独立跑出 JSON 明细与退出码
REM
REM  注意：本文件刻意只传【相对路径】给 node —— 中文绝对路径在 schtasks 命令行里会被 GBK 拆坏。
REM
REM  用法：右键「以管理员身份运行」本文件（重跑用 /F 覆盖旧任务，幂等）
REM  手动触发：schtasks /Run /TN "ADX_ShadowDrift"
REM  查看日志：type logs\shadow_drift.log
REM ============================================================
set "ROOT=%~dp0"
set "TASK=ADX_ShadowDrift"
set "NODE=C:\Program Files\nodejs\node.exe"
set "LOGDIR=%ROOT%logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"

set "CMD=cmd /c cd /d "%ROOT%" ^&^& chcp 65001 ^>nul ^&^& "%NODE%" shadow_traffic.js --replay ../ml-pipeline/sample/reallog_sample.csv --offset 20000 --limit 1000 --gate-auc 0.60 --out logs/shadow_result.json ^>^> "%LOGDIR%shadow_drift.log" 2^>^&^1"

echo [*] 正在注册/更新模型漂移巡检任务：%TASK%
echo     -^> 触发: DAILY 04:10
echo     -^> 命令: node shadow_traffic.js --replay ... --gate-auc 0.60
echo     -^> 日志: %LOGDIR%shadow_drift.log

schtasks /Create /TN "%TASK%" /TR "%CMD%" /SC DAILY /ST 04:10 /RU "SYSTEM" /RL HIGHEST /F
if "%ERRORLEVEL%"=="0" (
  echo [OK] 已注册/更新任务 %TASK%。
) else (
  echo [ERR] 注册失败（错误码 %ERRORLEVEL%）。请确认以「管理员身份」运行本文件。
)
echo.
echo 手动验证：schtasks /Query /TN "%TASK%"
echo 手动触发：schtasks /Run /TN "%TASK%"
pause
