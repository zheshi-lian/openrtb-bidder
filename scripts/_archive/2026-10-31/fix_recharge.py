import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 给 demo_advertiser_01 和 02 各充值 500 元
for adv in ['demo_advertiser_01', 'demo_advertiser_02']:
    body = json.dumps({"advertiser": adv, "amount_cny": 500, "note": "Demo demo_advertiser 上线充值 (P0 patch)"}).encode()
    r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/advertiser/recharge", headers=H, data=body, method="POST"), timeout=8)
    print(f"{adv}: {r.status} {r.read().decode()[:200]}")

print()
print("等待 campaignStore 刷新...")
time.sleep(4)

# 复查余额
for adv in ['demo_advertiser_01', 'demo_advertiser_02']:
    r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/advertiser/balance?advertiser={adv}", headers=H), timeout=6)
    print(f"{adv} balance: {r.read().decode()[:150]}")