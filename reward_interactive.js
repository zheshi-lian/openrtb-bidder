/* reward_interactive.js — 激励位的「互动解锁」素材（2026-10-31）
 *
 * 为什么要有这个模块：
 *   激励位此前唯一的内容来源是视频。平台手上只有 5 秒的 AI 成片，用户看 5 秒拿奖励，
 *   既没记住产品、也没产生任何意愿 —— 广告主花了钱、用户花 5 秒，双方都没得到东西。
 *   而搜索/信息流之外的绝大多数激励场景（工具类产品的「解锁报告」「解锁下一张牌」），
 *   用户真正想要的是结果，不是看片。所以激励位的主路径改成【真互动】：
 *
 *     · wheel  —— 大转盘：转到的每一项都是该产品真实能做的事，停下即给出对应的一句结论，
 *                 奖励 = 产品里的那份内容本身（与落地页首屏同一件事）。
 *     · idiom  —— 成语/知识接龙：3 题，每答对一题揭示一句产品真实能力，全对即解锁。
 *
 *   两者都：① 内容是广告主自己写的（素材 JSON），不是平台合成；② 结束时给出真实 CTA 与
 *   落地页；③ 完成信号经 postMessage 交给 SDK，再由 SDK 走 /ssp/reward → 媒体服务端
 *   HMAC → /s2s/reward 的既有发奖权威 —— 互动不是「点一下就算」，仍由服务端裁决。
 *
 * 兼容：整段 HTML 自包含（无外链、无 CDN），可直接作为 iframe srcdoc 或 adm 下发。
 */
const ALLOWED_KINDS = ['wheel', 'idiom'];

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// 素材 JSON → 规范化配置；任何一处不合法就返回 null（宁可不投，也不投一条承诺不了内容的广告）
function parse(content, ctx) {
  let o = null;
  try { o = typeof content === 'string' ? JSON.parse(content) : content; } catch (e) { return null; }
  if (!o || typeof o !== 'object') return null;
  const kind = String(o.kind || '').toLowerCase();
  if (ALLOWED_KINDS.indexOf(kind) < 0) return null;

  const c = ctx || {};
  const landing = String(o.landing || c.landing || '');
  if (!/^https?:\/\//i.test(landing)) return null;        // 没有可打开的落地页 = 没有兑现
  const title = String(o.title || '').trim();
  const cta = String(o.cta || '').trim();
  if (!title || !cta) return null;

  const brand = String(o.brand || c.brand || '').trim();
  const note = String(o.note || '').trim();
  const prize = String(o.prize || '奖励已解锁').trim();
  const gameSec = Math.max(8, Math.min(45, Math.round(Number(o.sec) || (kind === 'wheel' ? 12 : 18))));
  // 真片：只认同域/绝对 http(s) 地址，且必须是视频扩展名 —— 图片/网页不当视频源。
  const video = /^https?:\/\/[^\s'"]+\.(mp4|webm|mov)(\?|$)/i.test(String(o.video || '')) ? String(o.video) : '';
  const poster = /^https?:\/\/[^\s'"]+\.(jpg|jpeg|png|webp)(\?|$)/i.test(String(o.poster || '')) ? String(o.poster) : '';
  const videoSec = video ? Math.max(8, Math.min(45, Math.round(Number(o.videoSec) || 15))) : 0;
  // sec = 真片 + 互动的总时长：海报上的「约 N 秒」与完播分母都读这一个值
  const sec = gameSec + videoSec;

  if (kind === 'wheel') {
    const sectors = (Array.isArray(o.sectors) ? o.sectors : []).map(s => (
      typeof s === 'string' ? { label: s, line: '' } : { label: String((s && s.label) || ''), line: String((s && s.line) || '') }
    )).filter(s => s.label);
    if (sectors.length < 3 || sectors.length > 8) return null;
    return { kind, title, cta, brand, note, prize, sec, gameSec, video, videoSec, poster, landing, sectors };
  }
  const rounds = (Array.isArray(o.rounds) ? o.rounds : []).map(r => {
    const options = (Array.isArray(r && r.options) ? r.options : []).map(x => String(x || '').trim()).filter(Boolean);
    const answer = Number(r && r.answer);
    return {
      q: String((r && r.q) || '').trim(),
      options: options.slice(0, 4),
      answer: Number.isInteger(answer) ? answer : -1,
      reveal: String((r && r.reveal) || '').trim(),
    };
  }).filter(r => r.q && r.options.length >= 2 && r.answer >= 0 && r.answer < r.options.length);
  if (!rounds.length || rounds.length > 5) return null;
  return { kind, title, cta, brand, note, prize, sec, gameSec, video, videoSec, poster, landing, rounds };
}

const STYLE = `
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  background:radial-gradient(120% 90% at 50% 0%,#1d2650 0%,#0a0f20 62%,#070a14 100%);
  color:#eef2ff;display:flex;align-items:center;justify-content:center;padding:14px}
.card{width:100%;max-width:420px;background:rgba(12,17,34,.82);border:1px solid #26315a;border-radius:16px;
  padding:14px 16px 15px;display:flex;flex-direction:column;gap:10px;box-shadow:0 18px 46px rgba(0,0,0,.5)}
.top{display:flex;align-items:center;gap:8px;font-size:11px;color:#8b9bc0}
.badge{border:1px solid #31406e;border-radius:5px;padding:1px 5px;font-size:10px;color:#9fb0d8}
.brand{color:#c4b5fd;font-weight:700;letter-spacing:.2px}
.head{font-size:16.5px;font-weight:800;line-height:1.35}
.bar{height:3px;border-radius:3px;background:#1b2340;overflow:hidden}
.bar>i{display:block;height:100%;width:0;background:linear-gradient(90deg,#6366f1,#a78bfa);transition:width .35s}
.stage{min-height:150px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center}
.note{font-size:11.5px;color:#93a0c4;text-align:center;line-height:1.5}
.cta{border:0;border-radius:10px;padding:10px 16px;font-size:13.5px;font-weight:800;cursor:pointer;
  background:linear-gradient(92deg,#6366f1,#a78bfa);color:#10152b;width:100%}
.cta[disabled]{background:#1e2742;color:#5f6c8e;cursor:not-allowed}
.opt{border:1px solid #2c3860;background:#141a30;color:#e6ecff;border-radius:9px;padding:9px 10px;
  font-size:12.5px;cursor:pointer;text-align:left;width:100%}
.opt:active{transform:scale(.99)}
.opt.ok{border-color:#34d399;background:rgba(52,211,153,.12);color:#d7ffee}
.opt.bad{border-color:#f87171;background:rgba(248,113,113,.12);color:#ffdede}
.q{font-size:13px;color:#cfd8f5;line-height:1.5}
.reveal{font-size:12px;color:#a5f3d0;background:rgba(52,211,153,.1);border:1px solid rgba(52,211,153,.34);
  border-radius:9px;padding:8px 10px;line-height:1.5;text-align:left}
.prize{font-size:13px;font-weight:800;color:#a5f3d0}
.wheelWrap{position:relative;width:168px;height:168px}
.wheel{position:absolute;inset:0;border-radius:50%;transition:transform 3.4s cubic-bezier(.13,.82,.16,1);
  box-shadow:inset 0 0 0 4px #0b1020,0 0 0 2px #37447a}
.wheel:after{content:'';position:absolute;inset:38%;border-radius:50%;background:#0b1020;border:2px solid #37447a}
.spinLab{position:absolute;left:50%;top:50%;width:50%;height:50%;transform-origin:0 0;font-size:9.5px;
  color:#0d1226;font-weight:800;display:flex;align-items:center;justify-content:center;pointer-events:none}
.pin{position:absolute;left:50%;top:-6px;transform:translateX(-50%);width:0;height:0;
  border-left:7px solid transparent;border-right:7px solid transparent;border-top:12px solid #a78bfa;
  filter:drop-shadow(0 2px 4px rgba(0,0,0,.6))}
.hint{font-size:11px;color:#7d8cb0}
/* ── 真片阶段（2026-11-02）：先放广告主自己的成片，再进互动 ── */
.vwrap{position:absolute;inset:0;background:#05070f;overflow:hidden}
.vwrap.hide{display:none}
.vwrap video{width:100%;height:100%;object-fit:contain;display:block;background:#05070f}
.card.hide{display:none}
.vtop{position:absolute;left:0;right:0;top:0;display:flex;gap:8px;align-items:center;padding:11px 13px;
  font-size:11px;color:#cbd5e1;background:linear-gradient(180deg,rgba(2,6,17,.78),rgba(2,6,17,0))}
.vprog{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.16)}
.vprog>i{display:block;height:100%;width:0;background:linear-gradient(90deg,#6366f1,#a78bfa);transition:width .25s linear}
.vsnd{position:absolute;right:12px;bottom:16px;border:1px solid rgba(255,255,255,.24);background:rgba(2,6,17,.6);
  color:#e2e8f0;border-radius:999px;padding:6px 12px;font-size:11.5px;cursor:pointer}
/* 自动播放被浏览器拦下时（无用户手势/省电模式），必须给一个明确的“播放”按钮：
   否则用户看到的是钉在第一帧的静帧，既不知道片子在等什么，也不会进互动。 */
.vplay{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border:0;cursor:pointer;
  background:rgba(99,102,241,.94);color:#0b1020;font-weight:800;font-size:14px;
  border-radius:999px;padding:13px 22px;box-shadow:0 10px 30px rgba(0,0,0,.45)}
.vplay:active{transform:translate(-50%,-50%) scale(.98)}
body.has-video{padding:0}
`;

function shell(cfg, stageHtml, script) {
  const hasVideo = !!cfg.video;
  const videoMarkup = hasVideo ? (
    '<div class="vwrap" id="vwrap">' +
    '<video id="adv" playsinline preload="auto" muted' + (cfg.poster ? ' poster="' + esc(cfg.poster) + '"' : '') +
    ' src="' + esc(cfg.video) + '"></video>' +
    '<div class="vtop"><span class="badge">广告</span><span class="brand">' + esc(cfg.brand) + '</span>' +
    '<span style="margin-left:auto">看 ' + cfg.videoSec + ' 秒 · 答一题解锁</span></div>' +
    '<div class="vprog"><i id="vp"></i></div>' +
    '<button class="vsnd" id="vsnd" type="button">🔊 开声音</button>' +
    '</div>') : '';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">' +
    '<title>' + esc(cfg.title) + '</title><style>' + STYLE + '</style></head><body' + (hasVideo ? ' class="has-video"' : '') + '>' +
    videoMarkup +
    '<div class="card' + (hasVideo ? ' hide' : '') + '" id="card">' +
    '<div class="top"><span class="badge">广告</span><span class="brand">' + esc(cfg.brand) + '</span>' +
    '<span style="margin-left:auto">' + esc(cfg.prize) + '</span></div>' +
    '<div class="head">' + esc(cfg.title) + '</div>' +
    '<div class="bar"><i id="bar" style="width:0%"></i></div>' +
    '<div class="stage" id="stage">' + stageHtml + '</div>' +
    (cfg.note ? '<div class="note">' + esc(cfg.note) + '</div>' : '') +
    '<button class="cta" id="cta" disabled>' + esc(cfg.cta) + ' →</button>' +
    '<div class="hint" id="hint">完成上面的互动即可解锁</div>' +
    '</div><script>(function(){' +
    'var LAND=' + JSON.stringify(cfg.landing) + ';var SEC=' + cfg.sec + ';' +
    'var VID=' + JSON.stringify(cfg.video || '') + ';var VSEC=' + (cfg.videoSec || 0) + ';' +
    'var done=false,t0=Date.now();' +
    'function $(id){return document.getElementById(id)}' +
    'function bar(p){$("bar").style.width=Math.max(0,Math.min(100,p))+"%"} ' +
    'function send(m){try{if(window.parent&&window.parent!==window)window.parent.postMessage(m,"*")}catch(e){}}' +
    'function complete(){if(done)return;done=true;var c=$("cta");c.disabled=false;' +
    '$("hint").textContent="已解锁，点按钮直接用";bar(100);' +
    'send({__rwDone:1,sec:SEC,ms:Date.now()-t0})}' +
    '/* CTA：iframe 里交给父页面统一打开（走 SDK 的点击追踪与白名单），独立打开则直接跳 */\n' +
    '$("cta").addEventListener("click",function(){' +
    'if(window.parent&&window.parent!==window){send({__lkClick:1,href:LAND})}else{location.href=LAND}});' +
    'window.__rwComplete=complete;' +
    // ── 真片 → 互动 ──
    // 先播广告主自己的成片（18 秒，讲清一个卖点），播完再露出互动；\n' +
    // 完成仍要答对/转完才发奖，所以「看片」不是免单券。无法播放时 1.5 秒后直接进互动，不把用户困在黑屏。
    'function startGame(){var c=$("card");if(c)c.classList.remove("hide");var v=$("vwrap");if(v)v.classList.add("hide")}' +
    'if(VID){var adv=$("adv"),vOver=false,wrap=$("vwrap");' +
    'function vDone(){if(vOver)return;vOver=true;startGame()}' +
    'try{adv.muted=true}catch(e){}' +
    // 显式播放按钮：自动播放被拦时，用户至少能自己按下播放，而不是盯着静帧等 28 秒。
    'function showPlay(){if($("vplay")||vOver)return;var b=document.createElement("button");' +
    'b.id="vplay";b.className="vplay";b.type="button";b.textContent="▶ 播放 "+VSEC+" 秒视频";' +
    'b.addEventListener("click",function(){b.remove();tryPlay()});wrap.appendChild(b)}' +
    'function tryPlay(){try{var p=adv.play();if(p&&p.catch)p.catch(function(){showPlay()})}catch(e){showPlay()}}' +
    'adv.addEventListener("playing",function(){var b=$("vplay");if(b)b.remove()});' +
    'adv.addEventListener("pause",function(){if(!vOver&&!adv.ended&&adv.currentTime<VSEC-0.4)showPlay()});' +
    'wrap.addEventListener("click",function(e){if(e.target.id!=="vsnd"&&adv.paused&&!vOver)tryPlay()});' +
    'tryPlay();' +
    // 自动播放多半在 load 后 1~2 帧才被拒（readyState 已够、只是没起播），所以不能只等 error，
    // 1.2 秒后确认「没在播也没播完」就亮出播放按钮。
    'setTimeout(function(){if(!vOver&&adv.paused&&adv.currentTime<0.2)showPlay()},1200);' +
    'adv.addEventListener("ended",vDone);adv.addEventListener("error",vDone);' +
    'var vt=setInterval(function(){if(adv.duration){$("vp").style.width=Math.min(100,adv.currentTime/adv.duration*100)+"%"}if(vOver)clearInterval(vt)},200);' +
    'setTimeout(function(){if(!vOver)vDone()},(VSEC+10)*1000);' +
    'var sb=$("vsnd");if(sb)sb.addEventListener("click",function(){adv.muted=!adv.muted;' +
    'sb.textContent=adv.muted?"🔊 开声音":"🔈 静音";if(!adv.muted&&adv.paused){try{adv.play()}catch(e){}}});' +
    '}' +
    script +
    '})();</script></body></html>';
}

function buildWheel(cfg) {
  const n = cfg.sectors.length;
  const slice = 360 / n;
  const colors = ['#a78bfa', '#7dd3fc', '#fbbf24', '#34d399', '#f472b6', '#93c5fd', '#fca5a5', '#c4b5fd'];
  const stops = cfg.sectors.map((s, i) => colors[i % colors.length] + ' ' + (i * slice) + 'deg ' + ((i + 1) * slice) + 'deg').join(',');
  const labels = cfg.sectors.map((s, i) => {
    const a = i * slice + slice / 2;
    return '<span class="spinLab" style="transform:rotate(' + a + 'deg)"><span style="transform:rotate(0deg)">' +
      esc(s.label.slice(0, 6)) + '</span></span>';
  }).join('');
  const stage = '<div class="wheelWrap"><div class="pin"></div>' +
    '<div class="wheel" id="wheel" style="background:conic-gradient(' + stops + ')"></div>' + labels + '</div>' +
    '<div class="q" id="msg">转一下，看看今天先做哪件事</div>' +
    '<button class="opt" id="spin" style="text-align:center">开始转动</button>';
  const data = JSON.stringify(cfg.sectors.map(s => ({ label: s.label, line: s.line })));
  const script =
    'var S=' + data + ',N=S.length,SLICE=360/N,spinning=false;' +
    'var w=$("wheel");' +
    'function spin(){if(spinning||done)return;spinning=true;$("spin").disabled=true;bar(25);' +
    'var idx=Math.floor(Math.random()*N);' +
    'var target=360*4+ (360 - (idx*SLICE + SLICE/2));' +   // 指针在正上方
    'w.style.transform="rotate("+target+"deg)";' +
    'setTimeout(function(){var s=S[idx];bar(60);' +
    '$("msg").innerHTML="转到了：<b>"+s.label+"</b>";' +
    'if(s.line){var d=document.createElement("div");d.className="reveal";d.textContent=s.line;' +
    '$("stage").appendChild(d)}' +
    'var again=document.createElement("div");again.className="prize";again.textContent=' +
    JSON.stringify(cfg.prize) + ';$("stage").appendChild(again);' +
    '$("spin").style.display="none";complete()},3500)}' +
    '$("spin").addEventListener("click",spin);' +
    '/* 3 秒后仍未点，自动提示一次（不算完成，避免“看了就有奖”的假互动） */' +
    'setTimeout(function(){if(!spinning&&!done)$("msg").textContent="点「开始转动」，转到哪项今天就先做哪项"},2600);';
  return { html: shell(cfg, stage, script), sec: cfg.sec };
}

function buildIdiom(cfg) {
  const stage = '<div class="q" id="q"></div><div id="opts" style="display:flex;flex-direction:column;gap:7px;width:100%"></div>' +
    '<div class="reveal" id="rv" style="display:none;width:100%"></div>';
  const script =
    'var R=' + JSON.stringify(cfg.rounds) + ',i=0,locked=false;' +
    'function render(){if(i>=R.length){finish();return}locked=false;bar(Math.round(i/R.length*80));' +
    'var r=R[i];$("q").textContent=(i+1)+"/"+R.length+" · "+r.q;' +
    '$("rv").style.display="none";var box=$("opts");box.innerHTML="";' +
    'r.options.forEach(function(t,k){var b=document.createElement("button");b.className="opt";' +
    'b.textContent=t;b.addEventListener("click",function(){if(locked)return;' +
    'if(k===r.answer){locked=true;b.className="opt ok";' +
    'if(r.reveal){$("rv").style.display="block";$("rv").textContent=r.reveal}' +
    'bar(Math.round((i+1)/R.length*80));setTimeout(function(){i++;render()},900)}' +
    'else{b.className="opt bad";setTimeout(function(){b.className="opt"},600)}});' +
    'box.appendChild(b)})}' +
    'function finish(){var d=document.createElement("div");d.className="prize";' +
    'd.textContent=' + JSON.stringify(cfg.prize) + ';$("stage").appendChild(d);' +
    '$("q").textContent="全部答对";$("opts").innerHTML="";complete()}' +
    'render();';
  return { html: shell(cfg, stage, script), sec: cfg.sec };
}

/** 素材 JSON → 可下发的一段 HTML（含 sec/landing/cta 元信息）；不合法返回 null */
function build(content, ctx) {
  const cfg = parse(content, ctx);
  if (!cfg) return null;
  const out = cfg.kind === 'wheel' ? buildWheel(cfg) : buildIdiom(cfg);
  return {
    html: out.html, sec: cfg.sec, gameSec: cfg.gameSec, kind: cfg.kind, title: cfg.title,
    cta: cfg.cta, landing: cfg.landing, brand: cfg.brand,
    video: cfg.video || '', poster: cfg.poster || '', videoSec: cfg.videoSec || 0,
  };
}

module.exports = { parse, build, ALLOWED_KINDS };
