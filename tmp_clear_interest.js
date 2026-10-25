// 清掉 AI 自动写入的隐性定向：interest_target 用户从未主动设置，却会把 tools 等流量全挡掉
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  console.log('改前:', JSON.stringify(rows(await p.query(`SELECT id,name,interest_target,intent_tags,geo_country,device_type,os,promotion_type FROM adv_campaign WHERE id=7`))));
  // ① 隐性兴趣定向清空（表单有该输入框，但值是 AI 自动填的 → 广告主不知道它存在，却在实际挡量）
  await p.query(`UPDATE adv_campaign SET interest_target='' WHERE id=7`);
  // ② intent_tags 保留（它是相关性加分项，且列表页可见）；geo 保留 CN（明确的地域定向）
  console.log('改后:', JSON.stringify(rows(await p.query(`SELECT id,name,interest_target,geo_country,device_type,os,promotion_type,app_category FROM adv_campaign WHERE id=7`))));
  console.log('其它在投计划的隐性定向:', JSON.stringify(rows(await p.query(`SELECT id,name,interest_target FROM adv_campaign WHERE status=1 AND interest_target<>''`))));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
