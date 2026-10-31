import json, urllib.request
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/"}
body = json.dumps({"ad_unit":"au_muuulomkpbqkfd","app":"demo.dellai.xyz","format":"interstitial","device":"mobile","user_id":"full","id":"bid_f1"}).encode()
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/ssp/bid", headers=H, data=body, method="POST"), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
print(json.dumps(d, ensure_ascii=False, indent=2)[:3000])