/* ambience.js —— 星穹氛围层（2026-10-27 C 端重构）
 *
 * 一个低开销 canvas 星空：~110 颗星，缓慢闪烁 + 微漂移，铺满视口固定在背景。
 * 设计纪律：
 *   - 纯装饰：不监听任何交互、不请求任何接口、不写存储；
 *   - 性能：单 canvas / requestAnimationFrame / DPR 感知 / 页面隐藏时暂停；
 *   - 无障碍：prefers-reduced-motion 时只画一帧静态星空，不动画；
 *   - 视觉：星星很小很暗（金白色，透明度峰值 0.75），只为"夜空"氛围，绝不抢内容。
 * 用法：<script src="/ambience.js?v=1" defer></script>
 */
(function () {
  'use strict';
  if (document.getElementById('ambience-canvas')) return;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  } catch (e) {}

  var c = document.createElement('canvas');
  c.id = 'ambience-canvas';
  c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:-1;';
  (document.body || document.documentElement).appendChild(c);
  var ctx = c.getContext('2d');
  if (!ctx) { c.remove(); return; }

  var W = 0, H = 0, DPR = Math.min(window.devicePixelRatio || 1, 2);
  var stars = [];
  function resize() {
    W = window.innerWidth; H = window.innerHeight;
    c.width = W * DPR; c.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    var n = Math.min(140, Math.round(W * H / 12000));
    stars = [];
    for (var i = 0; i < n; i++) {
      stars.push({
        x: Math.random() * W, y: Math.random() * H,
        r: Math.random() * 1.1 + 0.3,                    // 0.3–1.4px
        base: Math.random() * 0.35 + 0.12,               // 基础亮度
        amp: Math.random() * 0.28,                        // 闪烁幅度
        phase: Math.random() * Math.PI * 2,
        speed: Math.random() * 0.0009 + 0.0003,          // 闪烁速度
        drift: Math.random() * 0.02 + 0.004              // 缓慢漂移 px/帧
      });
    }
  }
  window.addEventListener('resize', resize);

  var t0 = Date.now();
  function frame() {
    if (document.hidden) { requestAnimationFrame(frame); return; }
    var t = Date.now() - t0;
    ctx.clearRect(0, 0, W, H);
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      s.x += s.drift; if (s.x > W + 2) s.x = -2;
      var a = s.base + s.amp * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
      ctx.globalAlpha = Math.max(0.05, Math.min(0.75, a));
      ctx.fillStyle = '#f3ecd8';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, 6.2832);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  }
  resize();
  requestAnimationFrame(frame);
})();
