# -*- coding: utf-8 -*-
# _seo_check_loop.py —— seo-check 闭环：体检→一键修复→订阅 CTA（R-J 前端串接）
import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
p = 'public/tool/seo-check.html'
s = open(p, encoding='utf-8').read()

# ── 1. JS 注入（在 btn-seo-check.onclick 的 catch/finally 块之后）──
js_fn = """
  async function genLlms() {
    var url = (window.__SEO_LAST && window.__SEO_LAST.finalUrl) || document.getElementById('seo-check-url').value.trim();
    var btn = document.getElementById('fix-llms-btn'); var out = document.getElementById('fix-llms-out');
    btn.disabled = true; btn.textContent = '生成中...'; out.style.display = 'block'; out.textContent = '抓取中…';
    try {
      const r = await fetch('/api/seo/llms-generate?url=' + encodeURIComponent(url));
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      out.textContent = d.llms_txt;
      btn.textContent = '✓ 已生成——复制到站点根目录 /llms.txt';
      btn.onclick = function() { navigator.clipboard.writeText(d.llms_txt); btn.textContent = '✓ 已复制'; };
    } catch (e) { out.textContent = '失败：' + e.message; btn.disabled = false; btn.textContent = '重新生成'; }
  }
  async function genAdcp() {
    var url = (window.__SEO_LAST && window.__SEO_LAST.finalUrl) || document.getElementById('seo-check-url').value.trim();
    var btn = document.getElementById('fix-adcp-btn'); var out = document.getElementById('fix-adcp-out');
    btn.disabled = true; btn.textContent = '体检中...';
    try {
      const r = await fetch('/api/seo/adcp-readiness?url=' + encodeURIComponent(url));
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      var items = (d.items || []).map(function(i) {
        return '<div style="display:flex;gap:6px;align-items:flex-start;margin:3px 0">' +
          '<span style="color:' + (i.ok ? '#34d399' : '#f87171') + ';flex:0 0 18px">' + (i.ok ? '✓' : '✗') + '</span>' +
          '<span style="flex:1"><b>' + i.item + '</b>' + (i.ok ? '' : '<br><span style="color:#9aa0ad;font-size:11px">' + i.fix + '</span>') + '</span></div>';
      }).join('');
      out.innerHTML = '<div style="font-size:18px;font-weight:800;color:#c4b5fd;margin-bottom:8px">AdCP 就绪分：' + d.score + ' / ' + d.total + '</div>' + items +
        '<div style="margin-top:10px;font-size:12px;color:#9aa0ad">这是改造前基线——修复后重跑即可对比分数变化。</div>';
      btn.textContent = '✓ 报告已生成（整改后重跑对比）';
    } catch (e) { out.innerHTML = '<div class="err">' + e.message + '</div>'; btn.disabled = false; }
  }
"""

# ── 2. HTML 面板（体检结果后面）──
html_panel = """
  <div id="fix-panel" style="display:none;margin-top:14px;background:rgba(139,92,246,.06);border:1px solid rgba(139,92,246,.2);border-radius:10px;padding:16px">
    <div style="font-size:14px;font-weight:700;color:#c4b5fd;margin-bottom:8px">🔧 一键修复 — Agent 化改造</div>
    <div style="font-size:12.5px;color:#9aa0ad;margin-bottom:10px">体检发现 <span id="fix-problems">—</span> 项待修复。免费工具帮你生成修复交付物：</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">
      <button id="fix-llms-btn" onclick="genLlms()" style="padding:10px 18px;border:1px solid rgba(139,92,246,.3);border-radius:9px;background:rgba(139,92,246,.10);color:#c4b5fd;font-weight:700;font-size:13px;cursor:pointer">📝 生成 llms.txt 草稿</button>
      <button id="fix-adcp-btn" onclick="genAdcp()" style="padding:10px 18px;border:1px solid rgba(139,92,246,.3);border-radius:9px;background:rgba(139,92,246,.10);color:#c4b5fd;font-weight:700;font-size:13px;cursor:pointer">📊 AdCP 就绪报告</button>
    </div>
    <pre id="fix-llms-out" style="display:none;background:#0b1220;border:1px solid #262a35;border-radius:8px;padding:12px;font-size:11.5px;max-height:300px;overflow:auto;white-space:pre-wrap;color:#a5b4fc"></pre>
    <div id="fix-adcp-out" style="margin-top:10px"></div>
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid #262a35;font-size:12.5px">
      <span style="color:#c4b5fd;font-weight:700">修复好了？让它持续被监控：</span>
      <a href="/geo-subscribe.html" style="color:#8b5cf6;font-weight:700">GEO 订阅 ¥99/月起 →</a>
      <span style="color:#9aa0ad;font-size:11px">自动周检 + diff 报告 + 引用份额追踪，整改见效自动对比分数。</span>
    </div>
  </div>
"""

# ── 3. 注入点 ──
# HTML 面板：插在「想让这个对比每周自动追踪」那一行之前
html_ins_marker = '<div class="tip dim">想让这个对比每周自动追踪'
if html_ins_marker in s:
    s = s.replace(html_ins_marker, html_panel + '\n  ' + html_ins_marker, 1)
    print('[OK] HTML 面板注入')
else:
    print('[MISS] HTML 面板注入点')

# JS 函数：插在 btn-seo-check.onclick 的赋值行之前
js_ins_marker = " document.getElementById('btn-seo-check').onclick = async function () {"
if js_ins_marker in s:
    s = s.replace(js_ins_marker, js_fn + '\n' + js_ins_marker, 1)
    print('[OK] JS 函数注入')
else:
    print('[MISS] JS 函数注入点')

# ── 4. 体检完成后显示修复面板 ──
show_marker = "resDiv.style.display = 'block';\n window.__SEO_LAST = data;"
if show_marker in s:
    s = s.replace(show_marker,
        show_marker + '\n var fp = document.getElementById("fix-panel"); if (fp) { fp.style.display = "block"; fp.dataset.url = data.finalUrl || url; document.getElementById("fix-problems").textContent = (data.suggestions || []).length + " 项待修复"; }', 1)
    print('[OK] 显示联动注入')
else:
    print('[WARN] 显示联动标记未找到，用替代方案')
    # 尝试单行版本
    alt = "resDiv.style.display = 'block';"
    if alt in s:
        s = s.replace(alt,
            alt + ' var fp = document.getElementById("fix-panel"); if (fp && window.__SEO_LAST) { fp.style.display = "block"; fp.dataset.url = window.__SEO_LAST.finalUrl || url; var fp2 = document.getElementById("fix-problems"); if (fp2) fp2.textContent = (window.__SEO_LAST.suggestions || []).length + " 项待修复"; }', 1)
        print('[OK] 替代显示联动')

# ── 5. 挂 CTA 到订阅 ──
cta_marker = '绑定域名持续监控</a></div>'
if cta_marker in s:
    s = s.replace(cta_marker,
        '绑定域名持续监控</a> · <a href="/geo-subscribe.html" style="color:#c4b5fd;font-weight:700">订阅 ¥99/月起 →</a></div>', 1)
    print('[OK] CTA 挂到订阅')

open(p, 'w', encoding='utf-8').write(s)
print('DONE')
