import urllib.request, urllib.error
BASE="https://dellai.xyz"
paths = "/sdk-guide.html /integrity.html /adv-attribution.html /console.html /tool/ecpm-score.html /pub_sdk.js /console_top.js /nav.js /cdn-cgi/l/email-protection /api/mmp/config /api/incrementality /api/creative/convert /api/creative/bulk /api/attribution/config /api/brand-safety/classify /api/identity/resolve /api/ml/snapshot /api/ml/drift /api/incrementality/create /api/bid/shade /api/demo/win".split()
for p in paths:
    url = BASE + p
    req = urllib.request.Request(url, headers={"User-Agent":"Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            b = r.read()
            print(f"  {p} => HTTP {r.status} / {len(b)} bytes")
    except urllib.error.HTTPError as e:
        print(f"  {p} => HTTP {e.code}")
    except Exception as e:
        print(f"  {p} => ERR {str(e)[:60]}")