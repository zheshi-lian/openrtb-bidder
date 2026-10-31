// protocol/ —— 私有协议适配层（P1-6，2026-10-31）
//
// 背景：此前全仓库没有任何入站私有协议翻译——AppLovin / Pangle（穿山甲）的私有竞价
// 请求字段（adunit/aid、ad_slots[].ad_type、oaid…）与内部特征结构（app_category /
// ad_type / country / os …）之间没有映射层，bid_kernel 的特征工程只能吃自家 OpenRTB 字段。
//
// 结构：
//   protocol/applovin.js —— AppLovin MAX / ALX 私有字段 → 内部结构
//   protocol/pangle.js   —— Pangle（穿山甲）私有字段 → 内部结构
//   protocol/index.js    —— detect + normalize 统一入口（本文件）
//
// 归一化输出（对齐 bid_kernel 特征工程消费的字段，见 bid_kernel.js §特征）：
// {
//   partner, request: { id, tmax, test },
//   imp:      { id, ad_type, w, h, floor_cny, placement, duration },
//   app:      { bundle, name, domain, cats },
//   device:   { platform, os, osv, make, model, language, ua, ip, w, h, network },
//   geo:      { country, lat, lon },
//   user:     { id },
//   features: { ad_type, bundle, app_category, cats, country, os, model, ua },
//   unmapped: [ 'partner 原始字段路径，未进内部结构（供接入方自查，不静默丢弃）' ],
// }
//
// 纪律：纯函数、不落库；未识别的字段进 unmapped 不丢弃（与"报表自己招认"同一口径）。

const adapters = {
  applovin: require('./applovin'),
  pangle: require('./pangle'),
};

function detect(headers, body) {
  const h = {};
  for (const k of Object.keys(headers || {})) h[String(k).toLowerCase()] = String(headers[k] || '');
  for (const name of Object.keys(adapters)) {
    if (adapters[name].detect(h, body)) return name;
  }
  return null;
}

/**
 * 归一化一个私有协议竞价请求。
 * @param {string} partner 'applovin' | 'pangle'（省略时自动 detect，失败返回 {ok:false,reason:'UNKNOWN_PARTNER'}）
 * @param {object} body 私有格式请求体
 * @param {object} [defaults] { publisher, placement } 等平台侧上下文
 */
function normalize(partner, body, defaults) {
  const b = body && typeof body === 'object' ? body : null;
  if (!b) return { ok: false, reason: 'EMPTY_BODY' };
  const name = partner && adapters[partner] ? partner : detect({}, b);
  if (!name) return { ok: false, reason: 'UNKNOWN_PARTNER', hint: '传 partner=applovin|pangle，或确认请求体含该家私有字段' };
  try {
    const out = adapters[name].normalize(b, defaults || {});
    out.partner = name;
    out.normalized_at = new Date().toISOString();
    return Object.assign({ ok: true }, out);
  } catch (e) {
    return { ok: false, reason: 'NORMALIZE_FAILED', error: e.message };
  }
}

// 每家一份样例请求（验收/联调用：贴进 /api/protocol/normalize 立即能拿到归一化结果）
function samples() {
  const out = {};
  for (const name of Object.keys(adapters)) out[name] = adapters[name].SAMPLE;
  return out;
}

// 归一化结果 → 内部 OpenRTB 2.6 请求体：私有协议直连流量在竞价入口转成 br 后
// 走同一套拍卖（bid_kernel 的特征工程只认 OpenRTB 字段，翻译在这里收口）。
// 品类进 app.cat + imp[0].ext.cat（bid_kernel 的 ctxCats 两处都读）；形态进
// imp[0].ext.ad_type，并按形态补 banner/video/instl 桩，保证下游格式判定不空转。
function toOpenRTB(norm) {
  if (!norm || !norm.ok) return null;
  const cats = Array.isArray(norm.app.cats) ? norm.app.cats : [];
  const placement = String(norm.imp.placement || '');
  const impExt = {
    ad_type: norm.imp.ad_type || 'banner',
    cat: cats, cats,
    partner: norm.partner,
  };
  if (placement) { impExt.ad_unit_id = placement; }
  if (norm.features && norm.features.partner_ext) impExt.partner_ext = norm.features.partner_ext;
  const imp = { id: norm.imp.id || '1', tagid: placement, bidfloor: Number(norm.imp.floor_cny) || 0, secure: 1, ext: impExt };
  const at = impExt.ad_type;
  if (at === 'banner' && (norm.imp.w || norm.imp.h)) imp.banner = { w: norm.imp.w || 0, h: norm.imp.h || 0 };
  if (at === 'rewarded') imp.video = { w: norm.imp.w || 640, h: norm.imp.h || 480, mimes: ['video/mp4', 'video/webm'],
    protocols: [2, 3, 5, 6], linearity: 1, minduration: 5, maxduration: Number(norm.imp.duration) || 30, skip: 0 };
  if (at === 'interstitial') imp.instl = 1;
  const out = {
    id: norm.request.id || ('proto-' + Date.now()),
    imp: [imp],
    app: { bundle: norm.app.bundle || '', name: norm.app.name || '', cat: cats },
    device: {
      ua: norm.device.ua || '', ip: norm.device.ip || '',
      geo: { country: norm.geo.country || '', lat: norm.geo.lat || undefined, lon: norm.geo.lon || undefined },
      os: norm.device.platform || norm.device.os || '', osv: norm.device.osv || '',
      make: norm.device.make || '', model: norm.device.model || '',
      language: norm.device.language || '', w: norm.device.w || undefined, h: norm.device.h || undefined,
    },
    ext: { protocol: { partner: norm.partner, from: 'private_adapter', unmapped_count: (norm.unmapped || []).length } },
  };
  if (norm.request.tmax) out.tmax = norm.request.tmax;
  if (norm.request.test) { out.test = 1; out.ext.test = 1; }
  if (norm.user.id) out.user = { id: norm.user.id };
  return out;
}

module.exports = { detect, normalize, samples, toOpenRTB, partners: Object.keys(adapters) };
