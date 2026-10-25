/* 一次性站点级规范化脚本（2026-10-22）
 * 只处理 public/*.html 的当前版本，跳过 *_改前备份_* / *_当前版本_*。
 * 所有改动都在字符串层完成并保留原文件的换行风格；脚本可重复执行。
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const pub = path.join(root, 'public');

const SKIP = /改前备份|当前版本/;
const report = { files: 0, viewport: 0, early: 0, cf: 0, beacon: 0, dirnav: 0, perf: 0, lazy: 0, auth: 0 };

for (const file of fs.readdirSync(pub)) {
  if (!file.endsWith('.html') || SKIP.test(file)) continue;
  const full = path.join(pub, file);
  let s = fs.readFileSync(full, 'utf8');
  const before = s;
  const NL = s.includes('\r\n') ? '\r\n' : '\n';
  report.files++;

  /* 1) viewport：移动端没有它，整页按 980px 渲染再缩小，字小、按钮难点 */
  if (!/<meta[^>]+name=["']viewport["']/i.test(s)) {
    const tag = '<meta name="viewport" content="width=device-width,initial-scale=1">';
    if (/<meta[^>]+charset[^>]*>/i.test(s)) {
      s = s.replace(/(<meta[^>]+charset[^>]*>)/i, '$1' + NL + tag);
    } else {
      s = s.replace(/<head[^>]*>/i, m => m + NL + tag);
    }
    report.viewport++;
  }

  /* 2) 首帧深色底：避免深色主题页面先闪一帧白，再变黑 */
  if (!/id="early-dark"/.test(s)) {
    const block = '<meta name="color-scheme" content="dark" id="early-dark-meta">' + NL +
      '<style id="early-dark">html,body{background:#0a0e1a;color-scheme:dark}</style>';
    if (/<meta[^>]+charset[^>]*>/i.test(s)) {
      s = s.replace(/(<meta[^>]+charset[^>]*>)/i, '$1' + NL + block);
    } else {
      s = s.replace(/<head[^>]*>/i, m => m + NL + block);
    }
    report.early++;
  }

  /* 3) Cloudflare 注入的挑战脚本：隐藏 iframe + 外部 jsd/main.js，
   *    国内网络下会一直挂起连接，且对本平台（自有登录）没有任何用处。 */
  const cfRe = /<script>\(function\(\)\{function c\(\)\{var b=a\.contentDocument[\s\S]*?\}\)\(\);<\/script>/g;
  s = s.replace(cfRe, m => { report.cf++; return ''; });

  /* 4) Cloudflare Insights 埋点：外部域名 + 每次导航一个请求，去掉 */
  const beaconRe = /<script[^>]*src=["']https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js[^>]*><\/script>/g;
  s = s.replace(beaconRe, m => { report.beacon++; return ''; });

  /* 5) 三级目录宿主：去掉 .panel 与 14px 内联 padding（否则与页头/内容左边缘错位） */
  if (/id=["']dirnav["']/i.test(s)) {
    s = s.replace(/<div([^>]*\bid=["']dirnav["'][^>]*)>/i, (m, attrs) => {
      if (!/style=["'][^"']*padding/i.test(attrs)) return m;
      let a = attrs
        .replace(/\s*style=(["'])[^"']*padding[^"']*\1/i, '')
        .replace(/\bclass=(["'])([^"']*)\1/i, (mm, q, cls) => {
          const parts = cls.split(/\s+/).filter(x => x && x !== 'panel');
          if (!parts.includes('dirnav')) parts.unshift('dirnav');
          return 'class=' + q + parts.join(' ') + q;
        });
      if (!/\bclass=/i.test(a)) a += ' class="dirnav"';
      report.dirnav++;
      return '<div' + a + '>';
    });
  }

  /* 6) 点击即时反馈 / 预取：所有页面统一在 </body> 前加载 */
  if (!/src=["']\/perf\.js/.test(s)) {
    if (/<\/body>/i.test(s)) {
      s = s.replace(/<\/body>/i, '<script src="/perf.js" defer></script>' + NL + '</body>');
      report.perf++;
    }
  }

  /* 7) 图片：首屏之后的图延迟加载，全部异步解码 */
  let imgIndex = 0;
  s = s.replace(/<img\b[^>]*>/gi, tag => {
    imgIndex++;
    let t = tag;
    if (!/\bdecoding=/i.test(t)) t = t.replace(/<img\b/i, '<img decoding="async"');
    if (imgIndex > 2 && !/\bloading=/i.test(t)) t = t.replace(/<img\b/i, '<img loading="lazy"');
    if (t !== tag) report.lazy++;
    return t;
  });

  /* 8) 帮助页 / 家庭作业页：nav.js 站点导航 + admin.js 旧登录条会叠在一起 */
  if (!/window\.AUTH_NO_BAR/.test(s) && /<script src="\/admin\.js"><\/script>/.test(s) &&
      !/id=["']ctop["']/.test(s)) {
    s = s.replace('<script src="/admin.js"></script>',
      '<script>window.AUTH_NO_BAR=true</script><script src="/admin.js"></script>');
    report.auth++;
  }

  if (s !== before) fs.writeFileSync(full, s, 'utf8');
}

console.log(JSON.stringify(report, null, 2));
