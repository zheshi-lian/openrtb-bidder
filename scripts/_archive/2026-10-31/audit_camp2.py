import json, urllib.request, urllib.error
H0 = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/adv-media.html"}

def login(u):
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/account/login', data=json.dumps({"username":u,"password":"Brand12345"}).encode(), headers=H0), timeout=8)
    return json.loads(r.read())['token']

H1 = {**H0, "Authorization":"Bearer "+login('demo_advertiser_01')}
H2 = {**H0, "Authorization":"Bearer "+login('demo_advertiser_02')}

def post(tok, path, body):
    try:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz'+path, data=json.dumps(body).encode(), headers=H0|{"Authorization":"Bearer "+tok}), timeout=10)
        return r.status, json.loads(r.read().decode('utf-8', errors='replace'))
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', errors='replace')

tok1 = login('demo_advertiser_01'); tok2 = login('demo_advertiser_02')

# 1. 看 advertiser 2 下的 campaign 2
s, d = post(tok2, '/api/campaigns', {})
print('[campaigns adv2]', s, str(d)[:300])

# 2. 看 advertiser 1 下的 creatives
s, d = post(tok1, '/api/creatives', {})
print('[creatives adv1]', s, 'n='+str(len(d)) if isinstance(d, list) else str(d)[:300])

# 3. advertiser 1 建 campaign
s, d = post(tok1, '/api/campaign', {
  "name":"DemoBrand1 · 休闲游戏买量",
  "advertiser":"demo_advertiser_01",
  "budget_cny":8000, "country":"CN", "app_category":"game",
  "creative_html":"", "landing_url":"https://example.com/?src=demobrand1",
  "target_cpm_cny":6.5, "intent_tags":"game,rewarded,interstitial",
  "goal_type":"cpc", "target_cpa_cny":2.0, "target_roas":3.0,
  "publisher_whitelist":["zheshi-lian.github.io"],
  "publisher_domain":"zheshi-lian.github.io",
})
print('[campaign adv1]', s, d)