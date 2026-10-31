import json, urllib.request
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}
for adv in ['demo_advertiser_01','demo_advertiser_02','E2EBrand','DemoBrand']:
    try:
        r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/advertiser/balance?advertiser={adv}", headers=H), timeout=6)
        print(f"{adv}: {r.status} {r.read().decode()[:250]}")
    except Exception as e:
        print(f"{adv}: {e}")