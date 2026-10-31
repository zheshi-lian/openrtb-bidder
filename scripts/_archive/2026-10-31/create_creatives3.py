import json, urllib.request, urllib.error
H = json.loads(open('d:/训练数据/AI广告/openrtb-bidder/.rtb_secret').read())
AUTH = {
    "Content-Type":"application/json",
    "Authorization":"Bearer "+H["ADMIN_TOKEN"],
    "User-Agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    "Origin":"https://dellai.xyz",
    "Referer":"https://dellai.xyz/admin.html",
    "Accept":"application/json"
}

CREATIVES = [
  {"advertiser":"demo_advertiser_01","campaign_id":99026,"format":"native","type":"html","title":"软考高项 · 2026 教材上新","content":"示例原生创意 · 自然融入内容","media_url":"https://picsum.photos/seed/p1/100/100","landing_url":"https://dellai.xyz/landing/ruankao"},
  {"advertiser":"demo_advertiser_01","campaign_id":99026,"format":"banner","type":"html","title":"软考高项 · 限时 5 折","content":"<div class=\"banner\">软考高项教材 · 限时 5 折</div>","media_url":"https://picsum.photos/seed/p2/600/250","landing_url":"https://dellai.xyz/landing/ruankao"},
  {"advertiser":"demo_advertiser_01","campaign_id":99026,"format":"interstitial","type":"html","title":"软考高项 · 开屏","content":"<div style=\"width:100%;height:100vh;background:#0ea5e9;color:#fff;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:16px\">软考高项 · 限时 5 折<span style=\"background:#fff;color:#0ea5e9;padding:8px 24px;border-radius:24px;font-weight:700\">立即查看</span></div>","media_url":"","landing_url":"https://dellai.xyz/landing/ruankao"},
  {"advertiser":"demo_advertiser_01","campaign_id":99026,"format":"float","type":"html","title":"软考高项 · 悬浮 CTA","content":"float","media_url":"https://picsum.photos/seed/p3/80/80","landing_url":"https://dellai.xyz/landing/ruankao"},
  {"advertiser":"demo_advertiser_01","campaign_id":99026,"format":"interactive","type":"html","title":"软考高项 · 互动抽奖","content":"interactive","media_url":"","landing_url":"https://dellai.xyz/landing/ruankao"},
  {"advertiser":"demo_advertiser_02","campaign_id":99025,"format":"native","type":"html","title":"AppLink · 游戏广告 A","content":"AppLink 原生创意 · 自然融入","media_url":"https://picsum.photos/seed/p4/100/100","landing_url":"https://dellai.xyz/landing/applink"},
  {"advertiser":"demo_advertiser_02","campaign_id":99025,"format":"banner","type":"html","title":"AppLink · 游戏广告 B","content":"<div class=\"banner\">AppLink · 游戏广告</div>","media_url":"https://picsum.photos/seed/p5/600/250","landing_url":"https://dellai.xyz/landing/applink"},
  {"advertiser":"demo_advertiser_02","campaign_id":99025,"format":"interstitial","type":"html","title":"AppLink · 开屏 C","content":"<div style=\"width:100%;height:100vh;background:#7c3aed;color:#fff;display:flex;align-items:center;justify-content:center\">AppLink · 开屏 C</div>","media_url":"","landing_url":"https://dellai.xyz/landing/applink"},
  {"advertiser":"demo_advertiser_02","campaign_id":99025,"format":"float","type":"html","title":"AppLink · 浮标 D","content":"float","media_url":"https://picsum.photos/seed/p6/80/80","landing_url":"https://dellai.xyz/landing/applink"},
  {"advertiser":"demo_advertiser_02","campaign_id":99025,"format":"interactive","type":"html","title":"AppLink · 互动 E","content":"interactive","media_url":"","landing_url":"https://dellai.xyz/landing/applink"},
]

print("=== 创建 10 条素材 (via 127.0.0.1:8080 直连，绕 Cloudflare) ===")
new_ids = []
for c in CREATIVES:
    try:
        r = urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8080/api/creative", headers=AUTH, data=json.dumps(c).encode(), method="POST"), timeout=10)
        d = json.loads(r.read().decode())
        new_ids.append(d.get('id'))
        print(f"  adv={c['advertiser'][:20]:20} fmt={c['format']:12} id={d.get('id')} status={d.get('creative_status')}")
    except urllib.error.HTTPError as e:
        print(f"  ERR adv={c['advertiser']} fmt={c['format']}: {e.code} {e.read().decode()[:200]}")

print(f"\n=== 用新加端点批量审核通过 ({len(new_ids)} 条) ===")
try:
    r = urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8080/api/admin/review/batch", headers=AUTH, data=json.dumps({"kind":"creative","action":"approve","ids":new_ids,"note":"media-demo deploy verify"}).encode(), method="POST"), timeout=10)
    d = json.loads(r.read().decode())
    print(f"  {d}")
except urllib.error.HTTPError as e:
    print(f"  batch err: {e.code} {e.read().decode()[:200]}")