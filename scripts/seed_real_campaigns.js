/* 一次性投放种子：用两个真实广告主账号，为「免费产品目录」里的每个在运营产品各建一条真实计划（2026-10-31）
 *
 * 硬规则（本轮修复的核心）：
 *   1) 素材写的承诺 = 落地页真实能兑现的东西。不再出现「领小样 → 星座站」这类诱导。
 *      所有落地页都指向真实可用的产品页（或与产品同主题的自托管落地页），打开即用、免注册。
 *   2) 两个账号就是真实客户：星座（llihuan_3920@163.com）、免费产品运营（14363238@qq.com）。
 *   3) 19 种形态只有在该产品有已审广告位时才可能露出；无对应形态素材时服务端会合成
 *      「赞助推广 #cid」占位——所以每个形态都写一条真素材。
 *   4) 激励位只在有真实视频源时投放：用平台自己 2026-10-30 由「AI 文生视频」产出的 5 秒成片，
 *      不再落回 52 秒平台兜底样片（那支片子的标题是「赞助视频广告 #91」，等于假广告）。
 *
 * 跑完即可删。
 */
const mysql = require('mysql2/promise');
const BASE = 'https://dellai.xyz';

const OFFERS = [
  {
    advertiser: '星座',
    name: 'REAL-塔罗今日一抽',
    land: BASE + '/landing/tarot-daily/',
    cat: 'astrology', exclude: 'tarot',
    title: '今天的牌已经替你抽好了',
    body: '每天一张，一句话告诉你今天该把力气花在哪。免费，不用注册。',
    cta: '看我今天的牌',
    task: { question: '塔罗大阿卡纳（Major Arcana）一共几张？', options: ['22 张', '56 张', '78 张'], reward: '看完今日牌面解读' },
    ai: { hintT: '生成中，先看看今天的牌', hintB: '塔罗每日一抽：一句话点出今天该把力气花在哪。',
      inlineT: '把这一句也一起问清楚', inlineB: '过去 / 现在 / 未来三张牌，AI 连成一个完整的故事。',
      followT: '还能追问：这件事该主动吗？', followB: '在 AI 塔罗里接着问，不用重新输入牌面。',
      rewardT: '看完了？今天的牌还在等', rewardB: '免费抽一张，看看明天该先做哪件事。' },
    video: { file: 't2v-塔罗钩子-1030.mp4', sec: 5, title: '5 秒看懂今天的牌' },
    // 计划级单元定向：只投「自己的落地产品页」之外的兄弟产品页，天然不会自投自页。
    // 末尾四个 site_* 是 /all-formats.html 的形态展示位（推送 / 插屏 / AI 对话流 / AI 自愿激励）——
    // 不把真实计划挂上去，那页就只能“竞价中…”到超时，19 种形态等于没演示。
    units: ['au_mvr3hwot817dps', 'au_mvr3hwr0513v0m', 'au_mvr3hwsyk6vrf5', 'au_mvr3hwmtezz0oq',
      'au_mvu2oexyxb8zq5', 'au_mvu2oevqg2si2y', 'au_mvu2oew2prpdd6', 'au_mvu2oewdkisivl'],
    play: {
      prompt: '试玩：从三张里选一张，看看今天的提示',
      cards: ['🌙', '☀️', '⭐'],
      lines: ['今天适合把拖了很久的一件事收尾。', '今天适合开口，把没说清的话说清楚。', '今天适合等一等，答案明天更清楚。'],
    },
  },
  {
    advertiser: '星座',
    name: 'REAL-星盘相位',
    land: BASE + '/tool/astrology.html',
    cat: 'astrology', exclude: 'astrology',
    title: '选一个议题，30 秒拿到今天的相位速览',
    body: 'AI 星盘相位 · 深度运势；破局报告看视频免费解锁，免注册。',
    cta: '看今日相位',
    task: { question: '“水星三分木星”这类相位，最常被用来描述什么？', options: ['表达与机会的顺畅', '血压高低', '股票涨跌'], reward: '解锁破局报告' },
    ai: { hintT: '排盘中，先看今日相位速览', hintB: '一句话说清今天哪三件事值得做。',
      inlineT: '顺手看一眼你的相位', inlineB: '出生盘 + 今日行运，直接给三件能做的事。',
      followT: '还能追问：这周适合谈钱吗？', followB: '在 AI 星盘里继续问，不用重填生日。',
      rewardT: '报告生成完了，还差最后一步', rewardB: '看 5 秒短片，免费解锁完整破局报告。' },
    video: { file: 't2v-星座互动-1030.mp4', sec: 5, title: '5 秒看相位，报告免费解锁' },
    // 12 星座站三个位（原生 / 激励 / 速配激励）+ 形态展示位的图标 / 开屏 / AI 追问
    units: ['au_mvr3hwf1ri0fg4', 'au_mvr3hwarz27fpb', 'au_mvr3hwdmn283un',
      'au_mvu2oexmwj5m1y', 'au_mvu2oewhfvs7ly', 'au_mvu2oew9yuqyji'],
  },
  {
    advertiser: '星座',
    name: 'REAL-紫微命盘',
    land: BASE + '/tool/ziwei.html',
    cat: 'astrology', exclude: 'ziwei',
    title: '填一次生日，起一张命盘',
    body: '性格 → 流年 → 十年大运；公历农历都行，免注册。',
    cta: '排一次命盘',
    task: { question: '紫微斗数里，命宫主要看什么？', options: ['先天性格与格局', '今天几点下雨', '手机型号'], reward: '解锁流年详解' },
    ai: { hintT: '起盘中，先看命宫主星', hintB: '填一次生日，性格 → 流年 → 十年大运。',
      inlineT: '顺便把流年也排出来', inlineB: '同一张命盘，AI 接着讲今年该抓什么。',
      followT: '还能追问：今年适合换工作吗？', followB: '在 AI 紫微里接着问，命盘不用重填。',
      rewardT: '流年详解还没看完', rewardB: '看 5 秒短片，免费解锁十年大运。' },
    video: { file: 't2v-紫微钩子-1030.mp4', sec: 5, title: '5 秒起一张命盘' },
    // 塔罗页五个位（含试玩位）：紫微给塔罗页导流，试玩换成本产品的「选时辰」小游戏
    units: ['au_mvr3hwwd69im47', 'au_mvr3hwzhgo3y4k', 'au_mvr3hx0pqvxk16', 'au_tarot_play01', 'au_mvr3hwu9zxnq8r',
      'au_mvu2oex4pgoa7c', 'au_mvu2oewloclztr'],
    play: {
      prompt: '试玩：选一个时辰，看看命宫落在哪',
      cards: ['子时', '午时', '酉时'],
      lines: ['子时命宫：想得多、看得远，适合做长期的事。', '午时命宫：行动力强，今天适合把话直接说开。', '酉时命宫：重细节、讲分寸，适合收尾与复盘。'],
    },
  },
  {
    advertiser: '星座',
    name: 'REAL-12星座站',
    land: BASE + '/tool/astro/',
    cat: 'astrology', exclude: 'astrology',
    title: '每天一页星历，撕开今天的吉凶',
    body: '12 个星座页 + 星座速配，免注册；同一天不会重复生成。',
    cta: '查我的星座',
    task: { question: '星座速配里，「火象 × 火象」通常被描述成？', options: ['互燃、节奏快', '完全合不来', '只适合做同事'], reward: '解锁今日签' },
    ai: { hintT: '翻星历中，先看今日签', hintB: '12 个星座页，每天一页，撕开就是今天的提示。',
      inlineT: '顺手测一下你们的速配', inlineB: '两个星座一选，直接出配对指数和相处建议。',
      followT: '还能追问：这周哪天适合表白？', followB: '在星座站里接着问，今天的星历已经在了。',
      rewardT: '签还没撕完', rewardB: '看 5 秒短片，免费解锁今日签。' },
    video: { file: 't2v-星座站-1030.mp4', sec: 5, title: '5 秒看今天的星历' },
    // 星盘相位页（原生 / AI 答案 / 激励）+ 形态展示位的互动 / 浮标 / 横幅
    units: ['au_mvr3hwj167i8j3', 'au_mvr3hwl1ox4dfl', 'au_mvr3hwgqxtqwj1',
      'au_mvu2oewyw799z4', 'au_mvu2oewq1z4hj3', 'au_mvr3hxjuqvsvm7'],
  },
  {
    advertiser: '免费产品运营',
    name: 'REAL-写作助手',
    land: BASE + '/tool/writing-assistant.html',
    cat: 'tools', exclude: 'writing',
    title: '给个需求，直接拿成稿',
    body: '小红书 / 邮件 / 口播，多风格一次给全，能直接改。免注册。',
    cta: '免费写一篇',
    task: { question: '小红书的标题，最重要的是什么？', options: ['让人想点开', '越长越好', '堆满关键词'], reward: '解锁 3 版标题' },
    ai: { hintT: '在写了，先看标题的 3 种写法', hintB: '同一件事，钩子型 / 清单型 / 反差型，挑一个就能发。',
      inlineT: '顺便把正文也写了', inlineB: '标题定了，正文和标签一次给全，直接可发。',
      followT: '还能追问：这段怎么改得更像人话？', followB: '把 AI 味重的句子换掉，保留你的口吻。',
      rewardT: '初稿出来了，还差最后一版', rewardB: '免费再要一版不同风格的成稿。' },
    // 文生视频页的原生位：写作助手给视频工具导流（同为效率工具，跨品类但仍相干）
    units: ['au_3t02j96xp6hm7twlq12w'],
  },
  {
    advertiser: '免费产品运营',
    name: 'REAL-家庭作业本',
    land: BASE + '/tool/homework.html',
    cat: 'tools', exclude: 'homework',
    title: '作业拍一拍，自动排进家庭日历',
    body: '任务拆解 + 家庭日历，谁该做什么一目了然；免注册。',
    cta: '打开作业本',
    task: { question: '孩子错题里，最该先看的是哪一类？', options: ['计算粗心', '审题看错', '知识点没掌握'], reward: '解锁错因清单' },
    ai: { hintT: '批改中，先看一份错因清单', hintB: '作业拍一下，错题连错因一起标出来。',
      inlineT: '顺手把今天的作业也录进去', inlineB: '拍照录题，自动拆进家庭日历。',
      followT: '还能追问：这题错在哪一步？', followB: '错因分三类：计算错 / 审题错 / 知识点缺口。',
      rewardT: '写完了？作业也能一键录', rewardB: '免费建档，家长孩子各看各的清单。' },
    // 写作助手页三 位（原生 / AI 答案 / 任务）——不投它的激励位：本计划没有真实视频源，
    // 投了只会落回 52 秒平台兜底样片，等于又一次「假广告」。
    units: ['au_mvr3hxc1ehh69h', 'au_mvr3hxdtg330cg', 'au_mvr3hxfuydds3d'],
  },
  {
    advertiser: '免费产品运营',
    name: 'REAL-文生视频',
    land: BASE + '/tool/image-tool.html',
    cat: 'tools', exclude: 't2i',
    title: '一句话，5 秒成片',
    body: '写下画面就能出 5 秒短片；没灵感转一下转盘，看广告得额度。',
    cta: '免费生成一条',
    task: { question: '想生成一条短视频，最该先想清楚什么？', options: ['画面里发生什么', '背景音乐的名字', '导出文件大小'], reward: '解锁 1 次生成额度' },
    ai: { hintT: '生成中，先转一下灵感转盘', hintB: '一句话 5 秒成片，没灵感就转一下。',
      inlineT: '顺手把下一镜也写了', inlineB: '同一场景换个机位，AI 继续给你描述。',
      followT: '还能追问：这段怎么改得更电影感？', followB: '换机位、加光比，一句提示词就能改。',
      rewardT: '这条生成完了，还想再来一条？', rewardB: '看广告得额度，免费再生成一次。' },
    // 家庭作业本页（AI 答案 / 横幅）
    units: ['au_mvr3hxlisxdzmf', 'au_mvr3hxjuqvsvm7'],
  },
];

// 平台自有素材（真实产出，非占位）：见 public/uploads/t2v-*-1030.mp4
const MEDIA = f => BASE + '/uploads/' + encodeURIComponent(f);

const BASE_FORMATS = ['banner', 'mrec', 'interstitial', 'splash', 'app_open', 'icon', 'float',
  'interactive', 'view', 'push', 'ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward', 'ai_task', 'native'];

// 可玩位素材：三选一的小游戏，选完给一句真实结论，再引导去落地页
function playableHtml(o) {
  const p = o.play || {};
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 *{box-sizing:border-box;margin:0;padding:0}
 body{background:linear-gradient(160deg,#1a1440,#0a0716 70%);color:#eef0ff;
  font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:14px;text-align:center}
 h3{font-size:15px;font-weight:700;margin-bottom:4px}
 p.s{font-size:11.5px;color:#a9a6d6;margin-bottom:12px}
 .row{display:flex;gap:9px;margin-bottom:12px}
 .card{width:64px;height:92px;border-radius:9px;border:1px solid #4b4590;cursor:pointer;
  background:repeating-linear-gradient(45deg,#241d57,#241d57 6px,#2b2366 6px,#2b2366 12px);
  display:flex;align-items:center;justify-content:center;font-size:22px;transition:.18s}
 .card:hover{transform:translateY(-4px);border-color:#8b7cf6}
 .card.on{background:linear-gradient(160deg,#3b2f8a,#171233);border-color:#a78bfa;transform:translateY(-4px)}
 .out{font-size:12.5px;color:#d6d2ff;min-height:34px;margin-bottom:10px;padding:0 6px}
 a.go{display:none;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;font-weight:800;
  font-size:12.5px;padding:9px 16px;border-radius:9px;text-decoration:none}
 a.go.on{display:inline-block}
</style></head><body>
<h3>${o.title}</h3>
<p class="s">${p.prompt || ''}</p>
<div class="row" id="row">${(p.cards || []).map(c => '<div class="card">' + c + '</div>').join('')}</div>
<div class="out" id="out"></div>
<a class="go" id="go" href="${o.land}" target="_blank" rel="noopener">${o.cta} →</a>
<script>
 var LINES=${JSON.stringify(p.lines || [])};
 var cards=document.querySelectorAll('.card'),out=document.getElementById('out'),go=document.getElementById('go');
 cards.forEach(function(c,i){c.addEventListener('click',function(){
   cards.forEach(function(x){x.classList.remove('on')});c.classList.add('on');
   out.textContent=LINES[i];go.classList.add('on');
   try{parent.postMessage({type:'al-playable-cta',step:i+1},'*')}catch(e){}
 })});
</script></body></html>`;
}

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', user: 'test', password: 'test@fftime', database: 'zhuque' });

  // 0) 两个真实账号的余额与显示名（412 注册时中文被写坏成替换符，已修）
  await pool.query("UPDATE accounts SET display='免费产品运营' WHERE id=412 AND type='advertiser'");
  await pool.query("INSERT INTO adv_balance (advertiser,balance_micros) VALUES ('免费产品运营',150000000) ON DUPLICATE KEY UPDATE balance_micros=GREATEST(balance_micros,150000000)");
  await pool.query("UPDATE adv_balance SET balance_micros=GREATEST(balance_micros,300000000) WHERE advertiser='星座'");

  // 1) 幂等：先拆掉上一次种下的同名计划（只动 REAL- 前缀）
  const [old] = await pool.query("SELECT id FROM adv_campaign WHERE name LIKE 'REAL-%'");
  for (const r of old) {
    await pool.query('DELETE FROM creatives WHERE campaign_id=?', [r.id]);
    await pool.query('DELETE FROM campaign_creative WHERE campaign_id=?', [r.id]).catch(() => {});
    await pool.query('DELETE FROM adv_campaign WHERE id=?', [r.id]);
  }
  console.log('cleaned previous REAL- campaigns:', old.length);

  const now = Date.now();
  for (const o of OFFERS) {
    const html = '<div style="font-family:inherit;display:flex;gap:12px;align-items:center;padding:6px 2px">' +
      '<div style="font-size:32px;line-height:1">✦</div>' +
      '<div style="flex:1;min-width:0"><div style="font-size:15px;font-weight:700;color:#fff">' + o.title + '</div>' +
      '<div style="font-size:12.5px;color:#b9c6e4;margin-top:3px">' + o.body + '</div></div>' +
      '<a href="' + o.land + '" style="flex:none;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;font-size:13px;' +
      'font-weight:800;padding:8px 15px;border-radius:9px;text-decoration:none">' + o.cta + '</a></div>';

    const formats = BASE_FORMATS.concat(o.video ? ['rewarded'] : [], o.play ? ['playable'] : []);

    const [ins] = await pool.query('INSERT INTO adv_campaign SET ?', {
      name: o.name, advertiser: o.advertiser, budget_micros: 300000000, status: 1,
      country: 'CN', app_category: o.cat, creative_html: html, landing_url: o.land,
      target_cpm_micros: 12000000, intent_tags: 'tarot,astrology,ziwei,writing,homework,image,fortune,tools,all',
      review_status: 'approved', daily_cap_micros: 30000000, goal_type: 'CPM', target_roas: 1,
      is_test: 0, creative_id: 0, geo_country: 'CN', device_type: 'all', bid_floor_micros: 0,
      start_date: now, end_date: 0, bid_strategy: 'CPM', bid_value: '12.0000',
      // 定向：只投兄弟产品的广告位（target_units 白名单）。
      // 白名单本身就排除了「自投自页」，所以不再依赖 exclude_products（同 product_key 的两个页
      // 会互相误杀：星盘页与 12 星座站共用一个 pk）。
      ad_formats: formats.join(','), exclude_products: '',
      target_units: (o.units || []).join(','),
      intent_profile: JSON.stringify({ tags: ['all', 'tarot', 'astrology', 'writing', 'homework', 'tools'], product: o.name, category: o.cat, goal: 'conversion', geo: ['CN'], locale: 'zh-CN' }),
      deleted: 0, created_at: new Date(),
    });
    const cid = ins.insertId;

    // 每条素材都是「文案 = 落地页」：标题/正文/CTA 与落地页首屏同一句话。
    const rows = [];
    const push = (format, type, title, content, note, video) => rows.push({
      advertiser: o.advertiser, campaign_id: cid, format, type, title, content,
      landing_url: o.land, note, media_url: video ? video.url : null, duration_sec: video ? video.sec : null,
    });

    push('native', 'native', o.title,
      JSON.stringify({ title: o.title, body: o.body, cta: o.cta, landingUrl: o.land }),
      '真实投放·原生位（文案与落地页一致）');
    push('ai_result', 'text', o.title, o.body, '真实投放·AI 原生位文案');
    push('ai_task', 'html', o.title, JSON.stringify(o.task), '真实投放·AI 任务互动');
    push('banner', 'html', o.title,
      '<a href="' + o.land + '" style="display:flex;gap:8px;align-items:center;text-decoration:none;padding:6px 8px">' +
      '<span style="font-size:20px">✦</span><span style="font-size:12.5px;color:#fff;font-weight:700">' + o.title + '</span>' +
      '<span style="margin-left:auto;font-size:11.5px;color:#a78bfa;font-weight:700">' + o.cta + ' →</span></a>', '真实投放·横幅位');

    const A = (t, s, extra) => '<div style="font-family:inherit;' + (extra || '') + '">' +
      '<div style="font-size:15px;font-weight:800;color:#fff;line-height:1.35">' + t + '</div>' +
      '<div style="font-size:12.5px;color:#c3cdea;margin-top:5px">' + s + '</div></div>';
    const BTN = '<a href="' + o.land + '" style="display:inline-block;margin-top:10px;background:linear-gradient(92deg,#6366f1,#a78bfa);' +
      'color:#0b0918;font-size:12.5px;font-weight:800;padding:8px 16px;border-radius:9px;text-decoration:none">' + o.cta + ' →</a>';

    push('mrec', 'html', o.title,
      '<a href="' + o.land + '" style="display:flex;flex-direction:column;justify-content:space-between;width:300px;height:250px;' +
      'text-decoration:none;padding:18px;border-radius:12px;background:linear-gradient(160deg,#1c2450,#0d1226);color:#fff">' +
      '<span style="font-size:26px">✦</span>' +
      '<span style="font-size:16px;font-weight:800;line-height:1.35">' + o.title + '</span>' +
      '<span style="font-size:12.5px;color:#b9c6e4">' + o.body + '</span>' +
      '<span style="align-self:flex-start;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;font-size:13px;' +
      'font-weight:800;padding:7px 14px;border-radius:8px">' + o.cta + ' →</span></a>', '真实投放·中矩形');

    push('interstitial', 'html', o.title,
      '<div style="width:300px;border-radius:16px;background:linear-gradient(160deg,#1b2450,#0b1020);padding:22px;text-align:center;' +
      'border:1px solid #2a3763">' + '<div style="font-size:30px;margin-bottom:10px">✦</div>' +
      A(o.title, o.body, 'text-align:center') + BTN +
      '<div style="font-size:10.5px;color:#7d8cb0;margin-top:10px">广告 · 关闭按钮由媒体提供</div></div>', '真实投放·插屏');

    push('app_open', 'html', o.title,
      '<div style="width:320px;height:480px;border-radius:18px;background:radial-gradient(120% 80% at 50% 0%,#243063,#070b16 70%);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:26px">' +
      '<div style="font-size:48px;margin-bottom:12px">✦</div>' + A(o.title, o.body, 'text-align:center') + BTN +
      '<div style="font-size:10.5px;color:#7d8cb0;margin-top:12px">应用开屏 · 广告</div></div>', '真实投放·应用开屏');

    push('splash', 'html', o.title,
      '<div style="width:320px;height:480px;border-radius:18px;background:radial-gradient(120% 80% at 50% 0%,#2a2f6b,#080c18 70%);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:26px">' +
      '<div style="font-size:52px;margin-bottom:14px">✦</div>' + A(o.title, o.body, 'text-align:center') + BTN + '</div>', '真实投放·开屏');

    push('icon', 'html', o.title,
      '<a href="' + o.land + '" style="display:flex;flex-direction:column;align-items:center;gap:6px;text-decoration:none;width:96px">' +
      '<span style="width:56px;height:56px;border-radius:14px;background:linear-gradient(160deg,#3b3f9c,#141a38);display:flex;' +
      'align-items:center;justify-content:center;font-size:26px">✦</span>' +
      '<span style="font-size:11px;color:#dfe6ff;text-align:center;line-height:1.3">' + o.title.slice(0, 12) + '</span>' +
      '<span style="font-size:9.5px;color:#7d8cb0">广告</span></a>', '真实投放·图标位');

    push('float', 'html', o.title,
      '<a href="' + o.land + '" style="display:flex;align-items:center;gap:9px;text-decoration:none;background:rgba(16,22,44,.94);' +
      'border:1px solid #31406b;border-radius:12px;padding:9px 12px;box-shadow:0 8px 24px rgba(0,0,0,.45)">' +
      '<span style="font-size:18px">✦</span><span style="font-size:12px;color:#e7edff;font-weight:700;max-width:150px;line-height:1.3">' +
      o.title + '</span><span style="font-size:11px;color:#a78bfa;font-weight:800">' + o.cta + ' →</span></a>', '真实投放·浮标位');

    push('interactive', 'html', o.title,
      '<div style="width:300px;border-radius:14px;background:#0f1630;border:1px solid #2b3a63;padding:16px">' +
      A(o.title, '点一下试试：' + o.task.question, '') +
      '<div style="margin-top:10px;display:flex;flex-direction:column;gap:7px">' +
      o.task.options.map(function (op) { return '<a href="' + o.land + '" style="display:block;text-decoration:none;background:#16203c;border:1px solid #2b3a63;' +
        'border-radius:9px;padding:9px 12px;font-size:12.5px;color:#dbe4ff">' + op + '</a>'; }).join('') +
      '</div><div style="font-size:10.5px;color:#7d8cb0;margin-top:9px">选完可在落地页看到答案 · 广告</div></div>', '真实投放·互动位');

    push('view', 'html', o.title,
      '<a href="' + o.land + '" style="display:flex;align-items:center;gap:10px;text-decoration:none;width:300px;height:140px;' +
      'background:linear-gradient(120deg,#151d3d,#0b1022);border-radius:12px;padding:14px;border:1px solid #293761">' +
      '<span style="font-size:30px">✦</span><span style="display:block;font-size:14px;color:#fff;font-weight:800;line-height:1.35">' +
      o.title + '<span style="display:block;font-size:11.5px;color:#b9c6e4;font-weight:400;margin-top:5px">' + o.body.slice(0, 34) + '</span>' +
      '<span style="display:block;font-size:11px;color:#a78bfa;font-weight:800;margin-top:7px">' + o.cta + ' →</span></span></a>', '真实投放·View 位');

    push('push', 'push', o.title, o.body, '真实投放·推送位');

    // AI 原生位：每个位置一句「符合该时刻」的文案（否则会按 id 顺序拿到别的形态的标题）
    const AI_COPY = {
      ai_hint: [o.ai.hintT, o.ai.hintB],
      ai_inline: [o.ai.inlineT, o.ai.inlineB],
      ai_followup: [o.ai.followT, o.ai.followB],
      ai_reward: [o.ai.rewardT, o.ai.rewardB],
    };
    Object.keys(AI_COPY).forEach(function (f) {
      push(f, 'text', AI_COPY[f][0], AI_COPY[f][1], '真实投放·' + f);
    });

    // 激励位：只用平台自己产出的真实 5 秒成片（无视频素材的产品不投激励位，避免兜底样片冒充广告）
    if (o.video) {
      push('rewarded', 'video', o.video.title, '', '真实投放·激励位（真实 5 秒短片）',
        { url: MEDIA(o.video.file), sec: o.video.sec });
    }
    if (o.play) {
      push('playable', 'html', o.play.prompt || '试玩一下',
        playableHtml(o), '真实投放·试玩位（小游戏结束后进入落地页）');
    }

    for (const r of rows) {
      await pool.query(
        'INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,duration_sec,landing_url,width,height,review_note,landing_type,creative_status) VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?,?)',
        [r.advertiser, r.campaign_id, r.format, r.type, r.title, r.content, r.media_url, r.duration_sec,
         r.landing_url, r.note, 'h5', 'approved']);
    }
    console.log('campaign', cid, o.name, 'creatives:', rows.length, '| landing', o.land, '| formats', formats.length);
  }
  await pool.end();
  console.log('done');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
