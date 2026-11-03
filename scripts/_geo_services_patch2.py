# -*- coding: utf-8 -*-
# _geo_services_patch2.py —— 补 loadSubOrders 函数定义（2026-11-03）
import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
p = 'public/geo-services.html'
s = open(p, encoding='utf-8').read()
if 'async function loadSubOrders' in s:
    print('[SKIP] 已存在')
else:
    marker = "  $('btnBind').onclick=async()=>{"
    assert marker in s, 'fn anchor'
    lines = [
    "  async function loadSubOrders(){",
    "    try{",
    "      const r=await fetch('/api/admin/geo/sub-orders'), d=await r.json();",
    "      const box=document.getElementById('subOrders');",
    "      const rows=(d.orders||[]).filter(function(o){return o.status==='pending_confirm'||o.status==='pending';});",
    "      const done=(d.orders||[]).filter(function(o){return o.status==='paid_active';});",
    "      if(!rows.length&&!done.length){ box.innerHTML='<span class=\"muted\">暂无订阅订单。客户在 /geo-subscribe.html 下单后出现在这里。</span>'; return; }",
    "      let h='';",
    "      if(rows.length){",
    "        h+='<table><tr><th>订单号</th><th>联系</th><th>计划</th><th>金额</th><th>域名</th><th>凭证</th><th></th></tr>'+rows.map(function(o){",
    "          var doms=[]; try{ doms=(typeof o.domains==='string')?JSON.parse(o.domains):(o.domains||[]); }catch(e){}",
    "          return '<tr><td>'+o.order_no+'</td><td>'+esc(o.contact)+'</td><td>'+(o.plan==='vpack'?'验证包':o.plan+'×'+o.months)+'</td><td>¥'+o.amount_cny+'</td><td>'+esc(doms.join(', ')||'—')+'</td><td class=\"muted\">'+esc(o.pay_note||'—')+'</td>'+",
    "            '<td><button style=\"padding:3px 10px;font-size:11px\" data-confirm=\"'+o.order_no+'\">确认到账</button></td></tr>';",
    "        }).join('')+'</table>';",
    "      }",
    "      if(done.length){ h+='<div class=\"muted\" style=\"margin-top:8px\">已开通：'+done.map(function(o){return o.order_no+'（至 '+(o.expires_at||'').slice(0,10)+'）';}).join('、')+'</div>'; }",
    "      box.innerHTML=h;",
    "      box.querySelectorAll('[data-confirm]').forEach(function(b){ b.onclick=async function(){",
    "        if(!confirm('确认订单 '+b.getAttribute('data-confirm')+' 已到账？确认后自动建档开通。'))return;",
    "        b.disabled=true;",
    "        const r=await fetch('/api/admin/geo/sub-orders/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({order_no:b.getAttribute('data-confirm')})});",
    "        const d=await r.json();",
    "        if(d.ok){ alert('已开通 ✓ 到期 '+(d.expires_at||'').slice(0,10)+'，绑定域名 '+d.domains_bound+' 个'); load(); }",
    "        else { alert('失败：'+(d.error||('HTTP '+r.status))); b.disabled=false; }",
    "      };});",
    "    }catch(e){ document.getElementById('subOrders').innerHTML='<span style=\"color:#f87171\">加载失败：'+esc(e.message)+'（401 请先登录 admin）</span>'; }",
    "  }",
    ]
    s = s.replace(marker, '\n'.join(lines) + '\n' + marker, 1)
    open(p, 'w', encoding='utf-8').write(s)
    print('[OK] 函数定义已注入')
