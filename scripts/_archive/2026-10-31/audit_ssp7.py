import json, urllib.request, urllib.error
H1 = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization": "Bearer " + open('d:/训练数据/admin_tok.txt').read().strip()}

targets = [
  ('/api/admin/creatives', {"limit":50}),
  ('/api/admin/campaigns', {"limit":50}),
  ('/api/admin/accounts',  {"limit":50}),
  ('/api/admin/publishers', {"limit":50}),
  ('/api/admin/advertisers', {"limit":50}),
]
for p, body in targets:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=json.dumps(body).encode(), headers=H1), timeout=10)
        body2 = r.read().decode('utf-8', errors='replace')
        d = json.loads(body2)
        print(p)
        if isinstance(d, dict):
            print('  keys:', list(d.keys())[:15])
            rows = d.get('items') or d.get('rows') or d.get('data') or []
            if rows:
                print('  n=', len(rows), 'sample:', json.dumps(rows[0], ensure_ascii=False)[:400])
        elif isinstance(d, list):
            print('  list n=', len(d), 'sample:', json.dumps(d[0], ensure_ascii=False)[:400] if d else '[]')
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read().decode('utf-8',errors='replace')[:150])
    except Exception as e:
        print(p, 'ERR', str(e)[:80])