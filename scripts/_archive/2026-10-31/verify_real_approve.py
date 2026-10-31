import json, urllib.request, urllib.error
H = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 Chrome 120","Origin":"https://dellai.xyz","Referer":"https://dellai.xyz/admin.html","Authorization":"Bearer "+open('d:/训练数据/admin_tok.txt').read().strip()}

# 实测真实审核路径
targets = [
  ("PUT", "/api/campaign/99026/approve", None),
  ("PUT", "/api/campaign/99025/approve", None),
  ("GET", "/api/campaigns", None),
]
for method, path, body in targets:
    try:
        data = json.dumps(body).encode() if body else None
        r = urllib.request.urlopen(urllib.request.Request("https://dellai.xyz"+path, headers=H, data=data, method=method), timeout=8)
        print(method.ljust(5), path.ljust(40), r.status, r.read().decode("utf-8", errors="replace")[:300])
    except urllib.error.HTTPError as e:
        print(method.ljust(5), path.ljust(40), e.code, e.read().decode("utf-8", errors="replace")[:300])