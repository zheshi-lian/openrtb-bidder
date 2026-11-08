'use strict';
// 回归：bid_win_log 是 23 列的固定 schema。任何 enqueueLog('win', ...) 少列/串列都会让
// 200ms 共享缓冲的整批 INSERT 参数错位，真实胜出行（含 nn_*_raw）一起丢失。
// 这里静态扫全仓生产者 + 校验 flushLog 的占位符/列数，防止模型样本源被静默掐断。
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  PASS ' + n + (d ? '  | ' + d : '')); }
  else { fail++; console.log('  FAIL ' + n + (d ? '  | ' + d : '')); }
};

function countTopLevelItems(src, open) {
  let depth = 0, items = 1, quote = null, esc = false;
  for (let i = open + 1; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '[' || ch === '(' || ch === '{') { depth++; continue; }
    if (ch === ']' || ch === ')' || ch === '}') {
      if (ch === ']' && depth === 0) return items;
      depth--;
      continue;
    }
    if (ch === ',' && depth === 0) items++;
  }
  return -1;
}

const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const cols = (server.match(/\(campaign_id,creative_id,imp_id,req_id,price_micros,publisher,consent,feat,feat_ml,ad_unit_id,device_type,country,ad_format,os,device_model,device_id,is_test,billable,product_key,partner,traffic_class,nn_ctr_raw,nn_cvr_raw\)/) || [''])[0];
const colCount = cols ? cols.slice(1, -1).split(',').length : 0;
ok('server.js win 列定义恰为 23 列', colCount === 23, 'cols=' + colCount);
ok('server.js 声明 WIN_LOG_COLS=23', /const WIN_LOG_COLS = 23;/.test(server));
ok('flushLog 有列数异常护栏', /log_flush_shape_mismatch/.test(server));

const files = fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && !f.startsWith('_probe_'));
let producers = 0;
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  // 只匹配真正的调用语法，避免把注释里的 enqueueLog('win') 当成一次生产调用。
  const re = /enqueueLog\(\s*'win'\s*,\s*\[/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const open = m.index + m[0].length - 1;   // '[' 的位置
    const n = countTopLevelItems(src, open);
    producers++;
    ok(f + ' 的 enqueueLog(win) 为 23 项', n === 23, 'items=' + n);
  }
}
ok('至少覆盖 3 个 win 生产者', producers >= 3, 'producers=' + producers);

console.log('\n===== 胜出日志列形状 ' + pass + ' PASS / ' + fail + ' FAIL =====');
process.exit(fail ? 1 : 0);
