import json, urllib.request
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}
for path in ['/api/admin/adv/demo_advertiser_01/balance', '/api/admin/adv/demo_advertiser_01', '/api/admin/balances', '/api/admin/adv-balance', '/api/admin/accounts', '/api/accounts']:
    try:
        r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz{path}", headers=H), timeout=6)
        d = r.read().decode('utf-8', errors='replace')[:400]
        print(f"{path}: {r.status} {d}")
    except Exception as e:
        print(f"{path}: {e}")