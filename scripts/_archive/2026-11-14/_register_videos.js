// 视频素材入库（收片后执行）：星座广告主 · 免费产品互推激励视频计划
const fs = require('fs');
const env = fs.readFileSync(__dirname + '/.env', 'utf8');
const get = (k) => { const m = env.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim() : ''; };
const mysql = require('mysql2/promise');
(async () => {
  const results = JSON.parse(fs.readFileSync(__dirname + '/_t2v_results.json', 'utf8'));
  const ok = Object.entries(results).filter(([p, u]) => u && u.startsWith('/uploads/'));
  if (!ok.length) { console.log('无可用视频'); process.exit(1); }
  const pool = mysql.createPool({ host: get('DB_HOST'), port: Number(get('DB_PORT') || 3306), user: get('DB_USER'), password: get('DB_PASSWORD'), database: get('DB_NAME'), connectionLimit: 2, connectTimeout: 8000 });
  const ADV = '星座';
  // 计划：免费产品互推激励视频（目标=全部 8 个激励位，creativeAb 轮换出 4 产品真片）
  let [[camp]] = await pool.query("SELECT id FROM adv_campaign WHERE name='XSELL-FREETOOL-VIDEO-1030'");
  let cid;
  const UNITS = 'au_mvr3hwarz27fpb,au_mvr3hwgqxtqwj1,au_mvr3hwu9zxnq8r,au_mvr3hwmtezz0oq,au_mvr3hx99hv3qek,au_mvr3hxi4j9d0pu,au_mvr3hx2fvi58n8,au_mvr3hwdmn283un,au_mvr3hxndj8rvn6';
  if (camp) cid = camp.id;
  else {
    const [r] = await pool.query(
      `INSERT INTO adv_campaign (name,advertiser,budget_micros,status,country,app_category,landing_url,
        target_cpm_micros,intent_tags,review_status,is_test,goal_type,daily_cap_micros,target_units,start_date,bid_floor_micros,device_type,os,geo_country)
       VALUES ('XSELL-FREETOOL-VIDEO-1030','星座',300000000,1,'CN','astrology,entertainment,tools,education',
        'https://dellai.xyz/tool/tarot.html','15000000','astrology,tarot,ziwei,fortune,tools,all',
        'approved',0,'CPM',50000000,?,UNIX_TIMESTAMP(NOW())*1000,500000,'all','','CN')`, [UNITS]);
    cid = r.insertId;
    console.log('计划 XSELL-FREETOOL-VIDEO-1030 id=' + cid);
  }
  const HOOKS = {
    '塔罗': '看完这 5 秒，抽今天的塔罗指引', '紫微': '看完这 5 秒，排你的紫微命盘',
    '星座互动': '看完这 5 秒，解锁今日星座互动', '星座站': '看完这 5 秒，看 12 星座今日运势',
    '塔罗钩子': '塔罗钩子版 · 翻牌解锁今日指引', '紫微钩子': '紫微钩子版 · 命盘点亮解锁解读',
  };
  let made = 0;
  for (const [product, url] of ok) {
    const local = url.startsWith('/') ? 'https://dellai.xyz' + url : url;
    const title = (HOOKS[product] || product) + '（' + product + '）';
    const [[dup]] = await pool.query('SELECT id FROM creatives WHERE campaign_id=? AND title=?', [cid, title]).catch(() => [[]]);
    if (dup) continue;
    const [r] = await pool.query(
      `INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,creative_status,duration_sec)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [ADV, cid, 'rewarded', 'video', title,
       '看完视频解锁：' + product + ' · 免费产品矩阵互推素材（wan3 文生视频，运营 1030 批次）',
       local, 'https://dellai.xyz/demo.html', 'approved', 5]);
    await pool.query('INSERT INTO campaign_creative (campaign_id,creative_id) VALUES (?,?)', [cid, r.insertId]).catch(() => {});
    made++;
    console.log('creative', r.insertId, '→', title, '|', local.slice(0, 60));
  }
  await pool.query(`INSERT INTO admin_audit (actor,action,target,detail,created_at) VALUES ('dev-session','creative:t2v_batch','adv_campaign#` + cid + `','免费产品互推激励视频入库：` + made + `/` + ok.length + ` 条（wan3 生成，产品=` + ok.map(x => x[0]).join('/') + `），目标=激励位全量', NOW())`).catch(() => {});
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
