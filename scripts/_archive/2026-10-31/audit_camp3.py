import json, urllib.request, urllib.error
H0 = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/adv-media.html"}
def login(u):
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/account/login', data=json.dumps({"username":u,"password":"Brand12345"}).encode(), headers=H0), timeout=8)
    return json.loads(r.read())['token']
tok1 = login('demo_advertiser_01'); tok2 = login('demo_advertiser_02')

for name, tok in [('adv1', tok1), ('adv2', tok2)]:
    r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/campaigns', headers={**H0,"Authorization":"Bearer "+tok}), timeout=6)
    d = json.loads(r.read().decode('utf-8', errors='replace'))
    print(name, 'n=', len(d))
    for c in d:
        print('  id=', c.get('id'), 'name=', c.get('name'), 'budget=', c.get('budget_cny'), 'cat=', c.get('app_category'), 'review=', c.get('review_status'), 'status=', c.get('status'), 'dom=', c.get('publisher_domain'))

# 看 creatives 端点是否 GET 需要 campaign_id
for pid in [99025, 99026]:
    for name, tok in [('adv1', tok1), ('adv2', tok2)]:
        r = urllib.request.urlopen(urllib.request.Request('https://dellai.xyz/api/creatives?campaign_id='+str(pid), headers={**H0,"Authorization":"Bearer "+tok}), timeout=6)
        d = json.loads(r.read().decode('utf-8', errors='replace'))
        print(name, 'campaign', pid, 'creatives n=', len(d) if isinstance(d, list) else '?')
        for c in (d if isinstance(d, list) else []):
            print('   id=', c.get('id'), 'format=', c.get('format'), 'title=', c.get('title'), 'review=', c.get('review_status'))