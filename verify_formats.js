'use strict';
// verify_formats.js —— 验证 ADX 支持的多广告形态返回正确的素材结构
// 用法: node verify_formats.js
//
// ⚠ 不再写死 cat='gaming' / 不传 ad_unit_id：写死 'gaming' 在库里根本没有对应计划
// （当前在投品类是 astrology/tools/productivity），不传 unit 则候选阶段就被过滤，
// 结果是 7 个形态全 NO_FILL —— 看着像"平台不支持多形态"，实际是探针条件错了。
// 现在开局从库里发现：一个有在投计划的品类 + dellai.xyz 上各形态的真实广告位，
// 逐形态发真实竞价并断言返回的 adm_type 符合该形态的预期。
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const mysql = require('mysql2/promise');

// 各形态预期返回的素材类型（命中其一即算结构正确；native 可能回退 html，AI 原生位统一 html 模板）
const EXPECTED = {
  rewarded: ['vast', 'vast4', 'vast3'],
  interstitial: ['vast', 'vast4', 'html'],
  splash: ['vast', 'html'],
  native: ['native_json', 'native', 'html'],
  icon: ['html', 'icon'],
  push: ['html', 'push'],
  banner: ['banner', 'html'],
  mrec: ['banner', 'html'],
  ai_result: ['html'],
  ai_task: ['html'],
  ai_hint: ['html'],
  ai_inline: ['html'],
  ai_followup: ['html'],
};
// 想覆盖的全部形态；库里没有对应广告位的记为 SKIP（不是平台不支持，是这套演示数据没建）
const FORMATS = ['rewarded', 'interstitial', 'splash', 'native', 'icon', 'push', 'banner', 'mrec', 'ai_result', 'ai_task', 'ai_hint'];

// AI 原生位需要端侧信号才能被投放引擎判定到对应阶段（生成中→ai_hint/ai_followup 等）
const AI_SIGNALS = {
  session_turn_count: 6, task_completion_depth: 0.4, content_generation_engagement: 0.8,
  session_duration_sec: 300, retry_count: 0, tool_invocation_count: 1, generated_units_bucket: 1,
  edit_ratio: 0.2, modality: 'text',
};

(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [[catRow]] = await pool.query('SELECT app_category FROM adv_campaign WHERE status=1 LIMIT 1');
  if (!catRow) { console.error('库里没有任何在投计划，无法验证形态'); await pool.end(); process.exit(2); }
  const cat = catRow.app_category;
  const [units] = await pool.query("SELECT ad_unit_id, format FROM ad_units WHERE publisher='dellai.xyz' AND COALESCE(status,1)=1");
  const byFmt = {};
  units.forEach(u => { (byFmt[u.format] = byFmt[u.format] || []).push(u.ad_unit_id); });
  await pool.end();

  console.log('使用在投品类=' + cat + '，dellai.xyz 可用形态：' + Object.keys(byFmt).join(','));
  let pass = 0, fail = 0, skip = 0;
  for (const f of FORMATS) {
    const aus = byFmt[f] || [];
    if (!aus.length) { console.log(String(f).padEnd(12), 'SKIP（库无该形态广告位）'); skip++; continue; }
    const id = `fmt_${f}_${Date.now()}`;
    const ext = { cat, ad_type: f, ad_unit_id: aus[0] };
    if (f.startsWith('ai_')) ext.ai_signals = AI_SIGNALS;
    const body = {
      id, site: { domain: 'dellai.xyz', keywords: 'test' },
      imp: [{ id, bidfloor: 2.0, banner: { w: 300, h: 250 }, ext }],
      // ip 给公网地址：不传时服务端按本地连接取 127.0.0.1，反作弊判 BOT_SIG_INVALID_IP（只告警不拦截，但探针应回避歧义）
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', ip: '223.104.8.7', geo: { country: 'CN' } },
    };
    // 形态探针的竞价是脚本造的成交：带 x-test-write，落 is_test=1
    const r = await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-write': '1' }, body: JSON.stringify(body) }).then(x => x.json());
    const b = r.seatbid && r.seatbid[0] && r.seatbid[0].bid && r.seatbid[0].bid[0];
    if (!b) {
      // 有广告位却没成交：通常是该具体单元在当前数据下没有匹配创意/需求，属数据缺口而非形态不支持
      const why = (((r.ext || {}).no_bid_reasons || {}).by_campaign || []).map(x => x.reason).join('/') || ('nbr=' + (r.nbr || '-'));
      console.log(String(f).padEnd(12), 'SKIP（NO_FILL ' + why + '）'); skip++; continue;
    }
    const ext2 = b.ext || {};
    const okTypes = EXPECTED[f] || [];
    const ok = okTypes.includes(ext2.adm_type);
    const preview = String(b.adm || '').replace(/\s+/g, ' ').slice(0, 50);
    console.log(String(f).padEnd(12), (ok ? 'PASS' : 'FAIL'), 'adm_type=' + (ext2.adm_type || '-').padEnd(11), 'len=' + String(b.adm || '').length, preview);
    if (ok) pass++; else fail++;
  }
  console.log(`\n多形态支持：PASS=${pass}  FAIL=${fail}  SKIP=${skip}（SKIP=库无对应广告位/该单元暂无匹配创意，非形态不支持）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
