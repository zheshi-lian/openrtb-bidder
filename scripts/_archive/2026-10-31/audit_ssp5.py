import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}

# 1. 看 media-demo.html 用到的端点
for path in ['/ssp/bid','/ssp/imp','/api/demo/win','/api/demo/report','/api/demand/status','/api/creative/']:
    url = 'https://dellai.xyz'+path
    if path in ('/api/demo/win','/api/demo/report','/api/demand/status','/api/creative/'): continue  # 已抓过
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, data=b'{}', headers=H), timeout=8)
        print(path, '->', r.status, r.read()[:150])
    except urllib.error.HTTPError as e:
        print(path, 'HTTP', e.code, e.read()[:150])
    except Exception as e:
        print(path, 'ERR', str(e)[:80])

print()
# 2. 看广告主素材端点是否开放
for p in ['/api/creative/list','/api/advertiser/creatives','/api/campaign/list','/api/creative/bulk']:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=b'{}', headers=H), timeout=6)
        print(p, '->', r.status, r.read()[:200])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read()[:150])
    except Exception as e:
        print(p, 'ERR', str(e)[:60])

print()
# 3. 看 publisher 端 是否已有 zheshi-lian.github.io 这个域
for p in ['/api/admin/publishers','/api/publishers','/api/admin/publisher']:
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+p, data=b'{}', headers=H), timeout=6)
        print(p, '->', r.status, r.read()[:200])
    except urllib.error.HTTPError as e:
        print(p, 'HTTP', e.code, e.read()[:150])
    except Exception as e:
        print(p, 'ERR', str(e)[:60])