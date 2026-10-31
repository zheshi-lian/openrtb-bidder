import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/"}

# 完整模拟 media-demo.html 里的真实 body
for i in range(5):
    body = {"ad_unit":"au_muuulomkpbqkfd","app":"demo.dellai.xyz","format":"interstitial","device":"mobile","user_id":"full"+str(i),"id":"bid_"+str(i),"ip":"10.0.0."+str(i),"ua":"Mozilla/5.0","v":1}
    r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/ssp/bid", headers=H, data=json.dumps(body).encode(), method="POST"), timeout=8)
    d = json.loads(r.read().decode("utf-8", errors="replace"))
    nbr = d.get("nbr")
    ext = d.get("ext",{})
    bid = (d.get("seatbid") or [{}])[0]
    adv = bid.get("advertiser") if bid.get("imp") else None
    cid = bid.get("campaign_id") if bid.get("imp") else None
    print(f"[{i}] nbr={nbr} anticheat={ext.get('anticheat','-')} adv={adv} cid={cid}")
    time.sleep(0.5)