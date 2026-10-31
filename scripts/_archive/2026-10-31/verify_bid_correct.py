import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120 Macintosh","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}

hits = {"adv1":0, "adv2":0, "e2e":0, "none":0, "other":0}
for i in range(6):
    body = {
        "id": "demo_interstitial_"+str(i)+"_"+str(int(time.time()*1000)),
        "site": {"domain": "demo.dellai.xyz", "keywords": "休闲游戏,激励视频,interstitial,game"},
        "imp": [{"id": "demo_interstitial_"+str(i), "bidfloor": 2.0, "ext": {"cat":"game", "ad_type":"interstitial", "device_fp":"demo_fp_"+str(i), "ad_unit_id":"au_muuulomkpbqkfd"}}],
        "device": {"ua": "Mozilla/5.0 Chrome 120 Macintosh", "os": "Macintosh", "w": 1920, "h": 1080, "geo": {"country":"CN"}}
    }
    try:
        r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/ssp/bid", headers=H, data=json.dumps(body).encode(), method="POST"), timeout=8)
        d = json.loads(r.read().decode("utf-8", errors="replace"))
        nbr = d.get("nbr")
        ext_n = d.get("ext",{})
        seat = (d.get("seatbid") or [None])[0]
        bid = (seat.get("bid") or [None])[0] if seat else None
        seat_name = seat.get("seat") if seat else None
        adv = (bid.get("ext",{}) or {}).get("advertiser") if bid else None
        cid = bid.get("cid") if bid else None
        crid = bid.get("crid") if bid else None
        if adv == "demo_advertiser_01": hits["adv1"] += 1
        elif adv == "demo_advertiser_02": hits["adv2"] += 1
        elif adv == "E2EBrand": hits["e2e"] += 1
        elif adv is None or adv == "": hits["none"] += 1
        else: hits["other"] += 1
        print(f"[{i}] nbr={nbr} seat={seat_name} adv={adv} cid={cid} crid={crid}")
    except Exception as e:
        print(f"[{i}] err={e}")
    time.sleep(0.5)

print()
print(f"adv1={hits['adv1']}, adv2={hits['adv2']}, e2e={hits['e2e']}, none={hits['none']}, other={hits['other']}")