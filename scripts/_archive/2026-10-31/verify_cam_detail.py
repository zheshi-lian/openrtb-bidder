import json, urllib.request
HA = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/campaigns", headers=HA), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
for c in d:
    if c.get("id") in (99025, 99026):
        print(json.dumps(c, ensure_ascii=False, indent=2)[:800])
        print("---")