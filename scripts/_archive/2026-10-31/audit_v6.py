import json, urllib.request, urllib.error, sys, threading
BASE="https://dellai.xyz"
UA="Mozilla/5.0"
adm = open(r"d:/训练数据/admin_tok.txt").read().strip()
def call(method, path, body=None, tok=None, extra=None, timeout=8):
    url = BASE + path
    headers = {"User-Agent": UA, "Accept": "application/json"}
    if extra: headers.update(extra)
    if tok: headers["Authorization"] = "Bearer " + tok
    data = None
    if body is not None:
        if isinstance(body, (dict, list)):
            body = json.dumps(body); headers["Content-Type"]="application/json"
        data = body.encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8","replace")
            return r.status, raw[:400]
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8","replace")[:400]
        return e.code, raw
    except Exception as e:
        return "EXC", str(e)[:200]
results = []
def add(label, s, b):
    results.append(label + " | HTTP " + str(s) + " | " + b[:200])
    sys.stdout.write(results[-1] + "\n")
    sys.stdout.flush()
# SSO
for p in ["/api/sso/start","/api/sso/redirect","/api/sso/callback","/.well-known/openid-configuration","/api/sso/metadata","/api/sso/jwks","/api/sso/discovery","/api/sso/login"]:
    s,b = call("GET",p,timeout=5)
    add("SSO "+p, s, b)
# admin invite
for p in ["/api/admin/invite","/api/admin/invites","/api/admin/invite/list","/api/admin/codes","/api/admin/accounts"]:
    s,b = call("GET",p,tok=adm,timeout=5)
    add("ADM "+p, s, b)
s,b = call("POST","/api/admin/invite/generate",body={},tok=adm,timeout=5)
add("POST invite/generate", s, b)
# Waterfall
seats=set()
for i in range(8):
    for cat in ["game","finance"]:
        s,b = call("POST","/openrtb2/bid",body={"id":"w"+str(i)+cat,"imp":[{"id":"i1","banner":{"w":320,"h":50},"bidfloor":0.5,"ext":{"cat":cat}}],"site":{"domain":"dellai.xyz"},"device":{"ua":UA,"ip":"0.0.0.0"},"at":2,"tmax":2000},timeout=5)
        try:
            j=json.loads(b)
            for sb in j.get("seatbid",[]):
                seats.add(sb.get("seat","?"))
        except: pass
add("Waterfall seats", 200, str(sorted(seats)))
# 试更多 admin 邀请码端点
for path, method, body in [("/api/admin/invite/create","POST",{}),("/api/admin/generate-code","POST",{}),("/api/account/invite/generate","POST",{}),("/api/admin/user/invite","POST",{}),("/api/admin/generate-invite","POST",{})]:
    s,b = call(method,path,body=body,tok=adm,timeout=5)
    if s != 404: add(path, s, b)