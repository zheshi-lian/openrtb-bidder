import json, urllib.request
# 用广告主 token 查自己余额
for tok, adv in [('tok_adv1','demo_advertiser_01'), ('tok_adv2','demo_advertiser_02')]:
    try:
        with open(f'd:/训练数据/{tok}.txt') as f: token = f.read().strip()
        H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/advertiser.html","Authorization":"Bearer "+token}
        # 尝试多个端点
        for path in ['/api/adv/balance', f'/api/adv/balance?adv={adv}', '/api/adv/me']:
            try:
                r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz{path}", headers=H), timeout=6)
                print(f"{tok} {path}: {r.status} {r.read().decode()[:200]}")
                break
            except Exception as e:
                pass
    except Exception as e:
        print(f"{tok}: err={e}")

print()
# 管理员视角看广告主余额（server.js 3728 附近）
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}
# server.js:3728 是 /api/adv/:scope/balance?
for path in ['/api/adv/demo_advertiser_01/balance', '/api/adv/demo_advertiser_01/summary', '/api/adv/demo_advertiser_02/balance']:
    try:
        r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz{path}", headers=H), timeout=6)
        print(f"{path}: {r.status} {r.read().decode()[:300]}")
    except Exception as e:
        print(f"{path}: {e}")