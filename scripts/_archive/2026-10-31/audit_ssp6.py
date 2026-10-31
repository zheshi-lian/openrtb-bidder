import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}
H1 = {**H, "Authorization": "Bearer " + open('d:/训练数据/admin_tok.txt').read().strip()}

# 1. /ssp/imp 是 GET (Image src)
for p in ['/ssp/imp?pub=zheshi-lian.github.io&imp=test','/vast/omid']:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, headers=H), timeout=6)
        print(p, '->', r.status, r.read()[:150])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read()[:100])
    except Exception as e:
        print(p, 'ERR', str(e)[:80])

print()
# 2. admin token 下看现有 creatives
targets = ['/api/admin/creatives?limit=50','/api/admin/campaigns?limit=50','/api/admin/accounts?limit=20','/api/admin/publishers?limit=50']
for p in targets:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, headers=H1), timeout=10)
        body = r.read().decode('utf-8', errors='replace')
        d = json.loads(body)
        print(p)
        if isinstance(d, dict):
            print('  keys:', list(d.keys()))
            if 'items' in d and isinstance(d['items'], list):
                print('  n_items:', len(d['items']))
                if d['items']:
                    print('  sample keys:', list(d['items'][0].keys()))
                    print('  sample[0]:', json.dumps(d['items'][0], ensure_ascii=False)[:250])
        elif isinstance(d, list):
            print('  list len:', len(d))
            if d:
                print('  sample[0]:', json.dumps(d[0], ensure_ascii=False)[:250])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read().decode('utf-8',errors='replace')[:200])
    except Exception as e:
        print(p, 'ERR', str(e)[:80])