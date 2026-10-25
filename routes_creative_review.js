/* routes_creative_review.js —— 素材管理与审核 API（素材 CRUD/状态机/规范校验/审核规则/自动审核/人工审核台）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。
 * 导出 autoReviewCreative/_auditActor 供 server.js 其他域调用（素材绑定后自动过审、广告位审核审计）。 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const security = require('./security');

let app, pool, creativeAb, AD_FORMATS;
function mount(c) {
  app = c.app; pool = c.pool; creativeAb = c.creativeAb; AD_FORMATS = c.AD_FORMATS;
// ===== 素材管理（④ 对标真实平台的 Creative Management）=====
// ===== 素材状态机（收敛 status / review_status / creative_status 三套并存 → 单一 creative_status）=====
// creative_status 为唯一真源：draft/pending/approved/rejected/paused/expired
// status + review_status 降级为"兼容镜像"，仅供竞价侧沿用（待全量切换后下线），写入时由真源自动推导。
const CREATIVE_STATUS = ['draft', 'pending', 'approved', 'rejected', 'paused', 'expired'];
function creativeStatusMirror(st) {
  const s = String(st || 'draft').toLowerCase();
  if (!CREATIVE_STATUS.includes(s)) return null;
  if (s === 'approved') return { status: 'active', review_status: 'approved' };
  if (s === 'paused' || s === 'expired') return { status: 'paused', review_status: 'approved' };
  // draft / pending / rejected 均不可投放；rejected 需保留驳回语义
  return { status: 'active', review_status: s === 'rejected' ? 'rejected' : 'pending' };
}
// ===== 素材规范校验（对齐 AppLovin 素材规格）=====
const CREATIVE_SPEC = {
  banner: { maxBytes: 500 * 1024, maxDur: 0 },
  native: { maxBytes: 500 * 1024, maxDur: 0 },
  icon: { maxBytes: 100 * 1024, maxDur: 0 },
  push: { maxBytes: 100 * 1024, maxDur: 0 },
  float: { maxBytes: 500 * 1024, maxDur: 0 },
  view: { maxBytes: 500 * 1024, maxDur: 0 },
  mrec: { maxBytes: 500 * 1024, maxDur: 0 },
  interstitial: { maxBytes: 8 * 1024 * 1024, maxDur: 30 },
  splash: { maxBytes: 3 * 1024 * 1024, maxDur: 15 },
  app_open: { maxBytes: 3 * 1024 * 1024, maxDur: 15 },
  rewarded: { maxBytes: 8 * 1024 * 1024, maxDur: 60 },
  video: { maxBytes: 8 * 1024 * 1024, maxDur: 60 },
  // 试玩广告：HTML5 单文件包，行业惯例 ≤2MB（超出会显著拖慢加载、拉低完玩率）。
  // 允许 60s 交互时长上限（试玩里可能嵌一段演示视频）。
  playable: { maxBytes: 2 * 1024 * 1024, maxDur: 60 },
  interactive: { maxBytes: 2 * 1024 * 1024, maxDur: 60 },
  any: { maxBytes: 8 * 1024 * 1024, maxDur: 60 },
};
function validateCreativeSpec(b, fmt) {
  const spec = CREATIVE_SPEC[fmt] || CREATIVE_SPEC.banner;
  const fs = Number(b.file_size) || 0;
  if (fs > 0 && spec.maxBytes && fs > spec.maxBytes) {
    return '文件大小 ' + Math.round(fs / 1024) + 'KB 超过 ' + fmt + ' 上限 ' + Math.round(spec.maxBytes / 1024) + 'KB';
  }
  // 试玩广告必须是完整 HTML5 文档（含 <html>/<!doctype>），否则 SDK 侧无法全屏加载试玩
  if (fmt === 'playable') {
    const c = String(b.content || '');
    if (!c && !b.media_url) return '试玩广告 playable 必须提供完整 HTML5 内容（content）或包体地址（media_url）';
    if (c && !/<html[\s>]|<!doctype/i.test(c)) {
      return '试玩广告 content 必须是完整 HTML 文档（以 <!doctype html> 或 <html> 开头），当前是片段';
    }
  }
  const dur = Number(b.duration_sec) || 0;
  if (dur > 0 && !spec.maxDur) return 'format=' + fmt + ' 不支持视频时长';
  if (dur > 0 && dur > spec.maxDur) return '视频时长 ' + dur + 's 超过 ' + fmt + ' 上限 ' + spec.maxDur + 's';
  const vv = String(b.vast_version || '').trim();
  if (vv && ['3.0', '4.0', '3', '4'].indexOf(vv) < 0) return 'VAST 版本仅支持 3.0 / 4.0';
  const lt = String(b.landing_type || 'h5').trim().toLowerCase();
  if (['h5', 'appstore', 'ul', 'dl'].indexOf(lt) < 0) return '落地页类型仅支持 h5 / appstore / ul / dl';
  return null;
}
// 兼容素材库前端既用字段名（file_size_kb / video_duration / deeplink_url）→ 统一到
// file_size(bytes) / duration_sec / deep_link，避免规范字段被静默丢弃。
function normCreativeSpec(b) {
  const o = Object.assign({}, b);
  o.file_size = (b.file_size != null) ? (Number(b.file_size) || 0)
    : ((b.file_size_kb != null) ? Math.round(Number(b.file_size_kb) * 1024) || 0 : 0);
  o.duration_sec = (b.duration_sec != null) ? (Number(b.duration_sec) || 0)
    : ((b.video_duration != null) ? (Number(b.video_duration) || 0) : 0);
  o.deep_link = (b.deep_link != null) ? b.deep_link : ((b.deeplink_url != null) ? b.deeplink_url : '');
  // omid_support（前端 adv-media.html 字段名）→ omid（表列名）
  o.omid = (b.omid != null) ? (Number(b.omid) ? 1 : 0) : ((b.omid_support != null) ? (Number(b.omid_support) ? 1 : 0) : 0);
  return o;
}
app.post('/api/creatives', security.requireAuth('admin','advertiser'), async (req, res) => {
  const b = normCreativeSpec(req.body || {});
  if (!b.content && !b.media_url) return res.status(400).json({ error: 'content 或 media_url 必填其一' });
  const fmt = String(b.format || 'banner').toLowerCase();
  if (!AD_FORMATS.includes(fmt) && fmt !== 'any') return res.status(400).json({ error: 'format 不合法: ' + AD_FORMATS.join('/') });
  const specErr = validateCreativeSpec(b, fmt);
  if (specErr) return res.status(400).json({ error: specErr });
  const st = String(b.creative_status || 'pending').toLowerCase();
  const mir = creativeStatusMirror(st);
  if (!mir) return res.status(400).json({ error: 'creative_status 不合法: ' + CREATIVE_STATUS.join('/') });
  const adv = (req.account && req.account.t === 'advertiser') ? req.account.s : (b.advertiser || '');
  try {
    // 新素材进入待审核（与计划审核一致）；通过后才参与投放
    const [r] = await pool.query('INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status,file_size,vast_version,omid,duration_sec,landing_type,deep_link,app_id,skan_source_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [adv, Number(b.campaign_id) || 0, fmt, b.type || 'html', b.title || '', b.content || '', b.media_url || '', b.landing_url || '', Number(b.width) || 0, Number(b.height) || 0,
       st,
       Number(b.file_size) || 0, String(b.vast_version || '').trim(), Number(b.omid) ? 1 : 0, Number(b.duration_sec) || 0,
       String(b.landing_type || 'h5').trim().toLowerCase(), String(b.deep_link || '').trim(), String(b.app_id || '').trim(), String(b.skan_source_id || '').trim()]);
    creativeAb.bust(Number(b.campaign_id) || 0); // 变体名单变化立即生效
    res.json({ ok: true, id: r.insertId, creative_status: st });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/creatives', security.requireAuth('admin','advertiser'), async (req, res) => {
  try {
    const acc = req.account; const cid = req.query.campaign_id;
    // 多对多：带 campaign_id 时先按关联表取（一支素材可属于多条计划），无记录再回退旧单值关系
    let rows = [];
    if (cid) {
      try {
        const [r] = await pool.query(
          'SELECT c.* FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE cc.campaign_id=?'
          + (acc.t === 'advertiser' ? ' AND c.advertiser=?' : '') + ' ORDER BY c.id DESC',
          acc.t === 'advertiser' ? [Number(cid), acc.s] : [Number(cid)]);
        rows = r || [];
      } catch (e) { rows = []; }
    }
    if (!rows.length) {
      rows = cid
        ? (acc.t === 'advertiser'
            ? (await pool.query('SELECT * FROM creatives WHERE campaign_id=? AND advertiser=? ORDER BY id DESC', [Number(cid), acc.s]))[0]
            : (await pool.query('SELECT * FROM creatives WHERE campaign_id=? ORDER BY id DESC', [Number(cid)]))[0])
        : (acc.t === 'advertiser'
            ? (await pool.query('SELECT * FROM creatives WHERE advertiser=? ORDER BY id DESC LIMIT 200', [acc.s]))[0]
            : (await pool.query('SELECT * FROM creatives ORDER BY id DESC LIMIT 200'))[0]);
    }
    res.json(rows || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/creatives/:id', security.requireAuth('admin','advertiser'), async (req, res) => {
  const b = normCreativeSpec(req.body || {}); const id = +req.params.id;
  try {
    if (req.account.t === 'advertiser') {
      const [[own]] = await pool.query('SELECT id FROM creatives WHERE id=? AND advertiser=?', [id, req.account.s]);
      if (!own) return res.status(403).json({ error: '无权修改他人素材' });
    }
    const adv = (req.account.t === 'advertiser') ? req.account.s : (b.advertiser || '');
    const fmtU = String(b.format || 'banner').toLowerCase();
    const specErrU = validateCreativeSpec(b, fmtU);
    if (specErrU) return res.status(400).json({ error: specErrU });
    // 部分更新：只更新本次传了的字段，未传的保持原值（避免旧逻辑把未传字段清空成 ''/0）
    const set = [], val = [];
    const p = function (col, v) { if (v !== undefined && v !== null) { set.push(col + '=?'); val.push(v); } };
    p('advertiser', adv);
    p('campaign_id', b.campaign_id != null ? (Number(b.campaign_id) || 0) : null);
    p('format', b.format != null ? fmtU : null);
    p('type', b.type != null ? String(b.type) : null);
    p('title', b.title != null ? String(b.title) : null);
    p('content', b.content != null ? String(b.content) : null);
    p('media_url', b.media_url != null ? String(b.media_url) : null);
    p('landing_url', b.landing_url != null ? String(b.landing_url) : null);
    p('width', b.width != null ? (Number(b.width) || 0) : null);
    p('height', b.height != null ? (Number(b.height) || 0) : null);
    p('file_size', b.file_size != null ? (Number(b.file_size) || 0) : null);
    p('vast_version', b.vast_version != null ? String(b.vast_version).trim() : null);
    p('omid', b.omid != null ? (Number(b.omid) ? 1 : 0) : null);
    p('duration_sec', b.duration_sec != null ? (Number(b.duration_sec) || 0) : null);
    p('landing_type', b.landing_type != null ? String(b.landing_type).trim().toLowerCase() : null);
    p('deep_link', b.deep_link != null ? String(b.deep_link).trim() : null);
    p('app_id', b.app_id != null ? String(b.app_id).trim() : null);
    p('skan_source_id', b.skan_source_id != null ? String(b.skan_source_id).trim() : null);
    if (b.creative_status != null) {
      if (!creativeStatusMirror(String(b.creative_status).toLowerCase())) {
        return res.status(400).json({ error: 'creative_status 不合法: ' + CREATIVE_STATUS.join('/') });
      }
      p('creative_status', String(b.creative_status).toLowerCase());
    }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    await pool.query('UPDATE creatives SET ' + set.join(',') + ' WHERE id=?', val);
    creativeAb.bust(Number(b.campaign_id) || 0); // 变体名单变化立即生效
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/creatives/:id', security.requireAuth('admin','advertiser'), async (req, res) => {
  const id = +req.params.id;
  try {
    if (req.account.t === 'advertiser') {
      const [[own]] = await pool.query('SELECT id FROM creatives WHERE id=? AND advertiser=?', [id, req.account.s]);
      if (!own) return res.status(403).json({ error: '无权删除他人素材' });
    }
    await pool.query('DELETE FROM creatives WHERE id=?', [id]); res.json({ ok: true });
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// ── 创意自动多版式转换（确定性模板，不依赖 LLM）──
// 第一性原理：CTR 主要由创意决定，多版式覆盖直接提升 eCPM；而"文生图/LLM"并非必需——
// 同一份素材（图/文案/落地页）用确定性模板即可派生 banner / native / icon 等版式，
// 零外部依赖、零成本、结果可预期。LLM Creative Agent 仅作为可选增强（配了 key 才启用）。
function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const FORMAT_TPL = {
  banner: (a) => `<div style="width:100%;background:#fff;border-radius:8px;overflow:hidden;font-family:system-ui,'Microsoft YaHei',sans-serif">
  ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:100%;display:block;max-height:180px;object-fit:cover">` : ''}
  <div style="padding:10px 12px;display:flex;align-items:center;gap:10px">
    <div style="flex:1;min-width:0">
      <div style="font-size:14px;font-weight:700;color:#111;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.title)}</div>
      ${a.desc ? `<div style="font-size:12px;color:#666;margin-top:3px">${escHtml(a.desc)}</div>` : ''}
    </div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="background:#2563eb;color:#fff;padding:7px 14px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:700">${escHtml(a.cta || '了解详情')}</a>
  </div></div>`,
  native: (a) => `<div style="padding:12px;background:#fff;border-radius:8px;font-family:system-ui,'Microsoft YaHei',sans-serif">
  <div style="font-size:11px;color:#999;margin-bottom:6px">赞助内容</div>
  <div style="display:flex;gap:10px;align-items:flex-start">
    ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:72px;height:72px;border-radius:6px;object-fit:cover;flex:none">` : ''}
    <div style="flex:1;min-width:0">
      <div style="font-size:15px;font-weight:700;color:#111">${escHtml(a.title)}</div>
      ${a.desc ? `<div style="font-size:12.5px;color:#555;margin-top:4px;line-height:1.5">${escHtml(a.desc)}</div>` : ''}
      <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:7px;font-size:12.5px;color:#2563eb;text-decoration:none">${escHtml(a.cta || '了解更多')} ›</a>
    </div>
  </div></div>`,
  icon: (a) => `<div style="width:120px;height:120px;border-radius:18px;overflow:hidden;background:#2563eb;font-family:system-ui,'Microsoft YaHei',sans-serif;text-align:center">
  ${a.media_url
    ? `<img src="${escHtml(a.media_url)}" style="width:120px;height:120px;object-fit:cover;display:block">`
    : `<div style="padding:14px;color:#fff;font-size:15px;font-weight:700;line-height:1.3">${escHtml((a.title || 'AD').slice(0, 12))}</div>`}
</div>`,
  mrec: (a) => `<div style="width:300px;height:250px;background:#fff;border-radius:8px;overflow:hidden;font-family:system-ui,'Microsoft YaHei',sans-serif;display:flex;flex-direction:column">
  ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:100%;height:150px;object-fit:cover;display:block">` : ''}
  <div style="flex:1;padding:10px 12px;display:flex;flex-direction:column;justify-content:center;gap:6px">
    <div style="font-size:14px;font-weight:700;color:#111">${escHtml(a.title)}</div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="background:#2563eb;color:#fff;padding:6px 12px;border-radius:6px;text-decoration:none;font-size:13px;font-weight:700;align-self:flex-start">${escHtml(a.cta || '了解详情')}</a>
  </div></div>`,
  // ⑧ 浮标广告：右下角悬浮小窗，可拖拽、可关闭（典型 web/App 内嵌）
  float: (a) => `<div style="width:220px;font-family:system-ui,'Microsoft YaHei',sans-serif">
  <div style="position:relative;background:linear-gradient(135deg,#2563eb,#7c3aed);border-radius:14px;padding:12px 14px;box-shadow:0 6px 20px rgba(37,99,235,.4);color:#fff">
    <div style="display:flex;align-items:center;gap:10px">
      ${a.media_url ? `<img src="${escHtml(a.media_url)}" style="width:44px;height:44px;border-radius:8px;object-fit:cover;background:#fff" alt="float">` : `<div style="width:44px;height:44px;border-radius:8px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;font-size:20px">📣</div>`}
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.title)}</div>
        ${a.desc ? `<div style="font-size:11px;opacity:.85;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(a.desc)}</div>` : ''}
      </div>
      <button style="border:0;background:rgba(255,255,255,.25);width:20px;height:20px;border-radius:50%;color:#fff;font-size:12px;line-height:20px;cursor:pointer;padding:0" title="关闭">×</button>
    </div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="display:block;text-align:center;margin-top:10px;background:#fff;color:#2563eb;font-size:12px;font-weight:700;padding:6px 0;border-radius:6px;text-decoration:none">${escHtml(a.cta || '立即体验')}</a>
  </div>
  <div style="text-align:center;font-size:10px;color:#999;margin-top:4px">广告 · 悬停可拖拽</div>
  </div>`,
  // ⑨ 互动广告：可点击/可玩的富媒体（示例：转盘抽奖）
  interactive: (a) => `<div style="width:320px;background:#fff;border-radius:12px;overflow:hidden;font-family:system-ui,'Microsoft YaHei',sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.1)">
  <div style="background:linear-gradient(90deg,#f59e0b,#ef4444);padding:8px 12px;color:#fff;font-size:13px;font-weight:700;display:flex;justify-content:space-between;align-items:center">
    <span>🎁 ${escHtml(a.title || '互动赢好礼')}</span>
    <span style="font-size:10px;opacity:.85">${escHtml(a.desc || '点击参与')}</span>
  </div>
  <div style="padding:14px">
    <div id="ia-wheel" style="width:180px;height:180px;margin:0 auto;background:conic-gradient(#fde68a 0 45deg,#fca5a5 45deg 90deg,#93c5fd 90deg 135deg,#86efac 135deg 180deg,#fde68a 180deg 225deg,#fca5a5 225deg 270deg,#93c5fd 270deg 315deg,#86efac 315deg 360deg);border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:transform .8s ease-out">
      <div style="width:60px;height:60px;background:#fff;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:24px;box-shadow:0 2px 6px rgba(0,0,0,.2)">🎯</div>
    </div>
    <div style="text-align:center;margin-top:12px">
      <button onclick="document.getElementById('ia-wheel').style.transform='rotate('+(Math.random()*720+360)+'deg)'" style="background:#ef4444;color:#fff;border:0;padding:8px 18px;border-radius:20px;font-size:13px;font-weight:700;cursor:pointer">🎰 立即抽奖</button>
    </div>
    <a href="${escHtml(a.landing_url)}" target="_blank" rel="noopener" style="display:block;text-align:center;margin-top:10px;font-size:12px;color:#666;text-decoration:none">查看奖品 → ${escHtml(a.cta || '了解详情')}</a>
  </div>
  </div>`,
};
// 一份素材 → 多版式（确定性派生，无需 LLM）
app.post('/api/creative/convert', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const b = req.body || {};
  const adv = (req.account.t === 'advertiser') ? req.account.s : (b.advertiser || '');
  const wantFormats = Array.isArray(b.formats) && b.formats.length ? b.formats : ['banner', 'native', 'icon'];
  let asset = { title: b.title || '', desc: b.desc || '', media_url: b.media_url || '', landing_url: b.landing_url || '', cta: b.cta || '了解详情' };
  // 也可直接复用素材库已有的一条作为源素材
  if (b.source_id) {
    const [[src]] = await pool.query('SELECT * FROM creatives WHERE id=?', [Number(b.source_id)]).catch(() => [[]]);
    if (!src) return res.status(404).json({ error: '源素材不存在' });
    if (req.account.t === 'advertiser' && src.advertiser !== req.account.s) return res.status(403).json({ error: '无权使用他人素材' });
    asset = { title: src.title || '', desc: String(src.content || '').replace(/<[^>]*>/g, '').slice(0, 80),
      media_url: src.media_url || '', landing_url: src.landing_url || '', cta: b.cta || '了解详情' };
  }
  if (!asset.media_url && !asset.title) return res.status(400).json({ error: '需要 media_url 或 title（或指定 source_id）' });
  const out = [];
  try {
    for (const f of wantFormats) {
      const fmt = String(f).toLowerCase();
      if (!AD_FORMATS.includes(fmt) || !FORMAT_TPL[fmt]) continue;
      const [r] = await pool.query('INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,creative_status) VALUES (?,?,?,?,?,?,?,?,?)',
        [adv, Number(b.campaign_id) || 0, fmt, 'html', asset.title || (fmt + ' 版式'), FORMAT_TPL[fmt](asset), asset.media_url, asset.landing_url, 'pending']);
      out.push({ id: r.insertId, format: fmt, creative_status: 'pending' });
    }
    creativeAb.bust(Number(b.campaign_id) || 0);
    res.json({ ok: true, created: out.length, items: out, note: '确定性模板派生，无需 LLM；新素材为待审核' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 批量上传素材（AppLovin 批量上传对标）：一次提交多条
app.post('/api/creatives/bulk', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const list = Array.isArray((req.body || {}).items) ? (req.body || {}).items : null;
  if (!list || !list.length) return res.status(400).json({ error: 'items[] required' });
  if (list.length > 50) return res.status(400).json({ error: '一次最多 50 条' });
  const adv = (req.account.t === 'advertiser') ? req.account.s : ((req.body || {}).advertiser || '');
  const out = [], errs = [];
  try {
    for (const it of list) {
      if (!it.content && !it.media_url) { errs.push('缺少 content/media_url'); continue; }
      const fmt = String(it.format || 'banner').toLowerCase();
      if (!AD_FORMATS.includes(fmt)) { errs.push('非法 format: ' + fmt); continue; }
      const [r] = await pool.query('INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [adv, Number(it.campaign_id) || 0, fmt, it.type || 'html', it.title || '', it.content || '', it.media_url || '', it.landing_url || '', Number(it.width) || 0, Number(it.height) || 0, 'pending']);
      out.push({ id: r.insertId, format: fmt });
      creativeAb.bust(Number(it.campaign_id) || 0);
      autoReviewCreative(r.insertId).catch(() => {}); // Point 3：素材入库即跑规则引擎（自动驳回/通过/标记人工）
    }
    res.json({ ok: true, created: out.length, items: out, errors: errs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 素材审核（与计划审核同构）：此前素材被拒无原因可展示，广告主不知道为什么被拒。
app.put('/api/creative/:id/approve', security.requireAuth('admin'), async (req, res) => {
  try {
    const id = +req.params.id;
    const [[c]] = await pool.query('SELECT campaign_id FROM creatives WHERE id=?', [id]);
    await pool.query("UPDATE creatives SET creative_status='approved', review_note='' WHERE id=?", [id]);
    if (c) creativeAb.bust(Number(c.campaign_id) || 0);
    await security.logAudit(req, 'creative:approve', 'creative#' + id, '');
    res.json({ ok: true, review_status: 'approved' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/creative/:id/reject', security.requireAuth('admin'), async (req, res) => {
  const note = String((req.body && req.body.note) || '').trim();
  if (!note) return res.status(400).json({ error: '驳回必须填写原因（广告主据此修改后重提）' });
  try {
    const id = +req.params.id;
    const [[c]] = await pool.query('SELECT campaign_id FROM creatives WHERE id=?', [id]);
    await pool.query("UPDATE creatives SET creative_status='rejected', review_note=? WHERE id=?", [note.slice(0, 255), id]);
    if (c) creativeAb.bust(Number(c.campaign_id) || 0); // 立即从投放池移除
    await security.logAudit(req, 'creative:reject', 'creative#' + id, note.slice(0, 200));
    await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note) VALUES ('creative',?,?,?,?)", [id, 'reject', 'admin', note.slice(0, 200)]);
    res.json({ ok: true, review_status: 'rejected' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 素材审核规则引擎（Point 3）=====
// 规则类型：keyword(关键词) / sensitive_word(敏感词) / landing_domain(落地域名) / image_hash(图片MD5黑名单)
// 动作：auto_reject(自动驳回) / auto_approve(自动通过) / flag(标记人工)
// 默认无命中 → 保持 pending 人工审核；命中 auto_reject → 驳回（最高优先级）；命中 auto_approve → 通过；命中 flag → 标记待人工。
async function loadReviewRules() {
  const [rows] = await pool.query('SELECT * FROM creative_review_rules WHERE enabled=1');
  return rows || [];
}
function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function matchText(text, pattern) {
  const t = String(text || '').toLowerCase();
  return String(pattern || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).some(p => t.includes(p));
}
function matchDomain(dom, pattern) {
  const d = String(dom || '').toLowerCase();
  return String(pattern || '').split(',').map(s => s.trim().toLowerCase().replace(/^\*\./, '')).filter(Boolean)
    .some(p => d === p || d.endsWith('.' + p));
}
async function computeMediaHash(mediaUrl) {
  if (!mediaUrl || !/^https?:\/\//i.test(mediaUrl)) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(mediaUrl, { signal: ctrl.signal, redirect: 'follow' });
    clearTimeout(timer);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return crypto.createHash('md5').update(buf).digest('hex');
  } catch { return null; }
}
function runCreativeReview(c, rules, mediaHash) {
  const text = [c.title, c.content, c.landing_url, c.app_id, c.deep_link, c.media_url].join(' ');
  const reasons = [];
  let decision = 'pending'; // pending | auto_reject | auto_approve | flag
  for (const r of rules) {
    let hit = false;
    if (r.type === 'keyword' || r.type === 'sensitive_word') hit = matchText(text, r.pattern);
    else if (r.type === 'landing_domain') hit = matchDomain(domainOf(c.landing_url), r.pattern);
    else if (r.type === 'image_hash') hit = !!(mediaHash && r.pattern && mediaHash === String(r.pattern).trim().toLowerCase());
    if (!hit) continue;
    reasons.push({ id: r.id, name: r.name, type: r.type, action: r.action, severity: r.severity });
    if (r.action === 'auto_reject') decision = 'auto_reject';
    else if (r.action === 'auto_approve' && decision !== 'auto_reject') decision = 'auto_approve';
    else if (r.action === 'flag' && decision === 'pending') decision = 'flag';
  }
  return { decision, reasons };
}

// 规则管理（运营）
app.get('/api/admin/review-rules', security.requireAuth('admin'), async (req, res) => {
  try { const [rows] = await pool.query('SELECT * FROM creative_review_rules ORDER BY id DESC'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/review-rules', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: 'name 必填' });
  try {
    const [r] = await pool.query(
      'INSERT INTO creative_review_rules (name,type,pattern,action,severity,enabled) VALUES (?,?,?,?,?,?)',
      [b.name.trim(), b.type || 'keyword', String(b.pattern || ''), b.action || 'auto_reject', b.severity || 'block', b.enabled === false ? 0 : 1]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/review-rules/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const set = []; const v = [];
    ['name', 'type', 'pattern', 'action', 'severity'].forEach(f => { if (b[f] !== undefined) { set.push(f + '=?'); v.push(f === 'pattern' ? String(b[f]) : b[f]); } });
    if (b.enabled !== undefined) { set.push('enabled=?'); v.push(b.enabled ? 1 : 0); }
    if (!set.length) return res.json({ ok: true });
    v.push(id);
    await pool.query('UPDATE creative_review_rules SET ' + set.join(',') + ' WHERE id=?', v);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/review-rules/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM creative_review_rules WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 单条重新跑规则引擎
app.post('/api/creative/:id/auto-review', security.requireAuth('admin'), async (req, res) => {
  try { res.json(await autoReviewCreative(+req.params.id)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 批量对 pending/draft 素材跑规则引擎
app.post('/api/admin/review/auto-all', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT id FROM creatives WHERE creative_status IN ('draft','pending')");
    let done = 0;
    for (const r of rows || []) { await autoReviewCreative(r.id).catch(() => {}); done++; }
    res.json({ ok: true, scanned: done });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ===== 批量审核中心（P0 补齐）：单条 + 批量 + 待审列表 =====
app.post('/api/admin/review', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || '').toLowerCase();
  const id = +b.id;
  const action = String(b.action || '').toLowerCase();
  const note = String(b.note || '').trim();
  if (!['campaign', 'creative'].includes(kind)) return res.status(400).json({ error: 'kind 必须是 campaign 或 creative' });
  if (!id) return res.status(400).json({ error: 'id 必填' });
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'action 必须是 approve 或 reject' });
  try {
    if (kind === 'campaign') {
      const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [id]);
      if (!c) return res.status(404).json({ error: 'campaign not found' });
      const nextStatus = (action === 'approve') ? 'approved' : 'rejected';
      if (c.review_status === nextStatus) {
        return res.json({ ok: true, id, kind, already: true, review_status: c.review_status, advertiser: c.advertiser });
      }
      await pool.query("UPDATE adv_campaign SET review_status=?, review_note=? WHERE id=?", [nextStatus, note.slice(0, 255), id]);
      await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
        ['campaign', id, action, _auditActor(req), note.slice(0, 255)]).catch(() => {});
      res.json({ ok: true, id, kind, action, affected: 1, actor: _auditActor(req) });
    } else {
      const [[cc]] = await pool.query('SELECT id,campaign_id,creative_status FROM creatives WHERE id=?', [id]);
      if (!cc) return res.status(404).json({ error: 'creative not found' });
      const nextStatus = (action === 'approve') ? 'approved' : 'rejected';
      if (cc.creative_status === nextStatus) {
        return res.json({ ok: true, id, kind, already: true, creative_status: cc.creative_status, campaign_id: cc.campaign_id });
      }
      await pool.query("UPDATE creatives SET creative_status=? WHERE id=?", [nextStatus, id]);
      await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
        ['creative', id, action, _auditActor(req), note.slice(0, 255)]).catch(() => {});
      res.json({ ok: true, id, kind, action, affected: 1, actor: _auditActor(req) });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 审核留痕（Point 11）
app.get('/api/admin/review-audit', security.requireAuth('admin'), async (req, res) => {
  try {
    const w = []; const v = [];
    if (req.query.target_type) { w.push('target_type=?'); v.push(req.query.target_type); }
    if (req.query.target_id) { w.push('target_id=?'); v.push(+req.query.target_id); }
    const [rows] = await pool.query('SELECT * FROM review_audit_log ' + (w.length ? 'WHERE ' + w.join(' AND ') : '') + ' ORDER BY id DESC LIMIT 200', v);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 待审列表：?kind=campaign → adv_campaign 中 review_status='pending'；?kind=creative → creatives 中 creative_status IN ('draft','pending')
app.get('/api/admin/review/pending', security.requireAuth('admin'), async (req, res) => {
  const kind = String(req.query.kind || 'campaign').toLowerCase();
  const limit = Math.min(500, Number(req.query.limit) || 100);
  try {
    if (kind === 'creative') {
      const [rows] = await pool.query(
        "SELECT id,campaign_id,advertiser,creative_status,format,title FROM creatives WHERE creative_status IN ('draft','pending') ORDER BY id DESC LIMIT ?",
        [limit]);
      res.json(rows);
    } else {
      const [rows] = await pool.query(
        "SELECT id,name,advertiser,app_category,review_status,review_note,status FROM adv_campaign WHERE review_status='pending' ORDER BY id DESC LIMIT ?",
        [limit]);
      res.json(rows);
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 批量审核：不传 ids 则审核全部 pending；传 ids 数组则只审核这些
// 幂等：只处理仍为 pending/draft 的行，已 approved/rejected 自动跳过
app.post('/api/admin/review/batch', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || '').toLowerCase();
  const action = String(b.action || '').toLowerCase();
  const note = String(b.note || '').trim();
  const ids = Array.isArray(b.ids) ? b.ids.map(x => +x).filter(x => x > 0) : null;
  if (!['campaign', 'creative'].includes(kind)) return res.status(400).json({ error: 'kind 必须是 campaign 或 creative' });
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'action 必须是 approve 或 reject' });
  try {
    const nextStatus = (action === 'approve') ? 'approved' : 'rejected';
    let affected = 0;
    let target_ids = [];
    if (kind === 'campaign') {
      const ph = ids ? ('IN (' + ids.map(() => '?').join(',') + ')') : '';
      const where = "WHERE review_status='pending'" + (ph ? ' AND id ' + ph : '');
      const [r] = await pool.query('UPDATE adv_campaign SET review_status=?, review_note=? ' + where, [nextStatus, note.slice(0, 255), ...(ids || [])]);
      affected = r.affectedRows;
      const [idRows] = ids
        ? await pool.query('SELECT id FROM adv_campaign WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids)
        : await pool.query("SELECT id FROM adv_campaign WHERE review_status=?", [nextStatus]);
      target_ids = (idRows || []).map(x => x.id).slice(0, 50);
    } else {
      const ph = ids ? ('IN (' + ids.map(() => '?').join(',') + ')') : '';
      const where = "WHERE creative_status IN ('draft','pending')" + (ph ? ' AND id ' + ph : '');
      const [r] = await pool.query("UPDATE creatives SET creative_status=? " + where, [nextStatus, ...(ids || [])]);
      affected = r.affectedRows;
      const [idRows] = ids
        ? await pool.query('SELECT id FROM creatives WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids)
        : await pool.query("SELECT id FROM creatives WHERE creative_status=?", [nextStatus]);
      target_ids = (idRows || []).map(x => x.id).slice(0, 50);
    }
    const target_type = (kind === 'campaign') ? 'campaign' : 'creative';
    const batchNote = (note || ('batch-' + action)).slice(0, 255);
    for (const tid of target_ids) {
      await pool.query(
        "INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
        [target_type, tid, action, _auditActor(req), batchNote]).catch(() => {});
    }
    res.json({ ok: true, kind, action, affected, scanned: target_ids.length, actor: _auditActor(req) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

}
async function autoReviewCreative(id) {
  const [[c]] = await pool.query('SELECT * FROM creatives WHERE id=?', [id]);
  if (!c) return { ok: false, error: 'creative not found' };
  const rules = await loadReviewRules();
  const mediaHash = await computeMediaHash(c.media_url);
  if (mediaHash) await pool.query('UPDATE creatives SET media_hash=? WHERE id=?', [mediaHash, id]).catch(() => {});
  const { decision, reasons } = runCreativeReview(c, rules, mediaHash);
  let status = c.creative_status, note = '', flagged = 0;
  if (decision === 'auto_reject') { status = 'rejected'; note = '规则引擎自动驳回：' + reasons.map(r => r.name).join('; '); }
  else if (decision === 'auto_approve') { status = 'approved'; note = '规则引擎自动通过：' + reasons.map(r => r.name).join('; '); }
  else if (decision === 'flag') { flagged = 1; status = 'pending'; note = '规则命中需人工复核：' + reasons.map(r => r.name).join('; '); }
  await pool.query('UPDATE creatives SET creative_status=?, review_note=?, review_flagged=?, review_matched=? WHERE id=?',
    [status, note, flagged, JSON.stringify(reasons), id]);
  if (c.campaign_id) creativeAb.bust(Number(c.campaign_id) || 0);
  const actor = decision === 'pending' ? 'rule-engine:manual' : 'rule-engine';
  await pool.query('INSERT INTO review_audit_log (target_type,target_id,action,actor,note) VALUES (?,?,?,?,?)',
    ['creative', id, decision === 'pending' ? 'auto_pending' : decision, actor, note]);
  return { ok: true, decision, status, reasons, mediaHash };
}

function _auditActor(req) {
  const u = (req.account && (req.account.u || req.account.s)) || 'admin';
  const t = (req.account && req.account.t) || 'admin';
  return (t === 'admin') ? u : (t + ':' + u);
}

module.exports = { mount, autoReviewCreative, _auditActor };
