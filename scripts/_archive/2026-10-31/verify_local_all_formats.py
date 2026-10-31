import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120 Macintosh","Origin":"http://127.0.0.1:8099","Referer":"http://127.0.0.1:8099/media-demo.html"}

formats = ["native", "banner", "rewarded", "interstitial"]
for fmt in formats:
    body = {
        "id": "demo_"+fmt+"_"+str(int(time.time()*1000)),
        "site": {"domain": "demo.dellai.xyz", "keywords": "休闲游戏,game,"+fmt},
        "imp": [{"id": "demo_"+fmt, "bidfloor": 2.0, "ext": {"cat":"game", "ad_type":fmt, "device_fp":"fp_"+fmt, "ad_unit_id":"au_test"}}],
        "device": {"ua":"Mozilla/5.0 Chrome 120 Macintosh", "os":"Macintosh", "w":1920, "h":1080, "geo":{"country":"CN"}}
    }
    try:
        r = urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8099/openrtb2/bid", headers=H, data=json.dumps(body).encode(), method="POST"), timeout=8)
        d = json.loads(r.read().decode("utf-8", errors="replace"))
        seat = (d.get("seatbid") or [None])[0]
        bid = (seat.get("bid") or [None])[0] if seat else None
        if not bid:
            print(f"[{fmt:12}] NO BID")
            continue
        ext = bid.get("ext",{})
        adv = ext.get("advertiser") or bid.get("advertiser")
        cid = bid.get("cid") or ext.get("cid")
        crid = bid.get("crid")
        adm_type = ext.get("adm_type")
        adm_len = len(bid.get("adm") or "")
        print(f"[{fmt:12}] seat={seat.get('seat')} adv={adv} cid={cid} crid={crid} adm_type={adm_type} adm_len={adm_len}")
    except Exception as e:
        print(f"[{fmt:12}] err={e}")