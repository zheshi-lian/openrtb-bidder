/**
 * 创意「能否被真实投放」判定的单一事实源（2026-10-30 从 server.js 提取）
 *
 * 为什么必须共享：这一判据同时被两处使用——
 *   1) 投放侧 routes_ssp.js:987  creativeFits(cr, fmt) —— 真正决定用不用广告主素材
 *   2) 素材库页面的「投放能力」标注 routes_creative_lib.js —— 告诉客户这条素材会不会被投放
 * 两处若各写一份，必然漂移；一旦漂移，就会出现最难排查、也最伤信任的一类事故：
 *   页面承诺"会投放"，实际 creativeFits 判 false → 素材压根没被投放，客户只看到一张全 0 的报表。
 *   （注：这里说的是"判据不一致"的后果；AI 原生位另有一条「字段注入」路径，
 *     会取素材文案由平台模板渲染并归因，属正常参与，见 routes_creative_lib.js 的 contributes。）
 * 因此：两边 require 同一份，禁止再写"镜像"实现。
 *
 * fmt = 广告位形态（bid request 中的形态，如 banner/native/ai_result/playable…）
 * cr  = 素材行（至少含 type/format/title/content）
 */
const aiNative = require('./ai_native');

// 平台自己生成的占位标题（赞助推广 #N / 通用形态素材 / 未命名）不算「真实文案」——
// 真实事故：广告主花钱投出去的是平台占位符「赞助推广 #61 / 由 ADX 下发的 native 广告」。
const PLACEHOLDER_TITLE_RE = /^(赞助推广|通用形态素材|未命名|无标题|广告|ad|creative)\s*#?\s*\d*$/i;

const AI_NATIVE_FORMATS = [...(aiNative.AI_FORMATS || [])];

/** 判定素材是否有「可投放的真实文案」；无则返回 null */
function creativeCopy(cr) {
  if (!cr) return null;
  const title = String(cr.title || '').trim();
  const body = String(cr.content || '').trim();
  const landingUrl = String(cr.landingUrl || cr.landing_url || '').trim();
  const isHtml = body.indexOf('<') >= 0 && body.length > 30;
  if (isHtml) return { html: true, title, body, landingUrl };
  const goodTitle = title.length >= 2 && !PLACEHOLDER_TITLE_RE.test(title);
  const goodBody = body.length >= 5 && body.length <= 200;
  if (!goodTitle && !goodBody) return null;
  return { html: false, title: goodTitle ? title : '', body: goodBody ? body : '', landingUrl };
}

/** 激励位「有真实视频源」判定（与投放侧激励路径同口径）：
 *  VAST 内容（投放侧还会再验真伪）或 mp4/m3u8/webm/mov 媒体文件 —— 有才算投放素材本体 */
function videoSourceOf(cr) {
  if (!cr) return false;
  if (/<VAST[\s>]|<InLine[\s>]/i.test(String(cr.content || ''))) return true;
  return /\.(mp4|m3u8|webm|mov)(\?|$)/i.test(String(cr.media_url || ''));
}

/**
 * 创意与请求形态是否匹配（native 必须 native 类、push 必须 push 类，否则回落到按形态合成）
 * @returns {boolean} true = 该素材会被真实投放
 */
function creativeFits(cr, fmt) {
  if (!cr) return false;
  if (cr.type === 'vast') return true;
  // 激励位与投放侧 pickCreative('rewarded') 同口径（routes_ssp.js 激励路径只按 format 匹配、
  // 不过滤 type，选中即归因 crid）：有真实视频源 → 投放素材本体；只有文案 → 出平台兜底视频
  // + 素材标题（贡献文案，同样归因）。此前落到末行 type==='html' 判定，type=video 的激励
  // 素材被标「不投放」，而它在激励位有真实曝光/转化 —— 徽标与投放自相矛盾（#100 实测）。
  if (fmt === 'rewarded') return videoSourceOf(cr) || !!creativeCopy(cr);
  // 'any' 是"任意形态都能投"的兜底素材：有真实文案就按形态合成（带点击/落地），
  // 没文案才判 false —— 直接 false 会落到平台占位模板，比广告主自己的文案更糟。
  if (cr.format === 'any') return !!creativeCopy(cr);
  // AI 原生位：必须走 ai_native 模板（带关闭按钮/高度受限/明示广告），
  // 不能用广告主自带的 creative_html —— 否则会拿到一个裸 div 塞进答案下方，既突兀又不可关闭。
  if (aiNative.TEMPLATES[fmt]) return false;
  // native：原生类(type=native) 或 显式 format=native 的 HTML 创意都算匹配
  if (fmt === 'native') return cr.type === 'native' || cr.format === 'native';
  if (fmt === 'push') return cr.type === 'push';
  // 试玩广告：必须是完整 HTML5 文档（素材库 format=playable，或 content 是完整文档）
  if (fmt === 'playable') {
    if (cr.format === 'playable') return true;
    return cr.type === 'html' && /<html[\s>]|<!doctype/i.test(String(cr.content || ''));
  }
  return cr.type === 'html';
}

module.exports = { PLACEHOLDER_TITLE_RE, AI_NATIVE_FORMATS, creativeCopy, videoSourceOf, creativeFits };
