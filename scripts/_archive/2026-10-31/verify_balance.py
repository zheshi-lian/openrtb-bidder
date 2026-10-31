import json, urllib.request
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 查余额
targets = ['demo_advertiser_01', 'demo_advertiser_02', 'DemoBrand', 'E2EBrand']
for adv in targets:
    try:
        r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/adv/balance?advertiser={adv}", headers=H), timeout=6)
        print(f"{adv}: {r.status} {r.read().decode()[:200]}")
    except Exception as e:
        print(f"{adv}: err={e}")

print()
# 试 /api/admin/balance 或 /api/adv/balance
for path in ['/api/adv/balance', '/api/admin/balance', '/api/balance', '/api/adv/balance/demo_advertiser_01']:
    try:
        r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz{path}", headers=H), timeout=6)
        print(f"{path}: {r.status} {r.read().decode()[:300]}")
    except Exception as e:
        print(f"{path}: {e}")