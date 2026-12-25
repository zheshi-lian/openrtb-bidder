/* 免费体检工具页交互（自吃狗粮：内联 JS 外置，使工具页按自家 audit() 口径满分） */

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

 document.getElementById('btn-seo-check').onclick = async function () {
 const url = document.getElementById('seo-check-url').value.trim();
 if (!url) return alert('请输入 URL');
 const btn = this;
 const resDiv = document.getElementById('seo-check-result');
 const scoreDiv = document.getElementById('seo-check-score');
 const sugDiv = document.getElementById('seo-check-suggestions');

 btn.disabled = true; btn.textContent = '分析中...';
 resDiv.style.display = 'none';

 try {
 const r = await fetch('/api/seo-check?url=' + encodeURIComponent(url));
 const data = await r.json();
 if (data.error) throw new Error(data.error);

 const diffTxt = (data.score_diff != null)
 ? (data.score_diff > 0 ? '（较上次 ▲+' + data.score_diff + '，整改见效了）' : data.score_diff < 0 ? '（较上次 ▼' + data.score_diff + '）' : '（与上次持平）')
 : '';
 scoreDiv.innerHTML = '综合健康分: ' + data.finalScore + ' / 100 <span style="font-size:14px;color:' + (data.score_diff > 0 ? '#34d399' : '#9aa0ad') + '">' + diffTxt + '</span>'
 + (data.score_diff != null ? '<div style="font-size:12px;color:#9aa0ad;font-weight:400">想让这个对比每周自动追踪？<a href="/growth-geo.html" style="color:#a78bfa">绑定域名持续监控</a> · <a href="/geo-subscribe.html" style="color:#c4b5fd;font-weight:700">订阅 ¥99/月起 →</a></div>' : '');
 sugDiv.innerHTML = (data.suggestions || []).map(s => '• ' + s).join('<br>');
 resDiv.style.display = 'block';
 window.__SEO_LAST = data;
 var fp = document.getElementById("fix-panel"); if (fp) { fp.style.display = "block"; fp.dataset.url = data.finalUrl || url; document.getElementById("fix-problems").textContent = (data.suggestions || []).length + " 项待修复"; }
 const db = document.getElementById('deepBtn');
 const dOut = document.getElementById('deepOut');
 if (db) { db.style.display = 'block'; db.disabled = false; db.textContent = '🚀 看视频解锁「AI 深度整改方案」（七天整改清单 + llms.txt 草稿）'; }
 if (dOut) dOut.innerHTML = '';
 } catch (e) {
 alert('体检失败: ' + e.message);
 } finally {
 btn.disabled = false; btn.textContent = 'AI 体检';
 }
};
/* 留资：整改前后对比案例（source=seo-check，note 由服务端按 url+分数重建） */
async function seoLeadSubmit(){
 const em = (document.getElementById('seoLeadEmail').value || '').trim();
 const out = document.getElementById('seoLeadOut');
 const btn = document.getElementById('seoLeadBtn');
 if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)){ out.textContent=' 请填写有效邮箱'; out.style.color='#f87171'; return; }
 const d = window.__SEO_LAST || {};
 btn.disabled = true; out.textContent=' 提交中…'; out.style.color='#9aa0ad';
 try{
 const r = await fetch('/api/public/growth/lead', { method:'POST', headers:{'Content-Type':'application/json'},
 body: JSON.stringify({ contact: em, source: 'seo-check', url: d.url || document.getElementById('seo-check-url').value.trim(),
 finalScore: d.finalScore == null ? '' : d.finalScore, bundle: 'seo-check-tool' }) });
 const b = await r.json();
 if(!r.ok || !b.ok){ out.textContent=' 提交失败：'+(b.error||'请稍后重试'); out.style.color='#f87171'; btn.disabled=false; return; }
 out.textContent=' 已记录（#'+b.id+'），运营会按邮箱跟进'; out.style.color='#34d399';
 if(window.alTrack) alTrack('seo_lead_submitted', {});
 }catch(e){ out.textContent=' 网络错误：'+e.message; out.style.color='#f87171'; btn.disabled=false; }
}
/* AI 深度整改方案（激励解锁）：单元由引擎下发；空拍/异常免费展开 */
(function () {
 const db = document.getElementById('deepBtn');
 if (!db) return;
 function expandDeep() {
 const d = window.__SEO_LAST || {};
 const payload = JSON.stringify({ url: d.url || document.getElementById('seo-check-url').value.trim(),
 finalScore: d.finalScore, suggestions: (d.suggestions || []).slice(0, 10),
 hasLlmsTxt: d.hasLlmsTxt, hasRobotsTxt: d.hasRobotsTxt, status: d.status });
 db.disabled = true; db.textContent = '正在生成深度整改方案…';
 fetch('/api/ai-tool', { method: 'POST', headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ tool: 'seocheck', content: payload }) })
 .then(r => r.json())
 .then(j => {
 if (!j.ok) throw new Error(j.message || j.error || '生成失败');
 document.getElementById('deepOut').innerHTML = '<div style="border-top:1px solid #262a35;padding-top:12px"><b style="color:#9fd4ff">【AI 深度整改方案】</b>\n' +
 String(j.result || '').replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</div>';
 db.style.display = 'none';
 if (window.alTrack) alTrack('seochk_deep_unlocked', {});
 }).catch(e => {
 db.disabled = false; db.textContent = '🚀 看视频解锁「AI 深度整改方案」（七天整改清单 + llms.txt 草稿）';
 document.getElementById('deepOut').innerHTML = '<div class="small" style="color:#fca5a5">' + (e.message || '生成失败') + '</div>';
 });
 }
 db.onclick = function () {
 if (window.alTrack) alTrack('seochk_unlock_click', {});
 const unit = ((window.SEOCHECK_PLACEMENTS || {}).seochk_deep_unlock || {}).ad_unit_id;
 if (!window.平台 || !平台.showRewarded || !unit) { expandDeep(); return; }
 db.disabled = true; db.textContent = '正在加载广告…';
 平台.showRewarded({ adUnit: unit, placement: 'seochk_deep_unlock' }).then(r => {
 if (r && r.granted) { if (window.alTrack) alTrack('rewarded_granted', {}); expandDeep(); return; }
 const why = (r && r.reason) || 'UNKNOWN';
 const canFallback = why === 'no_fill' || why === 'NO_FILL' || why === 'network_error' || why === 'REWARD_URL_MISSING';
 if (canFallback) { expandDeep(); return; }
 db.disabled = false; db.textContent = '🚀 看视频解锁「AI 深度整改方案」（七天整改清单 + llms.txt 草稿）';
 document.getElementById('deepOut').innerHTML = '<div class="small">' + (why === 'ABANDONED' || why === 'INCOMPLETE_WATCH' ? '要看完整个视频才能解锁哦。' : '广告未完成（' + why + '）。') + '</div>';
 }).catch(() => { db.disabled = false; db.textContent = '🚀 看视频解锁「AI 深度整改方案」（七天整改清单 + llms.txt 草稿）'; });
 };
})();
// 按钮事件绑定（原内联 onclick 外置到此，defer 执行时 DOM 已就绪）
document.getElementById('seoLeadBtn').onclick = seoLeadSubmit;
document.getElementById('fix-llms-btn').onclick = genLlms;
document.getElementById('fix-adcp-btn').onclick = genAdcp;
// 支持 ?url= 预填并自动体检（广告主建计划页「落地页 AI 体检」的「看完整报告」直达这里）
(function () {
 var u = new URLSearchParams(location.search).get('url');
 if (!u) return;
 document.getElementById('seo-check-url').value = u;
 document.getElementById('btn-seo-check').click();
})();
