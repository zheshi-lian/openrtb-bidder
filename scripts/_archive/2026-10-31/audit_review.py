import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 探测 admin 审核相关端点
endpoints = [
  ('/api/admin/review', {'id':274}),
  ('/api/admin/creative/review', {'id':274}),
  ('/api/admin/creatives/review', {'id':274}),
  ('/api/admin/campaign/review', {'id':99026}),
  ('/api/admin/campaigns/review', {'id':99026}),
  ('/api/admin/reviews', {}),
  ('/api/review', {'id':274}),
  ('/api/creatives/274', {'review_status':'approved'}),
  ('/api/creative/review', {'id':274,'action':'approve'}),
  ('/api/campaign/review', {'id':99026,'action':'approve'}),
]
for p, body in endpoints:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=json.dumps(body).encode(), headers=H), timeout=6)
        print(p, '->', r.status, r.read().decode('utf-8',errors='replace')[:200])
    except urllib.error.HTTPError as e:
        body_str = e.read().decode('utf-8',errors='replace')[:100]
        if 'Cannot' in body_str: pass  # 404 skip
        else: print(p, 'HTTP', e.code, body_str)
    except Exception as e:
        print(p, 'ERR', str(e)[:60])