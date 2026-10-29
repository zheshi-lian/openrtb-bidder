/**
 * creative_spec.js —— 素材规格单一事实源（体积 / 时长 / 尺寸 / 类型）
 * ---------------------------------------------------------------------------
 * 为什么抽出来：此前规格规则散在两处且互相不一致 ——
 *   服务端 routes_creative_review.validateCreativeSpec（体积/时长/playable）
 *   前端 adv-media.precheckCreative（自己抄了一份：push 上限写 50KB，服务端是 100KB）
 * 结果就是"页面说合格、服务端 400"或反过来，客户只能等审核驳回才知道不合规格。
 *
 * 现在两边（含新增的 /api/creative-lib/spec 与 /spec-check）都读这一份：
 *   · 前端用 GET /api/creative-lib/spec 拿规则做即时提示
 *   · 提交时服务端用同一个 checkCreative() 拦截
 * 改规格只改这里。
 */
const CREATIVE_SPEC = {
  banner: { maxBytes: 500 * 1024, maxDur: 0, sizes: [[320, 50], [300, 250], [728, 90], [468, 60], [320, 100], [970, 250]], note: 'banner 建议 320×50 / 300×250 / 728×90' },
  mrec: { maxBytes: 500 * 1024, maxDur: 0, sizes: [[300, 250]], note: 'mrec 固定 300×250' },
  native: { maxBytes: 500 * 1024, maxDur: 0, note: '原生自适应，无强制尺寸' },
  icon: { maxBytes: 100 * 1024, maxDur: 0, sizes: [[192, 192], [128, 128], [96, 96], [512, 512]], note: 'icon 用正方形，推荐 192×192' },
  push: { maxBytes: 100 * 1024, maxDur: 0, note: 'Push 为系统通知，无尺寸' },
  float: { maxBytes: 500 * 1024, maxDur: 0, note: '浮标自适应' },
  view: { maxBytes: 500 * 1024, maxDur: 0, note: '信息流自适应' },
  interstitial: { maxBytes: 8 * 1024 * 1024, maxDur: 30, ratio: [[0.4, 0.8], [1.3, 1.9]], note: '插屏建议竖版 9:16 或横版 16:9' },
  splash: { maxBytes: 3 * 1024 * 1024, maxDur: 15, ratio: [[0.4, 0.8], [1.3, 1.9]], note: '开屏建议竖版 9:16' },
  app_open: { maxBytes: 3 * 1024 * 1024, maxDur: 15, ratio: [[0.4, 0.8], [1.3, 1.9]], note: '开屏建议竖版 9:16' },
  rewarded: { maxBytes: 8 * 1024 * 1024, maxDur: 60, ratio: [[0.4, 0.8], [1.3, 1.9]], note: '激励视频建议竖版 9:16' },
  video: { maxBytes: 8 * 1024 * 1024, maxDur: 60, ratio: [[0.4, 0.8], [1.3, 1.9]], note: '视频建议 9:16 或 16:9' },
  // 试玩广告：HTML5 单文件包，行业惯例 ≤2MB（超出会显著拖慢加载、拉低完玩率）
  playable: { maxBytes: 2 * 1024 * 1024, maxDur: 60, note: '试玩广告 ≤2MB，content 必须是完整 HTML 文档' },
  interactive: { maxBytes: 2 * 1024 * 1024, maxDur: 60, note: '互动广告 ≤2MB' },
  any: { maxBytes: 8 * 1024 * 1024, maxDur: 60, note: '通用兜底形态' },
};

function specOf(fmt) {
  return CREATIVE_SPEC[String(fmt || '').toLowerCase()] || CREATIVE_SPEC.banner;
}

/**
 * 规格校验（服务端拦截 + 前端即时提示共用）
 * @returns {{errors:string[], warns:string[]}} errors 会 400；warns 只提示
 */
function checkCreative(b, fmt) {
  const f = String(fmt || 'banner').toLowerCase();
  const spec = specOf(f);
  const errors = [], warns = [];

  // ① 体积
  const fs = Number(b.file_size) || 0;
  if (fs > 0 && spec.maxBytes && fs > spec.maxBytes) {
    errors.push('文件大小 ' + Math.round(fs / 1024) + 'KB 超过 ' + f + ' 上限 ' + Math.round(spec.maxBytes / 1024) + 'KB');
  } else if (fs > 0 && spec.maxBytes && fs > spec.maxBytes * 0.8) {
    warns.push('文件大小 ' + Math.round(fs / 1024) + 'KB 接近上限 ' + Math.round(spec.maxBytes / 1024) + 'KB');
  }

  // ② 时长
  const dur = Number(b.duration_sec) || 0;
  if (dur > 0 && !spec.maxDur) errors.push('format=' + f + ' 不支持视频时长');
  else if (dur > 0 && dur > spec.maxDur) errors.push('视频时长 ' + dur + 's 超过 ' + f + ' 上限 ' + spec.maxDur + 's');
  else if (dur > 0 && spec.maxDur && dur > spec.maxDur * 0.8) warns.push('视频时长 ' + dur + 's 接近上限 ' + spec.maxDur + 's');

  // ③ 尺寸：只在宽高都填了才判 —— 填 0 表示"未测 / 自适应"，不能拿 0 当违规
  const w = Number(b.width) || 0, h = Number(b.height) || 0;
  if (w > 0 && h > 0) {
    if (spec.sizes) {
      const hit = spec.sizes.some(s => s[0] === w && s[1] === h);
      if (!hit) errors.push('尺寸 ' + w + '×' + h + ' 不在 ' + f + ' 允许范围内（' + spec.sizes.map(s => s[0] + '×' + s[1]).join(' / ') + '）');
    } else if (spec.ratio) {
      const r = w / h;
      const okRatio = spec.ratio.some(rg => r >= rg[0] && r <= rg[1]);
      if (!okRatio) errors.push('宽高比 ' + r.toFixed(2) + '（' + w + '×' + h + '）不像 ' + f + ' 的竖版 9:16 或横版 16:9');
    }
  }

  // ④ 试玩广告必须是完整 HTML5 文档，否则 SDK 无法全屏加载
  if (f === 'playable') {
    const c = String(b.content || '');
    if (!c && !b.media_url) errors.push('试玩广告 playable 必须提供完整 HTML5 内容（content）或包体地址（media_url）');
    if (c && !/<html[\s>]|<!doctype/i.test(c)) errors.push('试玩广告 content 必须是完整 HTML 文档（以 <!doctype html> 或 <html> 开头），当前是片段');
  }

  // ⑤ VAST
  const vv = String(b.vast_version || '').trim();
  if (vv && ['3.0', '4.0', '3', '4'].indexOf(vv) < 0) errors.push('VAST 版本仅支持 3.0 / 4.0');
  if (vv === '4.0' && !Number(b.omid)) warns.push('VAST 4.0 建议开启 OMID（可见性测量）');

  // ⑥ 落地页（不阻断：缺落地页影响转化但不影响能否投放）
  const lt = String(b.landing_type || 'h5').trim().toLowerCase();
  if (['h5', 'appstore', 'ul', 'dl'].indexOf(lt) < 0) errors.push('落地页类型仅支持 h5 / appstore / ul / dl');
  const land = String(b.landing_url || '').trim();
  if (!land) warns.push('未填落地页：点击后无处可去，转化也无法归因');
  else if (!/^https:\/\//i.test(land)) warns.push('落地页建议用 https://');

  return { errors: errors, warns: warns };
}

// 兼容旧调用方：只返回第一条错误（原 validateCreativeSpec 的契约是 string|null）
function validateCreativeSpec(b, fmt) {
  const r = checkCreative(b, fmt);
  return r.errors.length ? r.errors[0] : null;
}

// 供 GET /api/creative-lib/spec 输出：把字节/秒换算成人能读的 KB/s，并带上尺寸规则
function specGuide() {
  const out = {};
  Object.keys(CREATIVE_SPEC).forEach(k => {
    const s = CREATIVE_SPEC[k];
    out[k] = {
      max_kb: Math.round(s.maxBytes / 1024),
      max_dur_sec: s.maxDur,
      sizes: s.sizes ? s.sizes.map(x => x[0] + '×' + x[1]) : null,
      ratio: s.ratio || null,
      note: s.note || '',
    };
  });
  return out;
}

module.exports = { CREATIVE_SPEC, specOf, checkCreative, validateCreativeSpec, specGuide };
