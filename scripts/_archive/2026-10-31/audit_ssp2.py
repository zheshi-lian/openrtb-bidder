import json, urllib.request, urllib.error
HEADERS = {
  "Content-Type":"application/json",
  "User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
  "Origin":"https://dellai.xyz",
  "Referer":"https://dellai.xyz/media-demo.html",
}
URL='https://dellai.xyz/ssp/bid'
bodies = [
  # rewarded
  ("rewarded","game","zheshi-lian.github.io"),
  ("interstitial","game","zheshi-lian.github.io"),
  ("splash","game","zheshi-lian.github.io"),
  ("native","game","zheshi-lian.github.io"),
  ("icon","game","zheshi-lian.github.io"),
  ("push","game","zheshi-lian.github.io"),
  # 试其他 publisher domain
  ("rewarded","game","demo.example.com"),
  ("rewarded","game","example.com"),
  # 试其他 cat
  ("rewarded","finance","zheshi-lian.github.io"),
  ("rewarded","ecommerce","zheshi-lian.github.io"),
]
for fmt, cat, pub in bodies:
  b = {"id":"d_"+fmt,"site":{"domain":pub,"keywords":fmt},
       "imp":[{"id":"i","bidfloor":1.0,"ext":{"cat":cat,"ad_type":fmt,"device_fp":"aaaaaaaaaaaaaaaa"}}],
       "device":{"ua":"Mozilla/5.0 Chrome 120","os":"Windows","w":1920,"h":1080,"geo":{"country":"CN"}}}
  req = urllib.request.Request(URL, data=json.dumps(b).encode(), headers=HEADERS)
  try:
    with urllib.request.urlopen(req, timeout=12) as r:
      d = json.loads(r.read().decode('utf-8', errors='replace'))
      seatbid = d.get('seatbid') or []
      if not seatbid:
        ext = d.get('ext') or {}
        print(fmt.zfill(2)+'  '+cat[:12].ljust(12)+'  '+pub[:20].ljust(20)+'  NO_FILL  reason='+str(ext)[:80])
      else:
        for s in seatbid:
          for bid in (s.get('bid') or []):
            ex = bid.get('ext') or {}
            print(fmt.zfill(2)+'  '+cat[:12].ljust(12)+'  '+pub[:20].ljust(20)+'  OK adv='+str(ex.get('advertiser'))+' cid='+str(ex.get('cid'))+' adm_type='+str(ex.get('adm_type'))+' adm_len='+str(len(bid.get('adm') or '')))
  except urllib.error.HTTPError as e:
    print(fmt.zfill(2)+'  HTTP '+str(e.code))
  except Exception as e:
    print(fmt.zfill(2)+'  ERR', str(e)[:80])