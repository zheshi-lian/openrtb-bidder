import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/register.html"}

# 1. 广告主注册
for body in [
    {"username":"demo_advertiser_01","password":"Brand12345","company":"DemoBrand Co","name":"Demo Admin"},
    {"username":"demo_advertiser_02","password":"Brand12345","company":"DemoBrand2"},
]:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/signup/advertiser', data=json.dumps(body).encode(), headers=H), timeout=8)
        print('SIGNUP', r.status, r.read()[:400])
    except urllib.error.HTTPError as e:
        print('SIGNUP HTTP', e.code, e.read().decode('utf-8',errors='replace')[:400])
    print()

# 2. 登录拿到广告主 token
print('--- login ---')
for u in ['demo_advertiser_01','demo_advertiser_02','demobbrand']:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/account/login', data=json.dumps({"username":u,"password":"Brand12345"}).encode(), headers=H), timeout=6)
        d = json.loads(r.read().decode('utf-8', errors='replace'))
        print(u, '->', 'OK type='+str(d.get('type'))+' tok='+str(bool(d.get('token'))))
        if d.get('token'): print('  token:', d['token'][:60])
    except urllib.error.HTTPError as e:
        print(u, 'HTTP', e.code, e.read().decode('utf-8',errors='replace')[:200])