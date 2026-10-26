'use strict';
// ai_native.js —— AI 应用场景的原生广告模板
// ──────────────────────────────────────────────────────────────────────────
// 为什么不能用手游那套：AI 应用的用户在【执行任务】，打断成本极高。
// 插屏/开屏会直接杀留存。所以这三个模板都遵守同一条设计纪律：
//
//   1. 不遮挡答案      —— 只出现在答案下方/对话流末尾，绝不盖在内容上
//   2. 高度受限        —— 结果页 ≤ 96px、对话流 ≤ 60px、追问位 ≤ 44px
//   3. 一眼可关        —— 每个模板带关闭按钮，关闭后本会话不再出现（session 维度）
//   4. 明示是广告      —— 必须有"广告"标识，合规红线
//   5. 上下文相关      —— 能用上用户刚问的问题（intent），而不是泛投
//
// 服务端渲染成完整 HTML 放进 bid.adm，SDK 直接注入 WebView/原生容器。

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// 宏替换：只替换占位符，用户内容一律 esc 过，防止 creative_html 里的脚本被执行
function fill(tpl, vars) {
  return String(tpl || '').replace(/\$\{(\w+)\}/g, (m, k) => {
    const v = vars[k];
    if (v === undefined || v === null) return '';
    return esc(v);
  });
}

const BASE_CSS = `
.al-ad{box-sizing:border-box;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  background:#fff;border:1px solid #e8ecf1;border-radius:12px;overflow:hidden;color:#1f2937;
  -webkit-font-smoothing:antialiased}
.al-ad *{box-sizing:border-box;margin:0;padding:0}
.al-ad a{text-decoration:none;color:inherit;display:block}
.al-tag{position:absolute;top:0;right:0;font-size:9px;line-height:1;padding:3px 6px;
  color:#9ca3af;background:#f3f4f6;border-bottom-left-radius:6px;letter-spacing:.05em}
.al-x{position:absolute;top:0;left:0;width:22px;height:22px;display:flex;align-items:center;
  justify-content:center;font-size:13px;color:#9ca3af;cursor:pointer;z-index:2;background:transparent}
.al-x:hover{color:#6b7280}
.al-cta{background:#2563eb;color:#fff;font-size:12px;font-weight:600;padding:6px 14px;
  border-radius:99px;white-space:nowrap;flex-shrink:0}
.al-title{font-size:13px;font-weight:600;line-height:1.35;color:#111827;
  overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical}
.al-body{font-size:11.5px;line-height:1.45;color:#6b7280;margin-top:2px;
  overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical}
.al-ico{width:38px;height:38px;border-radius:9px;flex-shrink:0;object-fit:cover;background:#eef2f7}
`;

// ── 模板 1：结果页内嵌（用户得到答案后，答案下方）────────────────────
// 最高价值的位：用户意图最强（刚解决完问题），且完全不打断。
const AI_RESULT = {
  id: 'ai_result', name: 'AI 结果页内嵌', maxHeight: 96,
  desc: '答案下方。用户刚完成一次任务，意图最强；不遮挡答案，可关闭。',
  html: (v) => `<div class="al-ad" style="position:relative;display:flex;align-items:center;gap:10px;padding:11px 30px 11px 12px;min-height:64px">
  <span class="al-tag">广告</span>
  <span class="al-x" data-al-close="1">✕</span>
  <img class="al-ico" src="\${ICON}" alt="" onerror="this.style.visibility='hidden'">
  <div style="flex:1;min-width:0">
    <div class="al-title">\${TITLE}</div>
    <div class="al-body">\${BODY}</div>
  </div>
  <a class="al-cta" href="\${CLICK}" target="_blank" rel="noopener">\${CTA}</a>
</div>`,
};

// ── 模板 2：对话流内嵌（聊天气泡之间，最轻量）──────────────────────
// 嵌入消息列表，长得像一条消息但明确标注广告；高度压到 56px。
const AI_INLINE = {
  id: 'ai_inline', name: 'AI 对话流内嵌', maxHeight: 60,
  desc: '消息气泡之间。最轻量，长得像一条消息但标注广告；高度 ≤ 56px。',
  html: (v) => `<div class="al-ad" style="position:relative;display:flex;align-items:center;gap:8px;padding:8px 26px 8px 10px;min-height:44px;border-radius:10px">
  <span class="al-tag">广告</span>
  <span class="al-x" data-al-close="1">✕</span>
  <span style="width:6px;height:6px;border-radius:50%;background:#2563eb;flex-shrink:0"></span>
  <div style="flex:1;min-width:0"><div class="al-title" style="font-size:12.5px">\${TITLE}</div></div>
  <a href="\${CLICK}" target="_blank" rel="noopener" style="font-size:11.5px;color:#2563eb;font-weight:600;flex-shrink:0">\${CTA} →</a>
</div>`,
};

// ── 模板 3：追问建议位（"你可能还想问"旁边）────────────────────────
// 用户主动找下一步时的自然延伸，转化意图明确；高度 ≤ 44px。
const AI_FOLLOWUP = {
  id: 'ai_followup', name: 'AI 追问建议位', maxHeight: 44,
  desc: '"你可能还想问"旁边。用户在找下一步，转化意图明确。',
  html: (v) => `<div class="al-ad" style="position:relative;display:flex;align-items:center;gap:7px;padding:7px 24px 7px 10px;min-height:34px;background:#f8fafc;border-color:#e2e8f0">
  <span class="al-tag">广告</span>
  <span class="al-x" data-al-close="1">✕</span>
  <span style="font-size:11px;color:#94a3b8;flex-shrink:0">你可能还想问</span>
  <a href="\${CLICK}" target="_blank" rel="noopener" style="font-size:12px;color:#0f172a;font-weight:500;flex:1;min-width:0;
     overflow:hidden;text-overflow:ellipsis;white-space:nowrap">\${TITLE}</a>
</div>`,
};

// ── 模板 4：生成内容中的赞助提示位 ─────────────────────────────────────
// 由交互特征 content_generation_engagement 触发：用户正在产出内容（写稿/出图/写代码），
// 此刻自然浮现的是"下一步要用什么"——导出、去水印、协作、存储、素材。
// 它不是插播，是【内容旁边的建议】，所以做成一行极简提示（≤40px），可关、明示广告。
const AI_HINT = {
  id: 'ai_hint', name: 'AI 生成赞助提示位', maxHeight: 40,
  desc: '生成内容旁边的一行建议（导出/去水印/协作/存储）。由内容生成参与度触发，不打断产出流程。',
  html: (v) => `<div class="al-ad" style="position:relative;display:flex;align-items:center;gap:6px;padding:5px 24px 5px 9px;min-height:30px;background:#f8fafc;border-color:#e2e8f0;border-radius:8px">
  <span class="al-tag">广告</span>
  <span class="al-x" data-al-close="1">✕</span>
  <span style="font-size:10.5px;color:#94a3b8;flex-shrink:0">\${HINT_LABEL}</span>
  <a href="\${CLICK}" target="_blank" rel="noopener" style="font-size:11.5px;color:#0f172a;font-weight:500;flex:1;min-width:0;
     overflow:hidden;text-overflow:ellipsis;white-space:nowrap">\${TITLE}</a>
  <span style="font-size:10.5px;color:#2563eb;font-weight:600;flex-shrink:0">\${CTA}</span>
</div>`,
};

// ── 模板 5：任务完成激励位 ─────────────────────────────────────────────
// 由 task_completion_depth ≥ 0.85 触发：任务刚做完，用户处于自然间隙，
// 此时给"看一条广告换奖励"是完全自愿的交换（不是打断），所以允许更高（≤132px）并带奖励说明。
// 奖励由媒体/AI 应用侧定义（高级版天数 / 积分 / 生成额度），平台只提供位与合规骨架。
const AI_REWARD = {
  id: 'ai_reward', name: 'AI 任务完成激励位', maxHeight: 132,
  desc: '任务完成后的自愿激励卡：看一条广告换奖励（高级版/积分/额度）。由任务完成深度触发，完全自愿。',
  html: (v) => `<div class="al-ad" style="position:relative;display:flex;align-items:center;gap:10px;padding:12px 30px 12px 12px;min-height:76px;
    background:linear-gradient(135deg,#fff7ed,#ffffff)">
  <span class="al-tag">广告</span>
  <span class="al-x" data-al-close="1">✕</span>
  <img class="al-ico" src="\${ICON}" alt="" onerror="this.style.visibility='hidden'">
  <div style="flex:1;min-width:0">
    <div class="al-title">\${REWARD}</div>
    <div class="al-body" style="-webkit-line-clamp:2">\${BODY}</div>
  </div>
  <a class="al-cta" href="\${CLICK}" target="_blank" rel="noopener">\${CTA}</a>
</div>`,
};

// ── 模板 6：AI 任务奖励位（真交互版）────────────────────────────────
// 与 ai_reward（CTA 卡）的区别：广告主出 1 道轻互动题（品牌召回 / 偏好选择），
// 用户点选即完成"任务"→ SDK 捕获 #al-task-N 点击 → 走媒体 rewardUrl 中继 →
// /s2s/reward 用 ai_task 一次性令牌结算（与激励视频同一结算权威，防重放）。
// 广告主按"完成互动"计费，比曝光真实、比看视频轻；用户 3 秒完成、不跳出、不下载。
// 选项是 <a href="#al-task-N">：SDK 点击桥 postMessage 上报，iframe 内不需要任何权限。
const AI_TASK = {
  id: 'ai_task', name: 'AI 任务奖励位（答题解锁）', maxHeight: 190,
  desc: '广告主 1 道轻互动题，点选即完成任务并发放媒体定义的奖励；S2S 结算，防重放。',
  html: (v) => `<div class="al-ad" style="position:relative;padding:12px 30px 12px 12px;min-height:88px">
  <span class="al-tag">广告 · 任务</span>
  <span class="al-x" data-al-close="1">✕</span>
  <div style="font-size:13px;font-weight:600;line-height:1.4;color:#111827">\${QUESTION}</div>
  <div class="al-opts" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
    <a class="al-opt" href="#al-task-0" style="\${OPTCSS}"><b>A</b>&nbsp;\${OPT0}</a>
    <a class="al-opt" href="#al-task-1" style="\${OPTCSS}"><b>B</b>&nbsp;\${OPT1}</a>
    <a class="al-opt" href="#al-task-2" style="\${OPTCSS}"><b>C</b>&nbsp;\${OPT2}</a>
    <a class="al-opt" href="#al-task-3" style="\${OPTCSS}"><b>D</b>&nbsp;\${OPT3}</a>
  </div>
  <div style="font-size:10.5px;color:#9ca3af;margin-top:7px">完成即视为任务达成，\${REWARD}</div>
</div>
<style>.al-opt:empty{display:none}.al-opt{cursor:pointer}
.al-opt.done{border-color:#16a34a;background:#f0fdf4;color:#166534}
.al-opt.dim{opacity:.45;pointer-events:none}</style>
<script>(function(){window.addEventListener('message',function(e){var d=e&&e.data;if(!d||d.alTaskDone==null)return;
 var n=Number(d.alTaskDone)||0,i=0,as=document.querySelectorAll('.al-opt');
 for(i=0;i<as.length;i++){if(i===n)as[i].classList.add('done');else as[i].classList.add('dim');}});})();<\/script>`,
};

const TEMPLATES = { ai_result: AI_RESULT, ai_inline: AI_INLINE, ai_followup: AI_FOLLOWUP, ai_hint: AI_HINT, ai_reward: AI_REWARD, ai_task: AI_TASK };
const AI_FORMATS = Object.keys(TEMPLATES);
// 各形态适合的交互阶段（供 ai_interaction 推荐与演示页展示）
const SLOT_MOMENTS = {
  ai_inline: ['cold_start'],
  ai_followup: ['exploring'],
  ai_hint: ['generating'],
  ai_result: ['task_completed'],
  ai_reward: ['task_completed'],
};

// 关一段会话内的关闭动作：SDK 调 /ai-native/close 带上 sessionId + 模板位，
// 服务端记住，本次会话不再返该位的广告（比前端 localStorage 更可靠，
// 因为用户可能换设备/重装，且我们要在服务端就能过滤掉）。
const closedStore = new Map();   // `${sessionId}:${slot}` -> expireTs
const CLOSE_TTL_MS = Number(process.env.AI_AD_CLOSE_TTL_MS || 3600000);   // 1 小时

function closeSlot(sessionId, slot) {
  if (!sessionId || !slot) return false;
  const k = String(sessionId) + ':' + String(slot);
  closedStore.set(k, Date.now() + CLOSE_TTL_MS);
  if (closedStore.size > 100000) {
    const now = Date.now();
    for (const [kk, vv] of closedStore) if (vv <= now) closedStore.delete(kk);
  }
  return true;
}
function isClosed(sessionId, slot) {
  const k = String(sessionId || '') + ':' + String(slot || '');
  const exp = closedStore.get(k);
  if (!exp) return false;
  if (exp <= Date.now()) { closedStore.delete(k); return false; }
  return true;
}

// 渲染：o = {title, body, cta, icon, clickUrl, impressionUrl, landingUrl, advertiser, priceCny, intent}
function render(slot, o = {}) {
  const t = TEMPLATES[String(slot || '').toLowerCase()];
  if (!t) return null;
  const vars = {
    TITLE: o.title || o.advertiser || '了解更多',
    BODY: o.body || o.subtitle || '',
    CTA: o.cta || '查看详情',
    ICON: o.icon || '',
    CLICK: o.clickUrl || o.landingUrl || '#',
    // 生成赞助提示位的引导语（"下一步"/"你需要"之类，媒体可覆盖）
    HINT_LABEL: o.hintLabel || '你可能需要',
    // 任务完成激励位的奖励说明（由媒体/AI 应用定义：高级版天数 / 积分 / 生成额度）
    REWARD: o.reward || '🎁 看一条广告，解锁 1 天高级版',
    // ai_task：题干 + 选项（fill() 会逐个 esc，选项文本安全；空选项靠 :empty 隐藏）
    QUESTION: (o.task && o.task.question) || o.title || '',
    OPTCSS: 'text-decoration:none;font-size:12px;color:#1e293b;border:1px solid #e2e8f0;background:#f8fafc;border-radius:8px;padding:6px 10px;font-weight:500',
    OPT0: (o.task && o.task.options && o.task.options[0]) || '',
    OPT1: (o.task && o.task.options && o.task.options[1]) || '',
    OPT2: (o.task && o.task.options && o.task.options[2]) || '',
    OPT3: (o.task && o.task.options && o.task.options[3]) || '',
  };
  // 曝光回执放在一个不可见的 1x1 上：关闭按钮只在视觉上移除，回照常发出，
  // 否则"关闭"会被当成"没曝光"，账实会对不上。
  const px = o.impressionUrl
    ? `<img src="${esc(o.impressionUrl)}" width="1" height="1" style="position:absolute;opacity:0;pointer-events:none" alt="">`
    : '';
  // ⚠ 必须过一遍 fill()：模板里是字面量 ${TITLE} 占位符，不做替换会原样输出到广告里，
  // 而且 fill 内部才做 esc() —— 漏掉这步等于把 creative_html 里的 <script> 直接渲染执行。
  // 关闭上报：演示素材/无 closeUrl 时只隐藏，不发请求（否则会向当前页发一次无意义的 POST）
  const closeCall = o.closeUrl
    ? `try{fetch('${esc(o.closeUrl)}',{method:'POST',keepalive:true});}catch(e){}` : '';
  return '<style>' + BASE_CSS + '</style>' + fill(t.html(vars), vars) + px
    + `<script>(function(){var b=document.currentScript.previousElementSibling;
        if(!b)return;var x=b.querySelector('[data-al-close]');if(!x)return;
        x.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();
          b.style.display='none';${closeCall}});})();</script>`;
}

function list() {
  return AI_FORMATS.map(k => ({ id: k, name: TEMPLATES[k].name, maxHeight: TEMPLATES[k].maxHeight, desc: TEMPLATES[k].desc }));
}

module.exports = { TEMPLATES, AI_FORMATS, SLOT_MOMENTS, list, render, closeSlot, isClosed, CLOSE_TTL_MS };
