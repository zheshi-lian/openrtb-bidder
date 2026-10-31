import json, urllib.request, urllib.error
URL='https://dellai.xyz/ssp/bid'
bodies = [
  # media-demo.html 的原始 body
  {"id":"demo_rewarded_test","site":{"domain":"zheshi-lian.github.io","keywords":"休闲游戏,激励视频,rewarded"},
   "imp":[{"id":"demo_rewarded_test","bidfloor":2.0,"ext":{"cat":"game","ad_type":"rewarded","device_fp":"aaaaaaaaaaaaaaaa"}}],
   "device":{"ua":"Mozilla/5.0 Chrome 120","os":"Windows","w":1920,"h":1080,"geo":{"country":"CN"}}},
]
for b in bodies:
    req = urllib.request.Request(URL, data=json.dumps(b).encode(), headers={"Content-Type":"application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            body = r.read().decode('utf-8', errors='replace')
            print('OK  len='+str(len(body)))
            d = json.loads(body)
            seatbid = d.get('seatbid') or []
            print('  n_seats=', len(seatbid))
            for s in seatbid:
                for bid in (s.get('bid') or []):
                    ext = bid.get('ext') or {}
                    print('  advertiser='+str(ext.get('advertiser'))+' cid='+str(ext.get('cid'))+' ad_type='+str(ext.get('ad_type'))+' adm_type='+str(ext.get('adm_type'))+' crid='+str(bid.get('crid'))+' price='+str(bid.get('price'))+' adm_len='+str(len(bid.get('adm') or '')))
                    adm = bid.get('adm') or ''
                    print('  adm head 80:', adm[:80].replace(chr(10),' '))
    except urllib.error.HTTPError as e:
        print('HTTP '+str(e.code)+'  '+e.read().decode('utf-8', errors='replace')[:300])
    except Exception as e:
        print('ERR', type(e).__name__, str(e)[:200])