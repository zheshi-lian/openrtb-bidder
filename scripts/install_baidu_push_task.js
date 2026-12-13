#!/usr/bin/env node
/**
 * 安装/重装计划任务「dellai_baidu_push_daily」
 *
 * 任务内容：每天 00:20 以 SYSTEM 身份运行
 *   node scripts/submit_search.js --baidu-only
 * 百度日配额零点重置，凌晨推完，白天就能核对（控制台报警页的 baidu_push 一行 / logs/submit_search.log）。
 *
 * 用法：
 *   node scripts/install_baidu_push_task.js          # 安装或覆盖（需要管理员权限）
 *   node scripts/install_baidu_push_task.js --run    # 安装后立即触发一次，用来验证任务真的能跑
 * 卸载：schtasks /Delete /TN dellai_baidu_push_daily /F
 *
 * 路径里的反斜杠一律用字符码拼接：Windows 路径经命令行/模板转义传递会被吃掉
 * （12-13 实际踩过：C:\Program Files\nodejs 被存成了带换行的坏路径，任务一跑就「找不到文件」）。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TASK_NAME = 'dellai_baidu_push_daily';
const RUN_AT = '00:20:00';
const NL = String.fromCharCode(10);

const nodeExe = process.execPath;
const root = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'submit_search.js');

if (!fs.existsSync(script)) {
  console.error('找不到推送脚本：' + JSON.stringify(script));
  process.exit(1);
}

// schtasks 的输出是系统代码页（简体中文机器为 GBK），直接按 UTF-8 解码会乱码
function schtasks(args) {
  const buf = execFileSync('schtasks', args);
  try { return new TextDecoder('gbk').decode(buf); } catch (e) { return buf.toString('utf8'); }
}

// 首次触发时间取「明天」，避免安装当天已过点时被当成漏执行而立刻补跑
function tomorrow() {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

const lines = [
  '<?xml version="1.0" encoding="UTF-16"?>',
  '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
  '  <RegistrationInfo>',
  '    <Description>dellai 搜索收录每日推送：只推百度（日配额内未推过的 URL），结果写入控制台报警页与 logs/submit_search.log</Description>',
  '  </RegistrationInfo>',
  '  <Triggers>',
  '    <CalendarTrigger>',
  '      <StartBoundary>' + tomorrow() + 'T' + RUN_AT + '</StartBoundary>',
  '      <Enabled>true</Enabled>',
  '      <ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>',
  '    </CalendarTrigger>',
  '  </Triggers>',
  '  <Principals>',
  '    <Principal id="Author">',
  '      <UserId>S-1-5-18</UserId>',
  '      <RunLevel>HighestAvailable</RunLevel>',
  '    </Principal>',
  '  </Principals>',
  '  <Settings>',
  '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
  '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
  '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
  '    <AllowHardTerminate>true</AllowHardTerminate>',
  '    <StartWhenAvailable>true</StartWhenAvailable>',
  '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
  '    <Enabled>true</Enabled>',
  '    <Hidden>false</Hidden>',
  '    <WakeToRun>false</WakeToRun>',
  '    <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>',
  '    <Priority>7</Priority>',
  '  </Settings>',
  '  <Actions Context="Author">',
  '    <Exec>',
  '      <Command>' + nodeExe + '</Command>',
  '      <Arguments>"' + script + '" --baidu-only</Arguments>',
  '      <WorkingDirectory>' + root + '</WorkingDirectory>',
  '    </Exec>',
  '  </Actions>',
  '</Task>',
  ''
];

const xmlPath = path.join(os.tmpdir(), 'dellai_baidu_push_task.xml');
fs.writeFileSync(xmlPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(lines.join(NL), 'utf16le')]));

try {
  process.stdout.write(schtasks(['/Create', '/TN', TASK_NAME, '/XML', xmlPath, '/F']));
} catch (e) {
  console.error('安装失败（需要管理员权限）：' + ((e.stdout && e.stdout.toString()) || e.message));
  process.exit(1);
}

console.log('已安装计划任务 ' + TASK_NAME + '：每天 ' + RUN_AT + ' 运行 submit_search.js --baidu-only');
console.log('核对方法：');
console.log('  1) 控制台「报警」页看 kind=baidu_push 的行（成功=info，失败=warn）');
console.log('  2) 或看 logs/submit_search.log 最后几行');
if (process.argv.includes('--run')) {
  process.stdout.write(schtasks(['/Run', '/TN', TASK_NAME]));
  console.log('已触发一次立即运行，几秒后看 logs/submit_search.log 最后几行');
}
