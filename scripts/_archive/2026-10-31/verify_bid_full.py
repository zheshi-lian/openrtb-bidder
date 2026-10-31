import json, urllib.request
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120 Macintosh","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}
body = {
    "id": "demo_interstitial_99",
    "site": {"domain": "demo.dellai.xyz", "keywords": "休闲游戏,激励视频,interstitial"},
    "imp": [{"id": "demo_interstitial_99", "bidfloor": 2.0, "ext": {"cat":"game", "ad_type":"interstitial", "device_fp":"demo_fp_99"}}],
    "device": {"ua": "Mozilla/5.0 Chrome 120", "os": "Macintosh", "w": 1920, "h": 1080, "geo": {"country":"CN"}}
}
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/ssp/bid", headers=H, data=json.dumps(body).encode(), method="POST"), timeout=8)
print(r.read().decode("utf-8", errors="replace")[:2500])