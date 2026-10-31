// AppLink React Native Ads SDK · version 0.9.0（版本真源：仓库 sdk_version.js PLATFORM_VERSIONS.react_native；升级时两处同步）
// index.js —— React Native 接入参考实现（零依赖，用内置 fetch）
//
// 与原生 SDK 同语义：POST /ssp/bid（OpenRTB 2.6 简化）→ 取 adm 用 WebView 渲染 →
// 曝光/点击上报 → 激励视频发奖必须由服务端走 /s2s/reward 裁决（客户端不可信）。
//
// 用法：
//   import AppLinkAds from './applink-ads';
//   const ads = new AppLinkAds({ publisher: 'your.domain.com', adUnitId: 'au_xxx' });
//   const bid = await ads.load('banner');
//   if (bid) { <WebView source={{ html: bid.adm }} />; ads.impression(); }
//
// AI 原生位（ai_*）：阶段判定在服务端做，判据是端侧信号，随 load() 传入
//   const bid = await ads.load('ai_result', { aiSignals: AiSignals.done({ turn: 6, depth: 0.9 }) });

import { Platform, Dimensions } from 'react-native';

const DEFAULT_ENDPOINT = 'https://dellai.xyz/ssp/bid';

/**
 * AI 应用原生位的端侧交互信号（2026-10-31 新增）。
 * ai_* 形态按"用户此刻处在任务哪个阶段"下发，判据就是这 9 个值：不传 = 退到默认形态，效果打折。
 * ⚠ 红线：只允许数值与枚举，绝不能带对话原文 / prompt / 生成内容——
 *   服务端发现 content / text / prompt / transcript 等键会【整包拒绝】本次信号。
 * 字段名与服务端 normalize() 严格一致，不要自造简写（turn / depth 之类不会被识别）。
 */
export class AiSignals {
  constructor(o = {}) {
    this.session_turn_count = o.turn ?? 0;                                   // 0–100
    this.task_completion_depth = o.depth ?? 0;                               // 0–1
    this.content_generation_engagement = o.engagement ?? 0;                  // 0–1
    this.session_duration_sec = o.durationSec ?? 0;                          // 0–7200
    this.retry_count = o.retry ?? 0;                                         // 0–20
    this.tool_invocation_count = o.toolCalls ?? 0;                           // 0–50
    this.generated_units_bucket = o.unitsBucket ?? 0;                        // 0–4
    this.edit_ratio = o.editRatio ?? 0;                                      // 0–1
    this.modality = ['text', 'image', 'audio', 'video', 'mixed'].includes(o.modality) ? o.modality : 'text';
  }
  /** 便捷构造：任务刚完成（AI 应用的最佳变现窗口 —— 意图最强、打断成本最低） */
  static done(o = {}) { return new AiSignals({ depth: 0.9, engagement: 0.7, turn: 6, ...o }); }
  /** 便捷构造：生成中（推荐内容旁的赞助提示 ai_hint，不构成打断） */
  static generating(o = {}) { return new AiSignals({ depth: 0.45, engagement: 0.7, turn: 4, ...o }); }
  toJSON() { return { ...this }; }
}

function rid() {
  return 'rn-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
}

export default class AppLinkAds {
  constructor({ publisher, adUnitId, endpoint = DEFAULT_ENDPOINT, country = 'CN', timeoutMs = 3000 } = {}) {
    if (!publisher || !adUnitId) throw new Error('publisher 与 adUnitId 必填（在「应用与版位」创建后获得）');
    this.publisher = publisher;
    this.adUnitId = adUnitId;
    this.endpoint = endpoint;
    this.country = country;
    this.timeoutMs = timeoutMs;
    this._last = null;
  }

  _fp() {
    // 稳定设备指纹：不要上传 IDFA/GAID 原始值
    return 'rn-' + Math.abs(hashCode(JSON.stringify({ p: Platform.OS, v: Platform.Version }))).toString(36);
  }

  /**
   * 请求广告；无填充返回 null
   * @param {string} format 广告形态（ai_result / ai_inline / ai_hint / ai_followup / ai_task / ai_reward …）
   * @param {object} [opts.aiSignals] AI 原生位端侧信号（见文件头 AiSignals）。
   *   阶段判定在服务端做，判据就是这 9 个值——不传 = 服务端不知道阶段 = 退到默认形态，效果打折。
   */
  async load(format = 'banner', { cat = '', floorCny = 1, aiSignals = null } = {}) {
    const fp = this._fp();
    const { width, height } = Dimensions.get('window');
    // imp.ext.ai_signals：键名与 Web SDK（pub_sdk.js）一致，服务端读的就是这个
    const impExt = { ad_unit_id: this.adUnitId, ad_type: format, cat, device_fp: fp };
    if (aiSignals && typeof aiSignals === 'object' && Object.keys(aiSignals).length) impExt.ai_signals = aiSignals;
    const body = {
      id: rid(),
      at: 2,
      cur: ['CNY'],
      imp: [{
        id: 'imp1',
        // 注意：本平台 bidfloor 单位是「元/千次」不是 micros（对接最易踩的坑）
        bidfloor: floorCny,
        ext: impExt,
      }],
      site: { domain: this.publisher, page: `https://${this.publisher}/` },
      device: {
        ua: `ReactNative/${Platform.Version} (${Platform.OS})`,
        os: Platform.OS === 'ios' ? 'iOS' : 'Android',
        osv: String(Platform.Version),
        devicetype: 1,
        w: Math.round(width), h: Math.round(height),
        geo: { country: this.country },
        ext: { fp },
      },
      user: { id: '' },
    };
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), this.timeoutMs) : null;
    try {
      const r = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!r.ok) return null;
      const j = await r.json();
      const seat = (j.seatbid || [])[0];
      const b = seat && (seat.bid || [])[0];
      if (!b) return null;
      const ext = b.ext || {};
      this._last = {
        impId: b.impid,
        adm: b.adm || '',
        priceMicros: Number(b.price) || 0,
        priceCny: (Number(b.price) || 0) / 1e6,
        format: ext.ad_format || format,
        admType: ext.adm_type || 'html',
        freqCap: Number(ext.freq_cap) || 0,
        refreshInterval: Number(ext.refresh_interval) || 0,
        size: ext.size || '',
        nurl: b.nurl || '',
      };
      return this._last;
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 曝光上报：优先标准 nurl（媒体自证成交），无 nurl 时回落 /ssp/imp */
  async impression() {
    const b = this._last;
    if (!b) return;
    if (b.nurl) {
      const url = b.nurl
        .replace('${AUCTION_PRICE}', (b.priceMicros / 1000).toFixed(6))
        .replace('${AUCTION_TIME}', String(Date.now()));
      await fetch(url).catch(() => {});
      return;
    }
    await fetch(`${this.endpoint.replace('/ssp/bid', '/ssp/imp')}?imp=${encodeURIComponent(b.impId)}&price=${b.priceMicros}&pub=${encodeURIComponent(this.publisher)}`).catch(() => {});
  }

  async click() {
    const b = this._last;
    if (!b) return;
    await fetch(`${this.endpoint.replace('/ssp/bid', '/ssp/click')}?imp=${encodeURIComponent(b.impId)}&cid=0&pub=${encodeURIComponent(this.publisher)}`).catch(() => {});
  }

  /**
   * 激励视频：只上报观看证据，发奖由服务端 POST /s2s/reward（HMAC 签名）裁决。
   * serverCall 为你的服务端封装，内部完成 HMAC-SHA256(api_key, "$impId|$cid|$watchedMs|$durationMs|$ts")。
   */
  async requestReward({ impId, cid, watchedMs, durationMs, serverCall }) {
    if (typeof serverCall !== 'function') throw new Error('必须提供 serverCall（服务端签名回调）');
    const res = await serverCall({ impid: impId, cid, publisher: this.publisher, watchedMs, durationMs, ts: Date.now() });
    return !!(res && res.granted);
  }
}

/**
 * AppLinkAnalytics —— RN 端行为事件采集（→ /api/sdk/collect）。
 * 与 Android EventTracker / iOS AppLinkAnalytics / Flutter AppLinkAnalytics 同语义：
 * 批量聚合、30 分钟会话切分、失败重发、consent=false 时剥 props。
 *
 * ⚠ X-Api-Key 用媒体后台 api_key；若该 key 有敏感能力（收款等），请让自有服务端代理上报。
 *
 * 用法：
 *   import { AppLinkAnalytics } from './applink-ads';
 *   const an = new AppLinkAnalytics({ apiKey: 'pub_xxx', bundle: 'com.example.app' });
 *   an.track('level_up', { level: 12 });
 */
export class AppLinkAnalytics {
  constructor({ apiKey, bundle, endpoint = 'https://dellai.xyz/api/sdk/collect', personalize = true, publisher = '' } = {}) {
    if (!apiKey) throw new Error('apiKey 必填（媒体后台 api_key）');
    this.apiKey = apiKey;
    this.bundle = bundle || publisher || '';
    this.endpoint = endpoint;
    this.personalize = personalize;
    this._queue = [];
    this._sid = AppLinkAnalytics._sid();
    this._last = Date.now();
    this._put('session_start', { session: this._sid });
    this._timer = setInterval(() => this.flush(), 30000);
    if (this._timer.unref) this._timer.unref();
  }

  static _sid() { return (Date.now().toString(36) + Math.random().toString(36).slice(2, 12)); }

  /** 显式切新会话；不调也会按 30 分钟空档自动切 */
  newSession() {
    this._sid = AppLinkAnalytics._sid();
    this._last = Date.now();
    this._put('session_start', { session: this._sid });
    return this._sid;
  }

  track(event, props = {}) {
    const name = String(event || '').toLowerCase().trim();
    if (!/^[a-z][a-z0-9_\-.:]{1,63}$/.test(name)) return;
    if (Date.now() - this._last > 30 * 60 * 1000) this.newSession();
    this._last = Date.now();
    this._put(name, this.personalize ? props : {});
    if (this._queue.length >= 50) this.flush();
  }

  trackImpression(impId, cid = '') { this.track('ad_impression', cid ? { imp_id: impId, cid } : { imp_id: impId }); }
  trackPurchase(value, currency = 'CNY', sku = null) { this.track('purchase', sku ? { value, currency, sku } : { value, currency }); }

  /** 立即上报；返回是否成功（失败整批放回队首，下周期重试） */
  async flush() {
    if (!this._queue.length || !this.apiKey) return true;
    const batch = this._queue.slice();
    this._queue.length = 0;
    const payload = {
      bundle: this.bundle,
      fp: this._fp(),
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      attrs: {
        os: Platform.OS === 'ios' ? 'iOS' : 'Android',
        osv: String(Platform.Version),
      },
      session_id: this._sid,
      events: batch,
      consent: this.personalize,
      source: 'react-native-sdk/1.1.0',
    };
    try {
      const r = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': this.apiKey },
        body: JSON.stringify(payload),
      });
      if (r.ok) return true;
    } catch (e) {}
    this._queue.unshift(...batch);
    while (this._queue.length > 500) this._queue.shift();
    return false;
  }

  dispose() { if (this._timer) clearInterval(this._timer); this._timer = null; }

  _put(name, props) {
    this._queue.push({ event: name, props, ts: Date.now() });
    while (this._queue.length > 500) this._queue.shift();
  }

  _fp() {
    // 稳定哈希：不传 IDFA/GAID 原始值；接入方可注入 device_info 特征增强
    return 'rn' + Math.abs(hashCode(`${Platform.OS}|${Platform.Version}|${this.bundle}`)).toString(36);
  }
}

function hashCode(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = (h << 5) - h + s.charCodeAt(i); h |= 0; }
  return h;
}
