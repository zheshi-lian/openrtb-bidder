import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/media-demo.html"}
URL = 'https://dellai.xyz/ssp/bid'
cats = ['game','finance','ecommerce','social','tools','education']
for cat in cats:
    imp_ext = {'cat': cat, 'ad_type':'rewarded', 'device_fp':'aaaaaaaaaaaaaaaa'}
    b = {'id':'d_probe_'+cat,'site':{'domain':'zheshi-lian.github.io','keywords':cat},
         'imp':[{'id':'i','bidfloor':1.0,'ext':imp_ext}],
         'device':{'ua':'Mozilla/5.0 Chrome 120','os':'Windows','w':1920,'h':1080,'geo':{'country':'CN'}}}
    try:
        r = urllib.request.urlopen(urllib.request.Request(URL, data=json.dumps(b).encode(), headers=H), timeout=5)
        d = json.loads(r.read().decode('utf-8', errors='replace'))
        sb = d.get('seatbid') or []
        if sb:
            for s in sb:
                for bid in (s.get('bid') or []):
                    ex = bid.get('ext') or {}
                    adm = bid.get('adm') or ''
                    print(('{:8s} adv={:14s} cid={:4s} adm_type={:12s} adm_len={}'.format(
                        cat, str(ex.get('advertiser')), str(ex.get('cid')), str(ex.get('adm_type')), str(len(adm)))))
        else:
            print(cat.ljust(8), 'NO_FILL')
    except Exception as e:
        print(cat, 'ERR', str(e)[:80])