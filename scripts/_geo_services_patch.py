# -*- coding: utf-8 -*-
# _geo_services_patch.py —— 交付台补订阅订单面板 + SOP 第 0 步（2026-11-03）
import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
p = 'public/geo-services.html'
s = open(p, encoding='utf-8').read()

# ── 1. SOP 第 0 步 ──
old_sop = '<div class="step"><div class="n">1</div><div><b>接入建档</b>'
new_sop = ('<div class="step"><div class="n">0</div><div><b>下单收款</b>：客户在 <a href="/geo-subscribe.html">'
           '/geo-subscribe.html</a> 自助下单（GEO 订阅 / 验证包），转账备注订单号；下方「订阅订单」里确认到账 '
           '→ 自动建档 + 写监控档位（本页档案 / 到期提醒随之生效）。</div></div>\n    '
           '<div class="step"><div class="n">1</div><div><b>接入建档</b>')
assert old_sop in s, 'sop anchor'
s = s.replace(old_sop, new_sop, 1)

# ── 2. 订阅订单面板（插在绑定表单 panel 结束后）──
anchor = '<span class="muted" id="bOut"></span>\n  </div>'
assert anchor in s, 'panel anchor'
panel = ('<span class="muted" id="bOut"></span>\n  </div>\n\n'
         '  <div class="panel">\n'
         '    <h2>订阅订单（geo-subscribe 自助下单）</h2>\n'
         '    <div class="muted" style="margin-bottom:8px">待确认（pending_confirm）= 客户已标已付、等核账；确认后自动写监控档位与有效期。</div>\n'
         '    <div id="subOrders" class="muted">加载中…</div>\n'
         '  </div>\n'
         '  <div class="panel">\n'
         '    <h2>服务档案')
s = s.replace(anchor, panel, 1)

# ── 3. JS：load() 里挂 loadSubOrders() ──
old_call = "      document.querySelectorAll('[data-un]').forEach(b=>b.onclick=async()=>{"
assert old_call in s, 'call anchor'
s = s.replace(old_call, "      loadSubOrders();\n" + old_call, 1)

# ── 4. loadSubOrders 函数定义（挂在 btnBind 绑定之前）──
marker = "  $('btnBind').onclick=async()=>{"
assert marker in s, 'fn anchor'
fn = (
"  async function loadSubOrders(){\n"
"    try{\n"
"      const r=await fetch('/api/admin/geo/sub-orders'), d=await r.json();\n"
"      const box=document.getElementById('subOrders');\n"
"      const rows=(d.orders||[]).filter(o=>o.status==='pending_confirm'||o.status==='pending');\n"
"      const done=(d.orders||[]).filter(o=>o.status==='paid_active');\n"
"      if(!rows.length&&!done.length){ box.innerHTML='<span class=\"muted\">暂无订阅订单。客户在 /geo-subscribe.html 下单后出现在这里。</span>'; return; }\n"
"      let h='';\n"
"      if(rows.length){\n"
"        h+='<table><tr><th>订单号</th><th>联系</th><th>计划</th><th>金额</th><th>域名</th><th>凭证</th><th></th></tr>'+rows.map(function(o){\n"
"          var doms=[]; try{ doms=(typeof o.domains==='string')?JSON.parse(o.domains):(o.domains||[]); }catch(e){}\n"
"          return '<tr><td>'+o.order_no+'</td><td>'+esc(o.contact)+'</td><td>'+(o.plan==='vpack'?'验证包':o.plan+'×'+o.months)+'</td><td>¥'+o.amount_cny+'</td><td>'+esc(doms.join(', ')||'—')+'</td><td class=\"muted\">'+esc(o.pay_note||'—')+'</td>'+\n"
"            '<td><button style=\"padding:3px 10px;font-size:11px\" data-confirm=\"'+o.order_no+'\">确认到账</button></td></tr>';\n"
"        }).join('')+'</table>';\n"
"      }\n"
"      if(done.length){ h+='<div class=\"muted\" style=\"margin-top:8px\">已开通：'+done.map(function(o){return o.order_no+'（至 '+(o.expires_at||'').slice(0,10)+'）';}).join('、')+'</div>'; }\n"
"      box.innerHTML=h;\n"
"      box.querySelectorAll('[data-confirm]').forEach(function(b){ b.onclick=async function(){\n"
"        if(!confirm('确认订单 '+b.getAttribute('data-confirm')+' 已到账？确认后自动建档开通。'))return;\n"
"        b.disabled=true;\n"
"        const r=await fetch('/api/admin/geo/sub-orders/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({order_no:b.getAttribute('data-confirm')})});\n"
"        const d=await r.json();\n"
"        if(d.ok){ alert('已开通 ✓ 到期 '+(d.expires_at||'').slice(0,10)+'，绑定域名 '+d.domains_bound+' 个'); load(); }\n"
"        else { alert('失败：'+(d.error||('HTTP '+r.status))); b.disabled=false; }\n"
"      };});\n"
"    }catch(e){ document.getElementById('subOrders').innerHTML='<span style=\"color:#f87171\">加载失败：'+esc(e.message)+'（401 请先登录 admin）</span>'; }\n"
"  }\n"
) + marker
s = s.replace(marker, fn, 1)
open(p, 'w', encoding='utf-8').write(s)
print('[OK] 交付台补丁全部落位')
