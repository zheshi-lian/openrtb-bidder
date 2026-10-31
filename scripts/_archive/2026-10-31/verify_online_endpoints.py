import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

for method, path in [('GET','/api/admin/review/pending'),('POST','/api/admin/review'),('POST','/api/admin/review/batch')]:
    try:
        body = json.dumps({"kind":"campaign","action":"approve","note":"test"}).encode() if method=='POST' and '/batch' in path else None
        if method=='POST' and '/batch' not in path:
            body = json.dumps({"kind":"campaign","id":1,"action":"approve","note":"probe"}).encode()
        r = urllib.request.urlopen(urllib.request.Request(f"https://dellai.xyz{path}", headers=H, data=body, method=method), timeout=8)
        print(f"{method} {path}: {r.status} {r.read().decode()[:200]}")
    except urllib.error.HTTPError as e:
        print(f"{method} {path}: {e.code} {e.read().decode()[:200]}")