// 修复 astro 星座站闭环：①计划定向放开 Web 桌面 ②广告主生产授权（真扣费口径）
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });

  console.log('— 改前 —');
  console.log('campaign7:', JSON.stringify(rows(await p.query(`SELECT id,name,app_category,geo_country,device_type,os,target_cpm_micros FROM adv_campaign WHERE id=7`))));
  console.log('account16:', JSON.stringify(rows(await p.query(`SELECT id,username,type,scope,account_class,producing_mode FROM accounts WHERE id=16`))));
  console.log('media(dellai.xyz):', JSON.stringify(rows(await p.query(`SELECT id,username,type,scope,account_class,producing_mode FROM accounts WHERE scope='dellai.xyz'`))));

  // ① 网页 App 的桌面用户同样是真实用户：原先 device_type='1'/os='ios,android' 把 PC 全挡在门外
  //    os 列原为 VARCHAR(16)，装不下 ios+android+windows+macos 四个值（真实缺陷：定向一放开就写不进去）
  await p.query(`ALTER TABLE adv_campaign MODIFY COLUMN os VARCHAR(64) NOT NULL DEFAULT ''`).catch(e => console.log('ALTER os:', e.message));
  await p.query(`UPDATE adv_campaign SET device_type='1,2', os='ios,android,windows,macos' WHERE id=7`);
  // ② 生产授权：三粒度（platform_mode=production 已满足 + 账号 producing=1 + 计划 is_test=0）缺一不可
  await p.query(`UPDATE accounts SET producing_mode=1, account_class='B_external', customer_note='真实外部客户：星座运势 Web App（dellai.xyz/astro）——自投自家星座站，验证闭环' WHERE id=16`);
  // ③ 媒体侧账号一并标为真实主体（分成记账口径，与扣费无关）
  await p.query(`UPDATE accounts SET account_class='A_internal' WHERE scope='dellai.xyz' AND type='publisher' AND (account_class IS NULL OR account_class='')`);

  console.log('\n— 改后 —');
  console.log('campaign7:', JSON.stringify(rows(await p.query(`SELECT id,name,app_category,geo_country,device_type,os,target_cpm_micros,is_test,review_status,status FROM adv_campaign WHERE id=7`))));
  console.log('account16:', JSON.stringify(rows(await p.query(`SELECT id,username,type,scope,account_class,producing_mode FROM accounts WHERE id=16`))));
  console.log('media:', JSON.stringify(rows(await p.query(`SELECT id,username,type,scope,account_class,producing_mode FROM accounts WHERE scope='dellai.xyz'`))));
  console.log('余额:', JSON.stringify(rows(await p.query(`SELECT advertiser,balance_micros FROM adv_balance WHERE advertiser='星座'`))));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
