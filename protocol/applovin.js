// protocol/applovin.js —— AppLovin MAX / ALX 私有字段 → 内部结构
//
// 映射依据：AppLovin MAX S2S / AppLovin Exchange(ALX) 文档字段。
// 私有标记：MAX S2S 请求体携带 adunit（MAX Ad Unit ID）与 aid（App ID）；
// 限广告跟踪用 le（limit event tracking），设备标识 gaid/idfa。
// 格式词表：BANNER / INTER / NATIVE / REWARDED（大小写不敏感）。
// 未在文档里的字段一律进 unmapped，不静默丢弃。

const FORMAT_MAP = {
  banner: 'banner', bnr: 'banner',
  inter: 'interstitial', interstitial: 'interstitial',
  native: 'native', ntv: 'native',
  rewarded: 'rewarded', rwrd: 'rewarded', video: 'rewarded',
  splash: 'splash', mrec: 'banner',
};

function s(v) { return String(v == null ? '' : v).trim(); }

function detect(headers, body) {
  if (headers && (headers['x-applovin-signature'] || headers['x-applovin-epk'])) return true;
  if (!body || typeof body !== 'object') return false;
  return Boolean(s(body.adunit) || s(body.aid) || s(body.ad_unit) || /applovin/i.test(s(body.sdk_version)));
}

function normalize(b, defaults) {
  const unmapped = [];
  const dev = b.device || {};
  const app = b.app || {};
  const geo = b.geo || dev.geo || {};
  const format = FORMAT_MAP[String(b.format || b.ad_format || '').toLowerCase()] || '';
  if (s(b.format || b.ad_format) && !format) unmapped.push('format=' + s(b.format || b.ad_format));

  const out = {
    request: { id: s(b.id || b.request_id), tmax: Number(b.tmax) || 0, test: Number(b.test) ? 1 : 0 },
    imp: {
      id: s(b.imp_id || b.id || '1'),
      ad_type: format || 'banner',
      w: Number(b.w || dev.screen_width) || 0,
      h: Number(b.h || dev.screen_height) || 0,
      floor_cny: Number(b.bidfloor || b.floor) || 0,
      placement: s(b.adunit || b.ad_unit || b.placement_id),
    },
    app: {
      bundle: s(b.bundle || app.bundle || app.package_name),
      name: s(app.app_name || app.name),
      domain: s(app.domain || app.url),
      cats: Array.isArray(app.cat) ? app.cat.map(String) : (s(app.cat) ? [s(app.cat)] : []),
    },
    device: {
      platform: /ios|iphone|ipad/i.test(s(dev.os)) ? 'ios' : (/android/i.test(s(dev.os)) || s(b.aid) ? 'android' : s(dev.os).toLowerCase()),
      os: s(dev.os), osv: s(dev.osv || dev.os_version),
      make: s(dev.make || dev.manufacturer), model: s(dev.model),
      language: s(dev.language || b.locale),
      ua: s(dev.user_agent || dev.ua), ip: s(dev.ip),
      w: Number(dev.screen_width) || 0, h: Number(dev.screen_height) || 0,
      network: s(dev.carrier || dev.connection_type),
    },
    geo: {
      country: s(geo.country || geo.country_code || b.country).toUpperCase(),
      lat: Number(geo.lat) || null, lon: Number(geo.lon || geo.lon) || null,
    },
    user: { id: s(b.gaid || b.idfa || (b.user && b.user.id)) },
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
    // AppLovin 私有：MAX 广告单元 ID 与 App ID 原样透传进扩展位，供报表与对账
    partner_ext: { max_ad_unit_id: s(b.adunit || b.ad_unit), applovin_app_id: s(b.aid), limit_ad_tracking: Number(b.le) ? 1 : 0 },
  };
  for (const k of ['mraid', 'omidpn', 'omidpc', 'session_id', 'click_type']) {
    if (b[k] != null) unmapped.push(k + '=' + s(b[k]).slice(0, 80));
  }
  return out;
}

const SAMPLE = {
  id: 'alx-demo-req-001',
  aid: 'demo-app-88',
  adunit: 'max-banner-001',
  format: 'BANNER',
  bidfloor: 0.4,
  tmax: 300,
  bundle: 'com.dellai.demo',
  keywords: '星座,运势',
  device: { os: 'android', osv: '13', make: 'Xiaomi', model: '2210132C', language: 'zh',
    carrier: 'CMCC', user_agent: 'Mozilla/5.0 (Linux; Android 13) MaxSdk/12.1.0', ip: '1.2.3.4',
    screen_width: 1080, screen_height: 2400 },
  geo: { country: 'CN' },
  le: 0,
};

module.exports = { partner: 'applovin', detect, normalize, SAMPLE };
