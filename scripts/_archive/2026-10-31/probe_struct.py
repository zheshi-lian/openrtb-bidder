import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 抓 campaigns 完整数据
r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/campaigns', headers=H), timeout=8)
d = json.loads(r.read().decode('utf-8', errors='replace'))
print('=== CAMPAIGNS n=', len(d), '===')
if d:
    print('all keys:', sorted(d[0].keys()))
    print('sample[0]:')
    print(json.dumps(d[0], ensure_ascii=False, indent=2)[:1500])
    # 统计 review_status
    from collections import Counter
    rc = Counter(c.get('review_status','?') for c in d)
    print('review_status counts:', dict(rc))
    # pending 的
    pending = [c for c in d if c.get('review_status')=='pending']
    print('pending n=', len(pending))
    for c in pending[:5]:
        print('  pending:', c.get('id'), c.get('advertiser'), c.get('name'))

print()

# 抓 creatives 完整数据
r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/creatives', headers=H), timeout=8)
d = json.loads(r.read().decode('utf-8', errors='replace'))
print('=== CREATIVES n=', len(d), '===')
if d:
    print('all keys:', sorted(d[0].keys()))
    print('sample[0]:')
    print(json.dumps(d[0], ensure_ascii=False, indent=2)[:800])
    rc = Counter(c.get('review_status','?') for c in d)
    print('review_status counts:', dict(rc))