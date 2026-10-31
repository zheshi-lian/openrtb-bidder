import json, urllib.request
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 查 99026 和 99025 关联的 creative
for cid, creid in [(99026, 274), (99025, 277)]:
    r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz/api/creatives", headers=H), timeout=8)
    d = json.loads(r.read().decode("utf-8", errors="replace"))
    for c in d:
        if c.get("id") == creid:
            print(f"Campaign {cid} -> Creative {creid}:")
            print(f"  advertiser={c.get('advertiser')}")
            print(f"  campaign_id={c.get('campaign_id')}")
            print(f"  creative_status={c.get('creative_status')}")
            print(f"  review_status={c.get('review_status')}")
            print(f"  format={c.get('format')}, type={c.get('type')}")
            print(f"  title={c.get('title','')[:40]}")
            print()