#!/usr/bin/env node
'use strict';
/**
 * verify_boot_freshness.js —— 开机启动链路护栏（2026-11-12）
 * ============================================================================
 * 用户问「为什么总是切回到旧模块，把每次电脑重启切到最新版本」。
 * 实测根因（不是代码回退，是启动权与幂等设计）：
 *   ① 三条开机链路并存：ADX_Stack_AutoStart / ADX_Watchdog → start_stack.ps1；
 *      dellai8080svc → supervisor8080.ps1（在仓库【上一级目录】）。
 *   ② supervisor 会按进程名杀光 server.js 再【用自己那套旧 env】直接 Start-Process
 *      （ENABLE_DEMO_ACCOUNTS=1 vs 0、NEURAL_MODEL 绝对路径、缺 LLM_HOT_PATH /
 *      ALERT_WEBHOOK / DB_* 注入）→ 开机后生产档位静默漂移。
 *   ③ start_stack.ps1 原本纯幂等（端口在听就 skip），watchdog 只探活不比对源码
 *      → 改了 .js 进程仍加载旧模块，且永远不会被刷新。
 * 实测证据：8080 PID 启动于 16:42，model_baseline.js 修改于 20:43。
 *
 * 修复后的不变量（本护栏逐条盯住，防止下次「顺手改回去」）：
 *   · 唯一启动权威 = start_stack.ps1；supervisor / watchdog 都只能转调它
 *   · 每次启动算源码指纹，与 runtime/build_state.json 比对；不一致按 8080 OwningProcess
 *     精确重启（绝不按进程名杀，避免误伤 8081 media / 8442 sites）
 *   · 指纹只在 health 通过后才落盘（启动失败不许留「已是最新」假记录）
 *   · 单实例门禁，避免三条链路并发重启互杀
 *   · 纯静态只读：不执行 ps1、不重启服务、不写任何文件
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let P = 0, F = 0;
const ok = (name, cond, detail) => {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
};
const read = rel => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return ''; } };
// supervisor 不在 bidder 仓库内，而是开机任务直接指向的上一级文件
const SUPERVISOR = path.resolve(ROOT, '..', 'supervisor8080.ps1');
const sup = (() => { try { return fs.readFileSync(SUPERVISOR, 'utf8'); } catch (e) { return ''; } })();
const stack = read('start_stack.ps1');
const wd = read('scripts/watchdog.ps1');
// 注释里会引用「旧写法」作为反面教材，直接全文匹配会误报；断言只看可执行行。
const strip = s => s.split(/\r?\n/).filter(l => !/^\s*#/.test(l)).join('\n');
const supCode = strip(sup), stackCode = strip(stack), wdCode = strip(wd);

console.log('=== 开机启动链路 / 源码新鲜度护栏 ===');

// A. 唯一启动权威
ok('A1 supervisor 文件在位（开机任务 dellai8080svc 指向它）', sup.length > 0, SUPERVISOR);
ok('A2 supervisor 不再自己 Start-Process node server.js',
  !/Start-Process[\s\S]{0,160}server\.js/.test(supCode));
ok('A3 supervisor 不再按进程名批量杀 server.js',
  !/Stop-Process\s+-Id\s+\$_\.ProcessId/.test(supCode));
ok('A4 supervisor 转调唯一权威 start_stack.ps1',
  /Join-Path\s+\$dir\s+'start_stack\.ps1'/.test(supCode)
  && /powershell\.exe[\s\S]{0,120}-File\s+\$stack/.test(supCode));
ok('A5 watchdog 也是转调同一脚本',
  /\$stack\s*=\s*Join-Path\s+\$proj\s+'start_stack\.ps1'/.test(wdCode)
  && /-File\s+\$stack/.test(wdCode));

// B. 源码指纹与强制刷新
ok('B1 计算源码指纹并排除测试/前端/备份目录',
  /function Get-SourceState/.test(stack)
  && /Filter '\*\.js' -Recurse/.test(stack)
  && /node_modules\|public\|sites\|_archive/.test(stack));
ok('B2 权重 / 启动配置也纳入指纹',
  /models\\production\.esmm\.json/.test(stack) && /'\.env'/.test(stack));
ok('B3 与上次成功启动记录比对',
  /runtime\\build_state\.json/.test(stack)
  && /fingerprint -ne \$st\.fingerprint/.test(stack));
ok('B4 进程启动时间早于最新源码 mtime 也判陈旧',
  /\$st\.newest -gt \$proc\.StartTime/.test(stack));
ok('B5 只按 8080 OwningProcess 精确重启，且确认命令行是 server.js',
  /LocalPort 8080 -State Listen/.test(stack)
  && /\$ci\.CommandLine -match '\(\^\|\[\\s\\\\\/\]\)server\\\.js\(\\s\|\$\)'/.test(stack)
  && /Stop-Process -Id \$owner -Force/.test(stack)
  && !/Get-CimInstance[\s\S]{0,200}Stop-Process -Id \$_\.ProcessId/.test(stack));
ok('B6 指纹只在 health 通过后才落盘',
  /if \(\$ok8080 -and \$sourceState\)/.test(stack)
  && /build_state\.json/.test(stack)
  && /build_state recorded/.test(stack));
ok('B7 单实例门禁避免并发互杀',
  /another instance already running, exit/.test(stack)
  && /start_stack\\\.ps1/.test(stack));
ok('B8 启动脚本仍是 PowerShell 5.1 兼容语法（无 7 的赋值 if/三元）',
  !/\$env:\w+\s*=\s*if\s*\(/.test(stackCode));

// C. 纪律：不做运行中自动重启，避免打断竞价
ok('C1 只在脚本被调用时判定，不引入常驻文件监听',
  !/FileSystemWatcher/.test(stack) && !/Register-ObjectEvent/.test(stack));
ok('C2 刷新逻辑有明确注释说明边界',
  /不在服务运行期自动重启/.test(stack));

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
