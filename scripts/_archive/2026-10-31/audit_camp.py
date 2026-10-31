import json, urllib.request, urllib.error, sys
H0 = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/adv-media.html"}
# 登录拿 advertiser token 2
r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/account/login', data=json.dumps({"username":"demo_advertiser_02","password":"Brand12345"}).encode(), headers=H0), timeout=8)
tok = json.loads(r.read())['token']
open('d:/训练数据/adv2_tok.txt','w').write(tok)
H = {**H0, "Authorization":"Bearer "+tok}

# 建 campaign
body = {
  "name":"DemoBrand2 · 激励视频全链路演示",
  "advertiser":"demo_advertiser_02",
  "budget_cny":5000, "country":"CN", "app_category":"game",
  "creative_html":"", "landing_url":"https://example.com/?src=demobrand",
  "target_cpm_cny":5.0, "intent_tags":"game,rewarded",
  "goal_type":"roas", "target_cpa_cny":1.5, "target_roas":3.0,
  "daily_cap_cny":0, "geo_country":"CN", "schedule":"always",
  "device_type":"android,ios", "os":"android,ios",
  "bid_floor_cny":1.0, "retarget":0, "retarget_window_days":7,
  "freq_cap":10, "interest_target":"休闲游戏", "lookalike":0,
  "app_id":"com.demo.2", "start_date":"", "end_date":"",
  "publisher_whitelist":["zheshi-lian.github.io"],
  "publisher_domain":"zheshi-lian.github.io",
}
try:
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/campaign', data=json.dumps(body).encode(), headers=H), timeout=10)
    d = json.loads(r.read().decode('utf-8', errors='replace'))
    print('CAMPAIGN_OK')
    print(json.dumps(d, ensure_ascii=False, indent=2)[:800])
    open('d:/训练数据/campaign_body.json','w').write(json.dumps(d, ensure_ascii=False))
except urllib.error.HTTPError as e:
    print('CAMPAIGN_HTTP', e.code)
    print(e.read().decode('utf-8',errors='replace')[:600])