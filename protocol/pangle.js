// protocol/pangle.js —— Pangle（穿山甲 / ByteDance）私有字段 → 内部结构
//
// 映射依据：Pangle Open Ad Platform RTB 接入文档字段。
// 私有标记：请求体携带 request_id + ad_slots[]（slot_id / ad_type），设备标识 oaid/udid。
// 广告类型词表（ad_type）：reward_video / fullscreen_video / banner / native / splash。
// 未在文档里的字段一律进 unmapped，不静默丢弃。

const AD_TYPE_MAP = {
  banner: 'banner',
  reward_video: 'rewarded', rewarded_video: 'rewarded',
  fullscreen_video: 'interstitial', interstitial: 'interstitial',
  native: 'native',
  splash: 'splash',
};

function s(v) { return String(v == null ? '' : v).trim(); }

function detect(headers, body) {
  if (headers && headers['x-pangle-signature']) return true;
  if (!body || typeof body !== 'object') return false;
  if (Array.isArray(body.ad_slots) && (s(body.request_id) || s(body.app_id) || body.app)) return true;
  return /pangle|openadsdk/i.test(s(body.sdk_version) + ' ' + s(body.source));
}

function normalize(b, defaults) {
  const unmapped = [];
  const dev = b.device || {};
  const app = b.app || {};
  const geo = (dev.geo || b.geo || {});
  const slotRaw = (Array.isArray(b.ad_slots) && b.ad_slots[0]) || {};
  const format = AD_TYPE_MAP[String(slotRaw.ad_type || '').toLowerCase()] || '';
  if (s(slotRaw.ad_type) && !format) unmapped.push('ad_slots[0].ad_type=' + s(slotRaw.ad_type));

  const out = {
    request: { id: s(b.request_id || b.id), tmax: Number(b.tmax) || 0, test: Number(b.test) ? 1 : 0 },
    imp: {
      id: s(slotRaw.slot_id || b.request_id || '1'),
      ad_type: format || 'native',
      w: Number(slotRaw.width || dev.screen_width) || 0,
      h: Number(slotRaw.height || dev.screen_height) || 0,
      floor_cny: Number(slotRaw.bidfloor || slotRaw.floor || b.bidfloor) || 0,
      placement: s(slotRaw.slot_id),
      duration: Number(slotRaw.duration) || 0,
    },
    app: {
      bundle: s(app.bundle_id || b.bundle),
      name: s(app.app_name),
      domain: s(app.domain),
      cats: Array.isArray(app.cat) ? app.cat.map(String) : (s(app.cat) ? [s(app.cat)] : []),
    },
    device: {
      platform: String(dev.platform || '').toLowerCase() === 'ios' ? 'ios'
        : (String(dev.platform || '').toLowerCase() === 'android' ? 'android' : s(dev.platform).toLowerCase()),
      os: s(dev.platform), osv: s(dev.os_version),
      make: s(dev.device_brand || dev.brand), model: s(dev.device_model || dev.model),
      language: s(dev.language),
      ua: s(dev.ua), ip: s(dev.ip || (b.user && b.user.ip)),
      w: Number(dev.screen_width) || 0, h: Number(dev.screen_height) || 0,
      network: s(dev.network_type || dev.network),
    },
    geo: {
      country: s(geo.country_code || geo.country || dev.country).toUpperCase(),
      lat: Number(geo.lat) || null, lon: Number(geo.lon) || null,
    },
    user: { id: s(dev.oaid || dev.idfa || dev.udid || (b.user && b.user.udid)) },
    features: {},
    unmapped,
  };
  // 平台侧上下文（我们的 publisher / placement）优先于请求体
  out.imp.placement = s(defaults.placement) || out.imp.placement;
  out.features = {
    ad_type: out.imp.ad_type,
    bundle: out.app.bundle,
    app_category: out.app.cats[0] || '',
    cats: out.app.cats,
    country: out.geo.country,
    os: out.device.platform,
    model: out.device.model,
    ua: out.device.ua,
    keyword: s(b.keywords || (b.user && b.user.keywords)),
    // Pangle 私有：slot_id / app_id / oaid 原样透传进扩展位，供报表与对账
    partner_ext: {
      pangle_slot_id: s(slotRaw.slot_id), pangle_app_id: s(app.app_id || b.app_id),
      oaid: s(dev.oaid), udid: s(dev.udid), auto_play: Number(slotRaw.auto_play) || 0,
    },
  };
  for (const k of ['version', 'click_type', 'orientation', 'paywall']) {
    if (b[k] != null || slotRaw[k] != null) unmapped.push(k + '=' + s(slotRaw[k] != null ? slotRaw[k] : b[k]).slice(0, 80));
  }
  return out;
}

const SAMPLE = {
  request_id: 'pangle-demo-req-001',
  version: '1.1',
  app: { app_id: 'pangle-app-5678', app_name: 'DellAI 演示', bundle_id: 'com.dellai.demo', cat: ['IAB3'] },
  ad_slots: [{ slot_id: '9ab7776', ad_type: 'reward_video', duration: 15, auto_play: 1, bidfloor: 0.8 }],
  device: {
    platform: 'android', os_version: '12', device_brand: 'HUAWEI', device_model: 'Mate 40',
    language: 'zh', network_type: 'wifi', oaid: 'oaid-demo-000', udid: 'udid-demo-000',
    ua: 'Mozilla/5.0 (Linux; Android 12) PangleSDK/5.0', ip: '5.6.7.8',
    screen_width: 1080, screen_height: 2340,
    geo: { country_code: 'CN', lat: 39.9, lon: 116.4 },
  },
  user: { udid: 'udid-demo-000' },
};

module.exports = { partner: 'pangle', detect, normalize, SAMPLE };
