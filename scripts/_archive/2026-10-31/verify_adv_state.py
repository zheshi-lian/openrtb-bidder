import json, urllib.request, time
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 查 accounts
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/accounts", headers=H), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
for a in d:
    if a.get('type') == 'advertiser' or 'demo' in str(a.get('username','')).lower():
        print(f"acct #{a.get('id')} type={a.get('type')} user={a.get('username')} scope={a.get('scope')} status={a.get('status')}")

print()
print("--- 等 4 秒让 campaignStore 内存快照刷新 ---")
time.sleep(4)

# 查 campaigns 里 99025/99026 状态
r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz/api/campaigns", headers=H), timeout=8)
d = json.loads(r.read().decode("utf-8", errors="replace"))
for c in d:
    if c.get('id') in (99025, 99026):
        print(f"camp #{c['id']} adv={c['advertiser']} review={c.get('review_status')} status={c.get('status')} budget={c.get('budget_micros')}")