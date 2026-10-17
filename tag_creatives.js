'use strict';
// 素材内容打标：把创意的"内容特征"变成模型可用的特征
// ──────────────────────────────────────────────────────────────────────────
// 现状：模型里的 creative 维度只是 A/B/C/D 四个桶，素材本身写了什么完全没进模型。
// 这里把每个创意抽成一组结构化标签（是否含价格、CTA 类型、文案长度、是否含数字…），
// 作为稀疏特征喂给模型 —— 这类"内容侧先验"对冷启动尤其有价值。
//
// 【LLM 的定位：离线打标，绝不在线推理】
//   竞价 tmax 只有 100ms，LLM 单次推理几十~几百 ms，成本也高，放在热路径上不可行。
//   正确做法：创意入库/变更时打一次标签，存进 creative_tags 表，在线只查表。
//
// 两种模式：
//   默认（启发式）：正则抽取，零成本、可离线跑、结果确定 —— 但只能抓表层信号。
//   --llm        ：调 OpenAI 兼容接口抽取（需 LLM_API_BASE / LLM_API_KEY / LLM_MODEL），
//                  能抓语义层（调性、卖点类型、受众暗示）；单条失败自动回落启发式，
//                  绝不因为 LLM 挂掉就让整批素材没标签。
//
// 用法：node tag_creatives.js [--llm] [--limit 500]
'use strict';
const fs = require('fs'), path = require('path');
const mysql = require('mysql2/promise');

const ep = path.join(__dirname, '.env');
if (fs.existsSync(ep)) {
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
    const k = m[1], v = m[2].replace(/^["']|["']$/g, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
const A = {};
for (let i = 2; i < process.argv.length; i++) if (process.argv[i].startsWith('--')) A[process.argv[i].slice(2)] = process.argv[i + 1];
const USE_LLM = 'llm' in A || process.argv.includes('--llm');
const LIMIT = Number(A.limit || 2000);
const VERSION = 'v1';

// ── 启发式标签（零依赖，永远可用）──
const CTA_WORDS = ['立即', '马上', '点击', '下载', '领取', '了解', '咨询', '注册', '购买', '抢', '免费试用', '开始'];
const PRICE_RE = /[¥￥$]\s?\d|\d+\s?元|价格|优惠|折扣|特价|立减|满减|限时/;
const NUM_RE = /\d/;
const URGENCY_RE = /限时|最后|仅剩|今日|倒计时|截止|抓紧/;
const SOCIAL_RE = /万人都?在|好评|口碑|推荐|热销|爆款|第一/;

function heurTags(html, cat) {
  const text = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const n = text.length;
  const hits = (arr) => arr.filter(w => text.includes(w)).length;
  return {
    len: n === 0 ? 0 : n < 12 ? 1 : n < 30 ? 2 : n < 60 ? 3 : 4,   // 文案长度档
    has_price: PRICE_RE.test(text) ? 1 : 0,
    has_num: NUM_RE.test(text) ? 1 : 0,
    has_cta: hits(CTA_WORDS) > 0 ? 1 : 0,
    cta_kind: hits(['下载', '立即下载']) ? 'download'
      : hits(['购买', '抢', '下单']) ? 'buy'
        : hits(['领取', '免费', '免费试用']) ? 'claim'
          : hits(['咨询', '了解', '注册']) ? 'lead' : (hits(CTA_WORDS) ? 'other' : 'none'),
    urgency: URGENCY_RE.test(text) ? 1 : 0,
    social_proof: SOCIAL_RE.test(text) ? 1 : 0,
    has_img: /<img|background-image|url\(/i.test(String(html || '')) ? 1 : 0,
    cat: String(cat || 'unknown'),
    text: text.slice(0, 120),
  };
}

// ── LLM 标签（可选）──
async function llmTags(text) {
  const base = process.env.LLM_API_BASE, key = process.env.LLM_API_KEY, model = process.env.LLM_MODEL || 'gpt-4o-mini';
  if (!base || !key || !text) return null;
  const prompt = '你是广告素材分析师。只输出 JSON，不要解释。\n'
    + '字段：tone(理性|感性|促销|权威),  sell_point(价格|功能|品牌|情感|稀缺),  '
    + 'audience(大众|垂直|企业),  has_price(0|1),  has_cta(0|1),  urgency(0|1),  clarity(1-5)\n素材文案：' + text;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Number(process.env.LLM_TIMEOUT_MS || 15000));
  try {
    const r = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, temperature: 0, response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: prompt }] }),
    });
    const j = await r.json();
    const c = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!c) return null;
    const o = JSON.parse(c);
    return { tone: o.tone, sell_point: o.sell_point, audience: o.audience,
      has_price: Number(o.has_price) || 0, has_cta: Number(o.has_cta) || 0,
      urgency: Number(o.urgency) || 0, clarity: Number(o.clarity) || 3 };
  } catch (e) { return null; } finally { clearTimeout(timer); }
}

// 特征串：导出侧用它做稀疏特征（同一素材 → 同一字符串 → 同一哈希桶）
function tagKey(t) {
  return [t.len, t.has_price, t.has_num, t.has_cta, t.cta_kind, t.urgency, t.social_proof, t.has_img,
    t.tone || '-', t.sell_point || '-', t.audience || '-'].join('|');
}

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 4,
  });
  await pool.query(`CREATE TABLE IF NOT EXISTS creative_tags (
    campaign_id INT PRIMARY KEY, version VARCHAR(16), source VARCHAR(16),
    tag_key VARCHAR(128), tags JSON, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_key (tag_key))`);

  const [rows] = await pool.query(
    `SELECT id, app_category, creative_html, landing_url FROM adv_campaign
     WHERE creative_html IS NOT NULL AND creative_html<>'' ORDER BY id DESC LIMIT ?`, [LIMIT]);
  console.log('素材打标：' + rows.length + ' 条，模式 = ' + (USE_LLM ? 'LLM(+启发式回落)' : '启发式'));
  let nLlm = 0, nHeur = 0;
  const keyCount = new Map();
  for (const r of rows) {
    const t = heurTags(r.creative_html, r.app_category);
    let source = 'heuristic';
    if (USE_LLM) {
      const extra = await llmTags(t.text);
      if (extra) { Object.assign(t, extra); source = 'llm'; nLlm++; } else { nHeur++; }
    }
    const key = tagKey(t);
    keyCount.set(key, (keyCount.get(key) || 0) + 1);
    await pool.query(
      `INSERT INTO creative_tags (campaign_id, version, source, tag_key, tags) VALUES (?,?,?,?,?)
       ON DUPLICATE KEY UPDATE version=VALUES(version), source=VALUES(source), tag_key=VALUES(tag_key), tags=VALUES(tags)`,
      [r.id, VERSION, source, key.slice(0, 128), JSON.stringify(t)]);
  }
  console.log('  写入 ' + rows.length + ' 条'
    + (USE_LLM ? ('（LLM 成功 ' + nLlm + ' / 回落 ' + nHeur + '）') : ''));
  console.log('  不同标签组合 = ' + keyCount.size + ' 种（若只有 1~2 种说明素材内容同质，该特征暂无区分度）');
  const top = [...keyCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  top.forEach(([k, v]) => console.log('    ' + v + '× ' + k.slice(0, 90)));
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
