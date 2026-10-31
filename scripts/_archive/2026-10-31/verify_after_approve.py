import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/"}

# 之前成功过的 body 长这样（参考）
# {"ad_unit":"au_muuulomkpbqkfd","app":"demo.dellai.xyz","format":"interstitial","device":"mobile","user_id":"va"+i,"id":"bid_"+i}
hits = {"adv1":0, "adv2":0, "none":0, "e2e":0, "other":0}
for i in range(5):
    body = json.dumps({"ad_unit":"au_muuulomkpbqkfd","app":"demo.dellai.xyz","format":"interstitial","device":"mobile","user_id":"va"+str(i),"id":"bid_"+str(i)}).encode()
    try:
        r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/ssp/bid", headers=H, data=body, method="POST"), timeout=8)
        d = json.loads(r.read().decode("utf-8", errors="replace"))
        adv = d.get("bid",{}).get("advertiser") if d.get("bid") else None
        cid = d.get("bid",{}).get("campaign_id") if d.get("bid") else None
        if adv == "demo_advertiser_01": hits["adv1"] += 1
        elif adv == "demo_advertiser_02": hits["adv2"] += 1
        elif adv == "E2EBrand": hits["e2e"] += 1
        elif adv is None or adv == "": hits["none"] += 1
        else: hits["other"] += 1
        print(f"[{i}] status={r.status} adv={adv} cid={cid}")
    except urllib.error.HTTPError as e:
        print(f"[{i}] status={e.code} body={e.read().decode('utf-8','replace')[:200]}")

print()
print(f"adv1={hits['adv1']}, adv2={hits['adv2']}, e2e={hits['e2e']}, none={hits['none']}, other={hits['other']}")