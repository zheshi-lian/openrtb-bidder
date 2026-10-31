import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 探测 admin token 下能访问哪些端点（GET）
endpoints = [
  '/api/console/overview',
  '/api/accounts',
  '/api/ad-units',
  '/api/admin/invites',
  '/api/reports/settlement',
  '/api/reports/reconciliation',
  '/api/reports/publisher',
  '/api/admin/review',
  '/api/admin/review/pending',
  '/api/admin/accounts',
  '/api/admin/publishers',
  '/api/admin/campaigns',
  '/api/admin/creatives',
  '/api/creatives',
  '/api/campaigns',
]
for p in endpoints:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, headers=H), timeout=6)
        body = r.read().decode('utf-8', errors='replace')
        if len(body) > 250: body = body[:250] + '...'
        print('GET  '+p.ljust(40), r.status, body)
    except urllib.error.HTTPError as e:
        body = e.read().decode('utf-8', errors='replace')
        if 'Cannot' in body: pass  # 404 skip
        else: print('GET  '+p.ljust(40), e.code, body[:150])