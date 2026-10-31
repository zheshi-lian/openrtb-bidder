import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 1. 拉所有 pending campaigns
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/campaigns", headers=H), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
pending = [c for c in d if c.get('review_status') == 'pending']
print(f"pending campaigns: {len(pending)}")
for c in pending: print(f"  #{c['id']} {c.get('advertiser','?')[:25]:25} {c.get('name','')[:30]}")

# 2. 批量审核
ok, fail = 0, 0
for c in pending:
    try:
        r2 = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/campaign/{c['id']}/approve", headers=H, method="PUT"), timeout=6)
        if r2.status == 200: ok += 1
        else: fail += 1
    except Exception as e: fail += 1
print(f"\n审核完成: ok={ok}, fail={fail}")

# 3. 复查
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/campaigns", headers=H), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
from collections import Counter
rc = Counter(c.get('review_status') for c in d)
print(f"review_status: {dict(rc)}")