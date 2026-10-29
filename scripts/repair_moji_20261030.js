/**
 * repair_moji_20261030.js —— 修复 2026-10-29 19:09 写入的整批 GBK 乱码数据（就地修复，保留 id）
 * ---------------------------------------------------------------------------
 * 事故：星座广告主的 19 支素材（#88-#106，每形态一支）+ 2 条计划（#44/#47）的标题/正文/
 *      计划名在写入前已被「GBK 字节按 UTF-8 误解码」污染——字符串里是 U+FFFD 替换符
 *      （数据库物理字节 EF BF BD），原始文本不可恢复。
 * 策略：不删行（这些 id 已被 campaign_creative 绑定与 bid_win_log 归因引用，删了会断历史），
 *      就地 UPDATE title/content/campaign.name 为重新撰写的同形态文案；
 *      media_url / 落地页 / 尺寸 / 归属 / 状态一律不动。
 * 防复发：routes_creative_review.js 的 validateCreativeSpec 已加 U+FFFD 闸门（本次同批提交），
 *      API 路径再出现这类损坏会当场 400，而不是静默入库。
 * 用法：node scripts/repair_moji_20261030.js [--dry]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const DRY = process.argv.includes('--dry');
const LAND = 'https://dellai.xyz/astro/';

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 2, charset: 'utf8mb4',
});

// ── 逐格式替换文案（星座/占星主题，与该广告主存量素材口吻一致）────────────────
const COPY = {
  88:  { format: 'banner',        title: '今晚星象速览 · 免费查' },
  89:  { format: 'mrec',          title: '翻一张塔罗牌，看今日运势' },
  90:  { format: 'native',        title: '今日运势解读 · 30 秒出结果' },
  91:  { format: 'icon',          title: '免费星盘 · 一键排盘' },
  92:  { format: 'push',          title: '今晚水星逆行，你中招了吗' },
  93:  { format: 'float',         title: '今日幸运色 · 点开见分晓' },
  94:  { format: 'view',          title: '三分钟看懂你的本命星盘' },
  95:  { format: 'interactive',   title: '答三题，测你的月亮星座' },
  96:  { format: 'playable',      title: '点亮星图 · 30 秒小游戏' },
  97:  { format: 'interstitial',  title: '一张星盘，看清这个月' },
  98:  { format: 'splash',        title: '开屏 · 今天的星运已就绪' },
  99:  { format: 'app_open',      title: '星盘已备好 · 欢迎回来' },
  100: { format: 'rewarded',       title: '看完这 15 秒，解锁今日星盘' },   // 只修标题；视频素材 content 本就为空
  101: { format: 'ai_result',     title: '你的星座今日答案已生成',
         body: '结合你的太阳、月亮与上升星座，给今天的事业、感情与财运各一句具体建议，不用注册，打开即看。' },
  102: { format: 'ai_hint',       title: '卡住了？让星象给你个提示',
         body: '选择纠结时，星象提示卡会结合当前月相给你一个方向：先做什么、避开什么，一句话说清。' },
  103: { format: 'ai_task',       title: '答对一题，解锁完整运势',
         body: '三道星座小题全部答对，即可解锁本月的完整运势解读与开运建议，全程免费。' },
  104: { format: 'ai_inline',     title: '行内一问 · 今日宜问卜',
         body: '不打断阅读的行内小卡：今日宜静心、宜沟通，忌冲动消费——来自你的本命盘。' },
  105: { format: 'ai_followup',   title: '还想深入？追问一次就懂',
         body: '对今日运势有疑问？用一次追问，把「感情」或「事业」展开讲透。' },
  106: { format: 'ai_reward',     title: '多看一条，多送 3 次生成额度',
         body: '每看完一条星象内容，就送 3 次 AI 生成额度，累计可兑换完整星盘报告。' },
};

const CAMP_NAMES = { 44: '星座-激励视频-真实投放1030', 47: '星座-全形态沙盘1030' };

// ── HTML 素材模板（深空紫金，与站内 v6 设计语言一致；尺寸随格式）──────────────
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function adHtml(id, c) {
  const T = esc(c.title);
  const box = (w, h, inner, extra) =>
    `<div style="width:${w}px;height:${h}px;box-sizing:border-box;overflow:hidden;position:relative;` +
    `background:radial-gradient(120% 90% at 12% 8%,#2b1b52 0%,#140f2c 52%,#08060f 100%);` +
    `font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#f4eee0;${extra || ''}">` +
    `<div style="position:absolute;inset:0;opacity:.5;background-image:radial-gradient(#f3d78b .7px,transparent .8px);background-size:22px 22px"></div>` +
    inner + `</div>`;
  const cta = `<a href="${LAND}" style="display:inline-block;margin-top:8px;padding:5px 14px;border-radius:999px;` +
    `background:#8b5cf6;color:#fff;font-size:12px;text-decoration:none">免费查看</a>`;
  switch (c.format) {
    case 'banner':
      return box(320, 50, `<div style="position:relative;height:100%;display:flex;align-items:center;gap:8px;padding:0 10px">` +
        `<span style="font-size:16px">☾</span><b style="font-size:13px;flex:1">${T}</b>` +
        `<a href="${LAND}" style="padding:3px 10px;border-radius:999px;background:#8b5cf6;color:#fff;font-size:11px;text-decoration:none">查看</a></div>`);
    case 'icon':
      return box(192, 192, `<div style="position:relative;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px">` +
        `<div style="font-size:44px">✦</div><b style="font-size:12px;text-align:center">${T}</b></div>`);
    case 'interstitial': case 'splash': case 'app_open':
      return box(1080, 1920, `<div style="position:relative;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:60px;text-align:center">` +
        `<div style="font-size:120px">🌙</div><b style="font-size:64px;line-height:1.3">${T}</b>` +
        `<span style="font-size:30px;color:#b9b1cc">免费 · 无需注册 · 30 秒出解读</span>` +
        `<a href="${LAND}" style="margin-top:20px;padding:22px 80px;border-radius:999px;background:#8b5cf6;color:#fff;font-size:36px;text-decoration:none">立即查看</a></div>`);
    case 'playable':
      return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        `<title>${T}</title><style>body{margin:0;background:radial-gradient(120% 90% at 12% 8%,#2b1b52,#140f2c 52%,#08060f);color:#f4eee0;` +
        `font-family:-apple-system,'PingFang SC',sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;user-select:none}` +
        `.s{font-size:44px;cursor:pointer;filter:grayscale(1);transition:.2s}.s.on{filter:none;transform:scale(1.15)}` +
        `b{font-size:20px;margin:14px 0}a{padding:10px 28px;border-radius:999px;background:#8b5cf6;color:#fff;text-decoration:none;font-size:15px}</style></head><body>` +
        `<b>${T}</b><div style="display:flex;gap:14px" id="row">` +
        '<span class="s">★</span><span class="s">★</span><span class="s">★</span><span class="s">★</span><span class="s">★</span></div>' +
        '<div id="tip" style="color:#b9b1cc;margin:10px;font-size:14px">点亮的星越多，今日提示越准</div>' +
        `<a href="${LAND}" style="display:none" id="go">查看完整星盘</a>` +
        `<script>var n=0;document.querySelectorAll('.s').forEach(function(s){s.onclick=function(){if(s.className.indexOf('on')<0){s.classList.add('on');n++;}if(n>=5){document.getElementById('go').style.display='inline-block';document.getElementById('tip').textContent='星图已点亮，完整解读在等你';}};});<\/script></body></html>`;
    default: // mrec / native / push / float / view / interactive 等通用卡片
      return box(300, 250, `<div style="position:relative;height:100%;display:flex;flex-direction:column;justify-content:center;padding:16px;gap:6px">` +
        `<span style="font-size:10px;letter-spacing:.22em;color:#c8b382">今日星象 · 免费</span>` +
        `<b style="font-size:16px;line-height:1.35">${T}</b>` +
        `<span style="font-size:11.5px;color:#b9b1cc;line-height:1.45">不注册 · 不付费 · 30 秒出解读</span>${cta}</div>`);
  }
}

(async function main() {
  const c = await pool.getConnection();
  try {
    // ① 备份受损原始行（改前快照，入 docs/ 可提交审计）
    const [crs] = await c.query('SELECT * FROM creatives WHERE id BETWEEN 88 AND 106 ORDER BY id');
    const [cams] = await c.query('SELECT * FROM adv_campaign WHERE id IN (44,47)');
    const backup = { repaired_at: new Date().toISOString(), reason: 'GBK→UTF-8 误解码整批污染（U+FFFD 不可逆）', creatives: crs, campaigns: cams };
    const backupPath = path.join(__dirname, '..', 'docs', 'backup_moji_creatives_20261030.json');
    fs.writeFileSync(backupPath, JSON.stringify(backup, null, 1), 'utf8');
    console.log('备份 →', backupPath, `(creatives ${crs.length} 行 / campaigns ${cams.length} 行)`);

    // ② 就地修复素材文案
    for (const [id, cp] of Object.entries(COPY)) {
      const row = crs.find(x => x.id === Number(id));
      if (!row) { console.log(`跳过 #${id}：行不存在`); continue; }
      if (row.format !== cp.format) throw new Error(`#${id} 形态不符：库=${row.format} 脚本=${cp.format}`);
      const content = cp.body ? cp.body : adHtml(Number(id), cp);
      if (DRY) { console.log(`[dry] #${id} ${cp.format} → ${cp.title}`); continue; }
      await c.query('UPDATE creatives SET title=?, content=? WHERE id=?', [cp.title, content, Number(id)]);
      console.log(`修复 #${id} ${cp.format} → ${cp.title}`);
    }

    // ③ 修复计划名
    for (const [id, name] of Object.entries(CAMP_NAMES)) {
      if (DRY) { console.log(`[dry] 计划 #${id} → ${name}`); continue; }
      await c.query('UPDATE adv_campaign SET name=? WHERE id=?', [name, Number(id)]);
      console.log(`修复 计划 #${id} → ${name}`);
    }

    // ④ 自检：库里不应再有 U+FFFD
    if (!DRY) {
      const [bad] = await c.query("SELECT id FROM creatives WHERE HEX(IFNULL(title,'')) LIKE '%EFBFBD%' OR HEX(IFNULL(content,'')) LIKE '%EFBFBD%'");
      const [badC] = await c.query("SELECT id FROM adv_campaign WHERE HEX(name) LIKE '%EFBFBD%'");
      console.log(`自检：creatives 残留 ${bad.length} 行，adv_campaign 残留 ${badC.length} 行（应为 0/0）`);
      if (bad.length || badC.length) { console.error('仍有残留，检查上面的 id'); process.exitCode = 1; }
    }
  } finally { c.release(); await pool.end(); }
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
