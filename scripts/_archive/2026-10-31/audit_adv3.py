import json, urllib.request, urllib.error
H0 = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/adv-media.html"}
# 拿 advertiser token
r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/account/login', data=json.dumps({"username":"demo_advertiser_01","password":"Brand12345"}).encode(), headers=H0), timeout=8)
tok = json.loads(r.read())['token']
H = {**H0, "Authorization":"Bearer "+tok}
open('d:/训练数据/adv_tok.txt','w').write(tok)

print('=== GET /api/advertiser/me ===')
try:
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/advertiser/me', headers=H), timeout=6)
    print(r.read()[:400])
except urllib.error.HTTPError as e:
    print('HTTP', e.code, e.read()[:200])

print()
print('=== GET /api/campaigns ===')
try:
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/campaigns', headers=H), timeout=6)
    print(r.read()[:400])
except urllib.error.HTTPError as e:
    print('HTTP', e.code, e.read()[:200])

print()
print('=== GET /api/creatives ===')
try:
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/creatives', headers=H), timeout=6)
    print(r.read()[:400])
except urllib.error.HTTPError as e:
    print('HTTP', e.code, e.read()[:200])