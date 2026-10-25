/**
 * scripts/case_study_data.js —— 案例数据导出（可复现口径）
 * ---------------------------------------------------------------
 * 用法：
 *   node scripts/case_study_data.js                 # 打印全部案例（人读）
 *   node scripts/case_study_data.js --json          # 输出 JSON（给前端/给第三方核对）
 *   node scripts/case_study_data.js --case=aiwriter # 只看一个案例
 *
 * 为什么单独给一个 CLI：案例的可信度来自"任何人都能自己算一遍"。
 * 网站上的数字由 GET /api/public/case-study 提供，两者走同一个 case_study.js 引擎，
 * 口径不可能漂移——一份引擎两处消费，正是为了防止"网站写的"和"库里的"慢慢分家。
 */
const path = require('path');
const ROOT = path.join(__dirname, '..');

// 必须先读 .env 再 require 其它依赖：本项目多处口径依赖环境变量（曾因顺序错导致签名不一致全部 401）
try {
  const fs = require('fs');
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch (e) { /* .env 缺失时按默认值走 */ }

const mysql = require('mysql2/promise');
const caseStudy = require(path.join(ROOT, 'case_study.js'));

(async () => {
  const argv = process.argv.slice(2);
  const asJson = argv.includes('--json');
  const onlyArg = argv.find(a => a.startsWith('--case='));
  const only = onlyArg ? onlyArg.slice('--case='.length) : null;

  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test',
    password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque',
    connectionLimit: 4,
  });

  try {
    const opts = { limit: only ? 20 : 3 };
    if (only) opts.key = only;
    const [cases, overview] = await Promise.all([
      caseStudy.buildCases(pool, opts),
      caseStudy.overview(pool),
    ]);
    const payload = { generated_at: new Date().toISOString(), caliber: caseStudy.caliber, overview, cases };

    if (asJson) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log('=== 案例数据（' + caseStudy.caliber.label + '）===');
      console.log('生成时间：' + payload.generated_at);
      console.log('\n全站概览：竞价胜出 ' + overview.wins + ' 次 / 成交 ¥' + overview.gmv_cny
        + ' / 转化 ' + overview.conversions + ' 次 / AI 交互特征 ' + overview.ai_feature_rows + ' 行');
      const line = (f) => '   · ' + String(f.label).padEnd(24, '　') + ' ' + String(f.value) + (f.unit || '');
      for (const c of cases) {
        console.log('\n── ' + c.name + '（' + c.vertical + ' · ' + c.role + '）  ' + c.domain);
        if (c.error) { console.log('   ⚠ 取数失败：' + c.error); continue; }
        console.log('   ' + c.scenario);
        if (c.last_at) console.log('   最近成交：' + String(c.last_at));
        console.log('   [供给侧]'); c.supply.forEach(f => console.log(line(f)));
        console.log('   [市场证据]'); c.market.forEach(f => console.log(line(f)));
        if (c.demand.length) { console.log('   [需求侧]'); c.demand.forEach(f => console.log(line(f))); }
        console.log('   复现：' + (c.verify || []).join(' ｜ '));
      }
      console.log('\n口径说明：');
      caseStudy.caliber.notes.forEach((n, i) => console.log('  ' + (i + 1) + ') ' + n));
    }
    await pool.end();
    process.exit(0);
  } catch (e) {
    console.error('取数失败：', e.message);
    await pool.end().catch(() => {});
    process.exit(1);
  }
})();
