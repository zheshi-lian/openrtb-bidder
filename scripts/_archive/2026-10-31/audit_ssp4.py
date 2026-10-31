import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}
URL='https://dellai.xyz/ssp/bid'
for fmt in ["native","icon","push"]:
  b = {"id":"d_"+fmt,"site":{"domain":"zheshi-lian.github.io","keywords":fmt},
       "imp":[{"id":"i","bidfloor":1.0,"ext":{"cat":"game","ad_type":fmt,"device_fp":"aaaaaaaaaaaaaaaa"}}],
       "device":{"ua":"Mozilla/5.0 Chrome 120","os":"Windows","w":1920,"h":1080,"geo":{"country":"CN"}}}
  try:
    r = urllib.request.urlopen(urllib.request.Request(URL, data=json.dumps(b).encode(), headers=H), timeout=6)
    d = json.loads(r.read().decode('utf-8', errors='replace'))
    sb = d.get('seatbid') or []
    if not sb:
      print(fmt+'  NO_FILL  ext='+str(d.get('ext'))[:100])
    else:
      for s in sb:
        for bid in (s.get('bid') or []):
          ex=bid.get('ext') or {}
          adm=bid.get('adm') or ''
          print(fmt+'  OK adv='+str(ex.get('advertiser'))+' cid='+str(ex.get('cid'))+' adm_type='+str(ex.get('adm_type'))+' adm_len='+str(len(adm)))
          print('  adm head 200: '+adm[:200].replace(chr(10),' '))
  except urllib.error.HTTPError as e:
    print(fmt+'  HTTP '+str(e.code))
  except Exception as e:
    print(fmt+'  ERR '+str(e)[:100])