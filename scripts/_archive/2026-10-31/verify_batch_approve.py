import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120 Macintosh","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}

# 拉全部 pending campaigns（用 admin token）
HA = dict(H); HA["Authorization"] = "Bearer "+open('d:/训练数据/admin_tok.txt').read().strip(); HA["Referer"] = "https://dellai.xyz/admin.html"
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/campaigns", headers=HA), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
print(f"campaigns n={len(d)}")
from collections import Counter
rc = Counter(c.get('review_status') for c in d)
print("review_status:", dict(rc))

# 批量审核 99025 和 99026
for cid in [99025, 99026]:
    try:
        r2 = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/campaign/{cid}/approve", headers=HA, method="PUT"), timeout=8)
        print(f"approve {cid}:", r2.status, r2.read().decode()[:100])
    except Exception as e:
        print(f"approve {cid}: err={e}")

# 重新拉一次 99026 状态
for cid in [99025, 99026]:
    r3 = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/campaigns", headers=HA), timeout=8)
    d3 = json.loads(r3.read().decode("utf-8", errors="replace"))
    for c in d3:
        if c.get("id") in (99025, 99026):
            print(f"campaign {cid} now: review_status={c.get('review_status')}, status={c.get('status')}, advertiser={c.get('advertiser')}")