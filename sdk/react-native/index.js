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

import { Platform, Dimensions } from 'react-native';

const DEFAULT_ENDPOINT = 'https://dellai.xyz/ssp/bid';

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

  /** 请求广告；无填充返回 null */
  async load(format = 'banner', { cat = '', floorCny = 1 } = {}) {
    const fp = this._fp();
    const { width, height } = Dimensions.get('window');
    const body = {
      id: rid(),
      at: 2,
      cur: ['CNY'],
      imp: [{
        id: 'imp1',
        // 注意：本平台 bidfloor 单位是「元/千次」不是 micros（对接最易踩的坑）
        bidfloor: floorCny,
        ext: { ad_unit_id: this.adUnitId, ad_type: format, cat, device_fp: fp },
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

function hashCode(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = (h << 5) - h + s.charCodeAt(i); h |= 0; }
  return h;
}
