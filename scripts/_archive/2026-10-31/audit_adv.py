import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}

# 1. 广告主注册
print('--- advertiser signup ---')
for p in ['/api/signup/advertiser','/api/advertiser/signup']:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=json.dumps({"email":"demo_adv_@test.com","password":"Pass12345","company":"DemoBrand","name":"Demo"}).encode(), headers=H), timeout=6)
        print(p, 'OK', r.status, r.read()[:300])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read().decode('utf-8',errors='replace')[:300])

print()
print('--- creative & campaign ---')
# 2. 广告主相关
for p, m in [('/api/advertiser/me','GET'),('/api/campaigns','POST'),('/api/creatives','POST')]:
    try:
        if m == 'GET':
            r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, headers=H), timeout=6)
            print(p, 'OK', r.status, r.read()[:200])
        else:
            r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=b'{}', headers=H), timeout=6)
            print(p, 'OK', r.status, r.read()[:200])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read().decode('utf-8',errors='replace')[:200])

print()
# 3. /api/reward  是激励视频结算
for p in ['/api/reward','/api/reward/verify']:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=b'{}', headers=H), timeout=6)
        print(p, 'OK', r.status, r.read()[:200])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read().decode('utf-8',errors='replace')[:200])