/**
 * 自营矩阵 · 真实分形态素材与计划（2026-10-29）
 *
 * 背景：走查发现全站只存在 format='any' 的 HTML 兜底素材（6 条，全部同一套模板），
 *      publisher-demo.html 8 个形态请求回来的创意长得一模一样 —— 形态是真的，素材是假的。
 *      本脚本以真实广告主身份（lihuan_3920@163.com）产出【每个形态各自的素材】+【按形态定向的计划】，
 *      让 banner / mrec / native / rewarded / ai_result / ai_hint / ai_task / playable / interstitial
 *      各自拿到真正为那个场景设计的创意，而不是同一段 div 被模板改写成不同外壳。
 *
 * 数据纪律：
 *   · 预算从「免费产品自营」内部划转，不凭空发钱（adv_balance 总量守恒，adv_recharge 留痕）。
 *   · 幂等：按 title / name 前缀（REALSET- / FMT-）upsert，重复执行不会产生重复行。
 *   · 旧的 3 条通用计划（XSELL-*）置为暂停：它们的素材正是"同款"，留着会盖住新素材。
 *   · 不改历史账、不删除任何记录。
 *
 * 用法：node scripts/seed_scene_formats.js [--dry]
 */
'use strict';
const mysql = require('mysql2/promise');

const DRY = process.argv.includes('--dry');
// 广告主 = lihuan_3920@163.com 的投放主体（accounts#412，scope='免费产品自营'）。
// 为什么不用邮箱字符串：平台按 accounts(type='advertiser', scope=advertiser) 判「账号是否已授权生产」，
// 用邮箱当主体名会命中 account_not_authorized → 三级测试门全部零金额记账（看似投放成功、实际一分钱没扣）。
const ADV = '免费产品自营';
const SRC = '免费产品自营';               // 预算来源（同一账号：无需划转）
const TRANSFER = 0;
const BASE = 'https://dellai.xyz';
const VIDEO = BASE + '/media/rw-astro-preview.mp4';   // 5.0 秒真实视频（duration_sec 与文件一致）

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 4, charset: 'utf8mb4',
});

// ───────────────────────── 素材本体 ─────────────────────────
// 每一条都按"那个位置真正需要的样子"设计：banner 是横幅构图、native 是数据不是 HTML、
// rewarded 是视频文件、ai_task 是题干+选项、playable 是可点的游戏。互相不共用模板。

const BANNER_HTML = `<div style="width:100%;height:100%;box-sizing:border-box;position:relative;overflow:hidden;
  background:radial-gradient(120% 90% at 12% 8%,#2b1b52 0%,#140f2c 52%,#08060f 100%);
  font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#f4eee0">
  <div style="position:absolute;inset:0;opacity:.5;background-image:radial-gradient(#f3d78b 0.7px,transparent 0.8px);
    background-size:22px 22px"></div>
  <div style="position:relative;padding:14px 14px 12px;height:100%;box-sizing:border-box;display:flex;flex-direction:column">
    <div style="font-size:10px;letter-spacing:.22em;color:#c8b382">今日牌阵 · 免费</div>
    <div style="display:flex;align-items:center;gap:10px;margin-top:8px">
      <div style="position:relative;width:64px;height:88px;flex:none">
        <div style="position:absolute;left:0;top:6px;width:46px;height:74px;border-radius:5px;
          background:linear-gradient(160deg,#3a2a63,#191033);border:1px solid rgba(243,215,139,.45);transform:rotate(-13deg)"></div>
        <div style="position:absolute;left:12px;top:0;width:46px;height:74px;border-radius:5px;
          background:linear-gradient(160deg,#5b3f96,#241546);border:1px solid rgba(243,215,139,.7);
          box-shadow:0 8px 20px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;font-size:20px">☾</div>
      </div>
      <div style="flex:1;min-width:0">
        <div style="font-size:15px;font-weight:700;line-height:1.32">翻一张牌，<br>看今天该把力气花在哪</div>
        <div style="font-size:11.5px;color:#b9b1cc;margin-top:5px;line-height:1.45">不注册 · 不付费 · 30 秒出解读</div>
      </div>
    </div>
    <a href="${BASE}/tool/tarot.html" target="_blank" rel="noopener"
      style="margin-top:auto;display:block;text-align:center;background:linear-gradient(92deg,#e8c877,#c9a04a);
      color:#241704;font-size:13px;font-weight:800;padding:10px 0;border-radius:9px;text-decoration:none;letter-spacing:.04em">
      免费抽一张 →</a>
  </div>
</div>`;

const MREC_HTML = `<div style="width:100%;height:100%;box-sizing:border-box;padding:14px;display:flex;flex-direction:column;
  background:linear-gradient(150deg,#ffffff,#eef4ff 62%,#e3ecff);color:#0f172a;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  border:1px solid #dbe6f8;border-radius:10px">
  <div style="display:flex;align-items:center;justify-content:space-between">
    <div style="font-size:12px;font-weight:800;letter-spacing:.06em;color:#1d4ed8">落地页体检</div>
    <div style="font-size:10px;color:#64748b">3 项指标 · 免费</div>
  </div>
  <div style="display:flex;align-items:center;gap:14px;margin-top:10px">
    <div style="position:relative;width:78px;height:78px;flex:none">
      <div style="position:absolute;inset:0;border-radius:50%;background:conic-gradient(#2563eb 0 68%,#dbe6f8 68% 100%)"></div>
      <div style="position:absolute;inset:9px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;
        flex-direction:column;line-height:1"><b style="font-size:20px">68</b><span style="font-size:9px;color:#64748b;margin-top:2px">分</span></div>
    </div>
    <div style="flex:1;min-width:0;font-size:11.5px;line-height:1.55;color:#334155">
      标题、首屏、CTA 逐项打分，直接告诉你要改哪一句——不是泛泛的"优化建议"。</div>
  </div>
  <a href="${BASE}/tool/seo-check.html" target="_blank" rel="noopener"
    style="margin-top:auto;display:block;text-align:center;background:#1d4ed8;color:#fff;font-size:12.5px;font-weight:700;
    padding:9px 0;border-radius:8px;text-decoration:none">输入网址，30 秒出报告</a>
</div>`;

// 原生位：数据，不是 HTML —— 媒体用自己的组件渲染，风格由媒体决定（这才是原生广告）
const NATIVE_JSON = {
  title: '写完这句，下一句也顺手写好',
  body: '小红书 / 邮件 / 口播三种语气一键切换，不用注册，粘贴就能改。',
  cta: '去试一下',
  landingUrl: BASE + '/tool/writing-assistant.html',
};

// AI 答案赞助位：一句像人说的话，不要广告腔
const AIRESULT_COPY = '想让下一段更短、更像人写的？粘进去一次给你三个版本，不用注册。';

// 生成中的提示位：用户正在等，只有一句话的注意力预算
const AIHINT_COPY = '正在生成？先看看同一句话能出什么镜头。';

// 任务奖励位：真互动（题干 + 选项），答对由服务端核销令牌后才发奖
const TASK_JSON = {
  question: '塔罗三牌阵里，中间那张牌通常代表什么？',
  options: ['过去的成因', '当下的处境', '未来的走向'],
  reward: '解锁完整三牌阵故事',
};

// 试玩：3 颗星点亮的可玩小游戏（真实交互，不是截图）
const PLAYABLE_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  html,body{margin:0;height:100%;background:radial-gradient(120% 100% at 50% 0%,#241a45,#0a0713 70%);
    font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#f2ecdd;overflow:hidden}
  .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:14px;box-sizing:border-box;text-align:center}
  .t{font-size:11px;letter-spacing:.22em;color:#c9b98e}
  .h{font-size:16px;font-weight:800}
  .s{font-size:12px;color:#a9a2bd}
  .stars{display:flex;gap:12px;margin:6px 0 2px}
  .star{width:52px;height:52px;border-radius:50%;border:1px solid rgba(243,215,139,.5);background:rgba(243,215,139,.06);
    color:#f3d78b;font-size:22px;line-height:1;cursor:pointer;transition:.18s;display:flex;align-items:center;justify-content:center}
  .star.on{background:linear-gradient(160deg,#f7e3a8,#d8ab52);color:#2a1c05;transform:scale(1.06);
    box-shadow:0 0 22px rgba(243,215,139,.55);border-color:transparent}
  .cta{display:none;margin-top:6px;background:linear-gradient(92deg,#e8c877,#c9a04a);color:#241704;
    font-size:13px;font-weight:800;padding:10px 18px;border-radius:9px;text-decoration:none}
  .done .cta{display:inline-block}
  .done .h::after{content:' ✦'}
</style></head><body>
<div class="wrap" id="w">
  <div class="t">互动试玩 · 5 秒</div>
  <div class="h">点亮三颗星，看今天的运气方向</div>
  <div class="s" id="tip">点一下星星就行，没有注册</div>
  <div class="stars">
    <button class="star" type="button" aria-label="第一颗星">✦</button>
    <button class="star" type="button" aria-label="第二颗星">✦</button>
    <button class="star" type="button" aria-label="第三颗星">✦</button>
  </div>
  <a class="cta" href="${BASE}/tool/astrology.html" target="_blank" rel="noopener">看今天的星盘相位 →</a>
</div>
<script>
  var w=document.getElementById('w'),tip=document.getElementById('tip'),n=0;
  var stars=[].slice.call(document.querySelectorAll('.star'));
  stars.forEach(function(b){b.addEventListener('click',function(){
    if(b.classList.contains('on'))return;
    b.classList.add('on');n++;
    if(n===1)tip.textContent='还差两颗…';
    else if(n===2)tip.textContent='再来一颗就亮满';
    else {tip.textContent='亮满了，看看今天适合做什么';w.classList.add('done');}
  });});
</script></body></html>`;

// 插屏：整屏构图，视觉上必须一眼和 banner 区分开（同一广告主，不同形态要不同设计）
const INTERSTITIAL_HTML = `<div style="position:fixed;inset:0;background:rgba(4,7,16,.82);display:flex;align-items:center;justify-content:center;
  z-index:99999;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">
  <div style="width:320px;max-width:92vw;border-radius:20px;overflow:hidden;position:relative;
    background:linear-gradient(155deg,#1a2a52 0%,#0a1020 58%,#123b5c 100%);
    border:1px solid rgba(120,180,255,.22);box-shadow:0 26px 64px rgba(0,0,0,.55);color:#eaf1ff">
    <button type="button" onclick="this.closest('div').remove()"
      style="position:absolute;right:10px;top:10px;border:0;background:rgba(255,255,255,.14);color:#fff;
      width:28px;height:28px;border-radius:50%;cursor:pointer;font-size:16px;line-height:1">×</button>
    <div style="padding:26px 20px 20px;text-align:center">
      <div style="font-size:11px;letter-spacing:.2em;color:#8fb6ff">AI 紫微斗数 · 免费</div>
      <div style="font-size:19px;font-weight:800;margin-top:10px;line-height:1.35">一张命盘，看清这十年<br>钱和机会在哪个方向</div>
      <div style="font-size:12px;color:#9fb0cc;margin-top:9px;line-height:1.6">排盘 8 秒，先给结论再讲依据，不注册也能看本命盘。</div>
      <a href="${BASE}/tool/ziwei.html" target="_blank" rel="noopener"
        style="display:block;margin-top:18px;background:linear-gradient(92deg,#5aa2ff,#3b6fe0);color:#fff;
        font-size:14px;font-weight:800;padding:12px 0;border-radius:11px;text-decoration:none">免费排一张命盘</a>
    </div>
  </div>
</div>`;

// 开屏：冷启动首屏，全屏构图 + 可跳过倒计时（真实产品里的开屏就是这样，不是一张居中卡片）
const SPLASH_HTML = `<div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
  background:radial-gradient(120% 100% at 50% 0%,#1b2a5e 0%,#0a0f1e 62%,#05070e 100%);
  font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#f1f5ff;z-index:99999">
  <button type="button" id="sp-skip" style="position:absolute;right:14px;top:14px;border:1px solid rgba(255,255,255,.28);
    background:rgba(255,255,255,.12);color:#fff;font-size:12px;padding:6px 12px;border-radius:999px;cursor:pointer">跳过 3</button>
  <div style="width:66px;height:66px;border-radius:20px;background:linear-gradient(140deg,#7c3aed,#2563eb);
    display:flex;align-items:center;justify-content:center;font-size:30px;box-shadow:0 16px 40px rgba(80,60,220,.5)">🔮</div>
  <div style="font-size:21px;font-weight:800;letter-spacing:-.01em;text-align:center;line-height:1.35">今天的牌，<br>已经替你抽好了</div>
  <div style="font-size:12.5px;color:#9fb0d0">免费 · 不用注册 · 30 秒出解读</div>
  <a href="${BASE}/tool/tarot.html" target="_blank" rel="noopener"
    style="margin-top:6px;background:linear-gradient(92deg,#e8c877,#c9a04a);color:#241704;font-size:14px;font-weight:800;
    padding:12px 30px;border-radius:11px;text-decoration:none">翻开看看</a>
  <div style="position:absolute;bottom:16px;font-size:10.5px;color:#5b6b8a">广告 · AppLink</div>
</div>
<script>(function(){var n=3,b=document.getElementById('sp-skip');var t=setInterval(function(){n--;
  if(n>0)b.textContent='跳过 '+n;else{clearInterval(t);b.textContent='关闭';b.onclick=function(){var p=b.parentNode;p.style.transition='opacity .25s';p.style.opacity=0;setTimeout(function(){p.remove()},260);};}},1000);})();<\/script>`;

// 浮标：不遮内容、右下角常驻的小卡片（只在用户阅读时才出现，可关闭）
const FLOAT_HTML = `<div style="position:fixed;right:12px;bottom:12px;width:212px;box-sizing:border-box;
  background:linear-gradient(140deg,#243a6b,#101827);border:1px solid rgba(120,170,255,.3);border-radius:14px;
  padding:12px 13px;color:#eef4ff;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  box-shadow:0 14px 34px rgba(0,0,0,.45)">
  <button type="button" onclick="this.parentNode.remove()" style="position:absolute;right:8px;top:6px;border:0;background:none;
    color:#8fa4c8;font-size:15px;cursor:pointer;line-height:1">×</button>
  <div style="font-size:11px;color:#7fa8ff;letter-spacing:.1em">顺手一件事</div>
  <div style="font-size:13.5px;font-weight:700;line-height:1.4;margin-top:5px">这段话，能让 AI 帮你写短一点</div>
  <a href="${BASE}/tool/writing-assistant.html" target="_blank" rel="noopener"
    style="display:block;text-align:center;margin-top:9px;background:#2f6df6;color:#fff;font-size:12.5px;font-weight:700;
    padding:7px 0;border-radius:8px;text-decoration:none">免费改一版</a>
</div>`;

// 互动：转一下（CSS 旋转，真实可玩，不是截图），结果文案与落地页呼应
const WHEEL_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#0b0d1a;color:#eef2ff;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;overflow:hidden}
.w{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:12px;box-sizing:border-box;text-align:center}
.t{font-size:10.5px;letter-spacing:.2em;color:#8ba0c8}.d{position:relative;width:150px;height:150px;border-radius:50%;
background:conic-gradient(#7c3aed 0 25%,#2563eb 25% 50%,#0ea5e9 50% 75%,#d8ab52 75% 100%);transition:transform 1.6s cubic-bezier(.2,.8,.2,1)}
.d::after{content:'';position:absolute;inset:26px;border-radius:50%;background:#0b0d1a}
.p{position:absolute;top:-2px;left:50%;transform:translateX(-50%);font-size:15px;color:#f3d78b}
.b{border:0;background:#1b2540;color:#cfe0ff;font-size:12.5px;padding:8px 18px;border-radius:8px;cursor:pointer}
.r{min-height:16px;font-size:12.5px;color:#f3d78b}.cta{display:none;margin-top:4px;background:linear-gradient(92deg,#e8c877,#c9a04a);color:#241704;
font-size:12.5px;font-weight:800;padding:9px 16px;border-radius:8px;text-decoration:none}
</style></head><body><div class="w">
<div class="t">互动广告 · 3 秒</div>
<div style="position:relative"><div class="p">▼</div><div class="d" id="d"></div></div>
<div class="r" id="r">转一下，看今天适合做什么</div>
<button class="b" id="b" type="button">转一下</button>
<a class="cta" id="c" href="${BASE}/tool/ziwei.html" target="_blank" rel="noopener">看我的命盘 →</a>
</div><script>
var d=document.getElementById('d'),r=document.getElementById('r'),b=document.getElementById('b'),c=document.getElementById('c'),spin=0;
var OUT=['今天适合把话说清楚','今天适合先做完一件小事','今天适合换个地方待着','今天适合把钱花在工具上'];
b.addEventListener('click',function(){ spin+=1800+Math.floor(Math.random()*360);
  d.style.transform='rotate('+spin+'deg)'; b.disabled=true;
  setTimeout(function(){ r.textContent=OUT[Math.floor(Math.random()*OUT.length)]; c.style.display='inline-block'; b.style.display='none'; },1650);
});
<\/script></body></html>`;

// 图标/下载位：小尺寸也要有品牌感（88×88 图标 + 一行利益点 + CTA）
const ICON_HTML = `<div style="display:flex;align-items:center;gap:10px;padding:10px;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  background:#f7f9ff;border:1px solid #e2e9f8;border-radius:12px;box-sizing:border-box">
  <div style="width:56px;height:56px;flex:none;border-radius:14px;background:linear-gradient(140deg,#7c3aed,#2563eb);
    display:flex;align-items:center;justify-content:center;font-size:26px">☯</div>
  <div style="flex:1;min-width:0">
    <div style="font-size:13px;font-weight:800;color:#111827">AI 紫微斗数</div>
    <div style="font-size:11px;color:#5b6b85;margin-top:2px">8 秒排盘 · 免费</div>
  </div>
  <a href="${BASE}/tool/ziwei.html" target="_blank" rel="noopener"
    style="flex:none;background:#2563eb;color:#fff;font-size:12px;font-weight:700;padding:8px 13px;border-radius:9px;text-decoration:none">打开</a>
</div>`;

// 应用内 View：媒体侧把这块视图 addView 进自己的坐标容器，所以设计要「像媒体自己的一块卡片」
const VIEW_HTML = `<div style="padding:14px;box-sizing:border-box;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  background:linear-gradient(150deg,#0f1b33,#0a1120);color:#e9f0ff;border-radius:12px;border:1px solid rgba(120,170,255,.22);
  display:flex;align-items:center;gap:12px">
  <div style="width:46px;height:46px;flex:none;border-radius:12px;background:linear-gradient(140deg,#f0a23a,#e05a2b);
    display:flex;align-items:center;justify-content:center;font-size:22px">◈</div>
  <div style="flex:1;min-width:0">
    <div style="font-size:13.5px;font-weight:700">一句话，5 秒成片</div>
    <div style="font-size:11.5px;color:#9aabc8;margin-top:3px">写个场景，AI 直接出竖版短片</div>
  </div>
  <a href="${BASE}/tool/image-tool.html" target="_blank" rel="noopener"
    style="flex:none;background:#fff;color:#0f1b33;font-size:12px;font-weight:800;padding:8px 12px;border-radius:8px;text-decoration:none">试试</a>
</div>`;

const CREATIVES = [
  { key: 'FMT-BANNER-01', format: 'banner', type: 'html', w: 300, h: 250, title: '翻一张牌，看今天该把力气花在哪',
    content: BANNER_HTML, landing: BASE + '/tool/tarot.html' },
  { key: 'FMT-MREC-01', format: 'mrec', type: 'html', w: 300, h: 250, title: '给你的落地页打个分',
    content: MREC_HTML, landing: BASE + '/tool/seo-check.html' },
  { key: 'FMT-NATIVE-01', format: 'native', type: 'native', w: 0, h: 0, title: NATIVE_JSON.title,
    content: JSON.stringify(NATIVE_JSON), landing: NATIVE_JSON.landingUrl },
  { key: 'FMT-REWARDED-01', format: 'rewarded', type: 'video', w: 0, h: 0, title: '看完这 5 秒，解锁今天的星盘相位',
    content: '', landing: BASE + '/tool/astrology.html', media: VIDEO, duration: 5 },
  { key: 'FMT-AIRESULT-01', format: 'ai_result', type: 'text', w: 0, h: 0, title: '下一段，让 AI 帮你写短一点',
    content: AIRESULT_COPY, landing: BASE + '/tool/writing-assistant.html' },
  { key: 'FMT-AIHINT-01', format: 'ai_hint', type: 'text', w: 0, h: 0, title: '一句话就能出 5 秒短片',
    content: AIHINT_COPY, landing: BASE + '/tool/image-tool.html' },
  { key: 'FMT-AITASK-01', format: 'ai_task', type: 'task', w: 0, h: 0, title: '答对一题，解锁完整三牌阵故事',
    content: JSON.stringify(TASK_JSON), landing: BASE + '/tool/tarot.html' },
  { key: 'FMT-PLAYABLE-01', format: 'playable', type: 'html', w: 320, h: 320, title: '点亮三颗星，看今天的运气方向',
    content: PLAYABLE_HTML, landing: BASE + '/tool/astrology.html' },
  { key: 'FMT-INTERSTITIAL-01', format: 'interstitial', type: 'html', w: 320, h: 420, title: '一张命盘，看清这十年',
    content: INTERSTITIAL_HTML, landing: BASE + '/tool/ziwei.html' },
  // 两个位同稿不同名：title 是本脚本的幂等键，必须唯一（曾因同名把 splash 行改成了 app_open）
  { key: 'FMT-SPLASH-01', format: 'splash', type: 'html', w: 0, h: 0, title: '开屏 · 今天的牌已经替你抽好了',
    content: SPLASH_HTML, landing: BASE + '/tool/tarot.html' },
  { key: 'FMT-FLOAT-01', format: 'float', type: 'html', w: 0, h: 0, title: '这段话，能让 AI 帮你写短一点',
    content: FLOAT_HTML, landing: BASE + '/tool/writing-assistant.html' },
  { key: 'FMT-INTERACTIVE-01', format: 'interactive', type: 'html', w: 320, h: 320, title: '转一下，看今天适合做什么',
    content: WHEEL_HTML, landing: BASE + '/tool/ziwei.html' },
  // 开屏与应用开屏是同一视觉、不同位置：广告主只维护一份稿，两个位各自有素材行
  { key: 'FMT-APPOPEN-01', format: 'app_open', type: 'html', w: 0, h: 0, title: '应用开屏 · 今天的牌已经替你抽好了',
    content: SPLASH_HTML, landing: BASE + '/tool/tarot.html' },
  { key: 'FMT-ICON-01', format: 'icon', type: 'html', w: 0, h: 0, title: 'AI 紫微斗数·8 秒排盘',
    content: ICON_HTML, landing: BASE + '/tool/ziwei.html' },
  { key: 'FMT-VIEW-01', format: 'view', type: 'html', w: 0, h: 0, title: '一句话，5 秒成片',
    content: VIEW_HTML, landing: BASE + '/tool/image-tool.html' },
  { key: 'FMT-AIINLINE-01', format: 'ai_inline', type: 'text', w: 0, h: 0, title: '生成完再改一版，不用重敲',
    content: '把结果粘进 AI 写作助手，一句提示就能换语气。', landing: BASE + '/tool/writing-assistant.html' },
  { key: 'FMT-AIFOLLOWUP-01', format: 'ai_followup', type: 'text', w: 0, h: 0, title: '还想问：怎么让这段更口语？',
    content: 'AI 写作助手有三个版本可对比。', landing: BASE + '/tool/writing-assistant.html' },
  { key: 'FMT-AIREWARD-01', format: 'ai_reward', type: 'text', w: 0, h: 0, title: '多看一条，多送 3 次生成额度',
    content: '任务刚做完，看一条广告换额度，完全自愿。', landing: BASE + '/tool/image-tool.html' },
  { key: 'FMT-PUSH-01', format: 'push', type: 'push', w: 0, h: 0, title: '推送 · 今天的牌已经替你抽好了',
    content: JSON.stringify({ title: '今天的牌已经替你抽好了', body: '点开看 30 秒解读，不用注册', url: BASE + '/tool/tarot.html' }),
    landing: BASE + '/tool/tarot.html' },
];

// 一条计划只投一个形态族：竞价侧 format_target_skip 会把不匹配的流量直接挡掉，
// 这样每个位置拿到的都是"为它做的素材"，不会出现 rewarded 计划抢原生位这种事。
const CAMPAIGNS = [
  { name: 'REALSET-BANNER', formats: 'banner,mrec,splash,app_open,float,icon,view,push', cpm: 6,
    creatives: ['FMT-BANNER-01', 'FMT-MREC-01', 'FMT-SPLASH-01', 'FMT-FLOAT-01', 'FMT-APPOPEN-01', 'FMT-ICON-01', 'FMT-VIEW-01', 'FMT-PUSH-01'] },
  { name: 'REALSET-NATIVE', formats: 'native', cpm: 7, creatives: ['FMT-NATIVE-01'] },
  { name: 'REALSET-REWARDED', formats: 'rewarded', cpm: 9, creatives: ['FMT-REWARDED-01'] },
  { name: 'REALSET-AI', formats: 'ai_result,ai_hint,ai_task,ai_inline,ai_followup,ai_reward', cpm: 2,
    creatives: ['FMT-AIRESULT-01', 'FMT-AIHINT-01', 'FMT-AITASK-01', 'FMT-AIINLINE-01', 'FMT-AIFOLLOWUP-01', 'FMT-AIREWARD-01'] },
  { name: 'REALSET-IMMERSIVE', formats: 'interstitial,playable,interactive', cpm: 5,
    creatives: ['FMT-PLAYABLE-01', 'FMT-INTERSTITIAL-01', 'FMT-INTERACTIVE-01'] },
];

// 新增两个形态位（站内全屏插屏 / 互动试玩）：此前 ad_units 没有这两个格式，
// 媒体侧就算写 data-format 也没有可下发单元，形态永远演示不出来。
// 品类只覆盖自营免费产品真实所在的垂类：用 'all' 会在任何品类（包括 QA 测试品类）里参竞，
// 把别人写的测试用例挤出胜者位；定向到真实品类也更符合"场景与意图匹配"的初衷。
const CATS = 'astrology,tools,education';   // ≤32 字符（adv_campaign.app_category 是 varchar(32)）

const UNITS = [
  { id: 'au_tarot_inter01', name: '塔罗-全屏插屏位', format: 'interstitial', floor: 2, pk: 'tarot' },
  { id: 'au_tarot_play01', name: '塔罗-试玩位', format: 'playable', floor: 2, pk: 'tarot' },
];

(async () => {
  const q = async (sql, p) => (DRY ? [[], null] : pool.query(sql, p));
  console.log(DRY ? '（dry-run，不写库）' : '写入数据库…');

  // ① 预算：广告主主体就是「免费产品自营」自己 → 无需划转（不凭空造钱、也不重复搬运）。
  const [[src]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [SRC]);
  if (!src) throw new Error('广告主余额不存在：' + SRC);
  console.log(`预算：广告主 ${ADV} 余额 ¥${(src.balance_micros / 1e6).toFixed(2)}（无需划转）`);

  // ② 素材 upsert（按 title 唯一识别，保证可重复执行）
  const crId = {};
  for (const c of CREATIVES) {
    const [[ex]] = await pool.query('SELECT id FROM creatives WHERE title=? AND advertiser=? LIMIT 1', [c.title, ADV]);
    if (ex) {
      crId[c.key] = ex.id;
      if (!DRY) await pool.query(
        `UPDATE creatives SET format=?,type=?,content=?,media_url=?,landing_url=?,width=?,height=?,duration_sec=?,
         creative_status='approved',review_note=? WHERE id=?`,
        [c.format, c.type, c.content, c.media || '', c.landing, c.w, c.h, c.duration || 0,
         '运营代建·自营分形态素材（' + c.key + '）', ex.id]);
      console.log(`  素材已存在 #${ex.id} ${c.key} → 更新`);
      continue;
    }
    if (DRY) { console.log(`  [dry] 新建素材 ${c.key}`); continue; }
    const [r] = await pool.query(
      `INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,
        duration_sec,creative_status,review_note,landing_type,file_size,omid)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,'approved',?,'h5',0,0)`,
      [ADV, 0, c.format, c.type, c.title, c.content, c.media || '', c.landing, c.w, c.h, c.duration || 0,
       '运营代建·自营分形态素材（' + c.key + '）']);
    crId[c.key] = r.insertId;
    console.log(`  新建素材 #${r.insertId} ${c.key}`);
  }

  // ③ 计划 upsert + 关联表（campaign_creative 是素材⇄计划的唯一真源）
  const campId = {};
  for (const cp of CAMPAIGNS) {
    const [[ex]] = await pool.query('SELECT id FROM adv_campaign WHERE name=? LIMIT 1', [cp.name]);
    // 预算合计必须 ≤ 账户余额（平台按「余额 − 已占用预算」判是否可成交）：
    // 5 条计划 × ¥15 = ¥75 ≤ 划转的 ¥80；之前每条 ¥20 合计 ¥100 > 余额 → 全场 nbr:3 无填充。
    const budget = 15 * 1e6, daily = 5 * 1e6, cpm = Math.round(cp.cpm * 1e6);
    if (ex) {
      campId[cp.name] = ex.id;
      if (!DRY) await pool.query(
        `UPDATE adv_campaign SET advertiser=?,budget_micros=?,target_cpm_micros=?,daily_cap_micros=?,
         ad_formats=?,app_category=?,status=1,review_status='approved',promotion_type='web',
         creative_id=?,review_note=? WHERE id=?`,
        [ADV, budget, cpm, daily, cp.formats, CATS, crId[cp.creatives[0]] || 0,
         '运营代建·自营分形态计划（形态定向 ' + cp.formats + '）', ex.id]);
      console.log(`  计划已存在 #${ex.id} ${cp.name} → 更新`);
    } else if (!DRY) {
      const [r] = await pool.query(
        `INSERT INTO adv_campaign (name,advertiser,budget_micros,status,country,app_category,creative_html,landing_url,
          target_cpm_micros,review_status,goal_type,daily_cap_micros,geo_country,creative_id,is_test,promotion_type,
          ad_formats,review_note,bid_strategy)
         VALUES (?,?,?,1,'CN',?,'',?,?,'approved','CPM',?,'CN',?,0,'web',?,?,'MAX')`,
        [cp.name, ADV, budget, CATS, BASE + '/tool/tarot.html', cpm, daily, crId[cp.creatives[0]] || 0,
         cp.formats, '运营代建·自营分形态计划（形态定向 ' + cp.formats + '）']);
      campId[cp.name] = r.insertId;
      console.log(`  新建计划 #${r.insertId} ${cp.name}`);
    }
    if (DRY) continue;
    for (const k of cp.creatives) {
      const id = crId[k]; if (!id) continue;
      await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id,creative_id,advertiser) VALUES (?,?,?)',
        [campId[cp.name], id, ADV]);
      await pool.query('UPDATE creatives SET campaign_id=? WHERE id=?', [campId[cp.name], id]);
    }
  }

  // ④ 新形态广告位
  for (const u of UNITS) {
    if (DRY) { console.log('  [dry] 广告位 ' + u.id); continue; }
    await pool.query(
      `INSERT IGNORE INTO ad_units (ad_unit_id,publisher,name,format,floor_cny,status,app_id,freq_cap,freq_window_hours,
        refresh_interval,size,geo,bid_strategy,review_status,source,visible,created_by,product_key)
       VALUES (?,?,?,?,?,1,0,0,24,0,'',?,'MAX','approved','ops',1,'ops:scene-formats',?)`,
      [u.id, 'dellai.xyz', u.name, u.format, u.floor, 'CN', u.pk]);
    console.log('  广告位 ' + u.id + ' ' + u.name);
  }

  // ⑤ 暂停旧的通用计划：它们的 'any' 素材正是"每个形态看起来都一样"的来源
  if (!DRY) {
    const [r] = await pool.query(
      "UPDATE adv_campaign SET status=0, review_note=CONCAT(IFNULL(review_note,''),' | 2026-10-29 由分形态计划替代') WHERE advertiser=? AND (name LIKE 'XSELL-%' OR name LIKE 'REWARDED-FILL-%') AND status=1",
      [SRC]);
    console.log(`  暂停旧通用计划 ${r.affectedRows} 条（XSELL-*）`);
  }

  // ⑥ 自检
  if (!DRY) {
    const [rows] = await pool.query(
      `SELECT c.id,c.name,c.ad_formats,c.status,c.target_cpm_micros,
              GROUP_CONCAT(CONCAT(cr.format,'#',cr.id) ORDER BY cr.id) crs
       FROM adv_campaign c LEFT JOIN campaign_creative cc ON cc.campaign_id=c.id
       LEFT JOIN creatives cr ON cr.id=cc.creative_id
       WHERE c.advertiser=? GROUP BY c.id ORDER BY c.id`, [ADV]);
    console.table(rows);
  }
  await pool.end();
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
