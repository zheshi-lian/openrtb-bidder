import json, urllib.request, urllib.error
BASE="https://dellai.xyz"
UA="Mozilla/5.0"
def call(method, path, body=None, tok=None, extra=None, timeout=10):
    url = BASE + path
    headers = {"User-Agent": UA, "Accept": "application/json"}
    if extra: headers.update(extra)
    if tok: headers["Authorization"] = "Bearer " + tok
    data = None
    if body is not None:
        if isinstance(body, (dict, list)):
            body = json.dumps(body); headers["Content-Type"]="application/json"
        data = body.encode("utf-8") if isinstance(body, str) else body
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8","replace")
            return {"ok":True,"status":r.status,"body":raw[:800]}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8","replace")[:800]
        return {"ok":False,"status":e.code,"body":raw}
    except Exception as e:
        return {"ok":False,"status":"EXC","body":str(e)[:400]}
def show(label, r):
    print("[R5] " + label + " => HTTP " + str(r["status"]))
    try:
        j = json.loads(r["body"])
        print(json.dumps(j, ensure_ascii=False)[:400])
    except Exception:
        print(r["body"][:200])
# 1. 试 SSO 端点
for p in ["/api/sso/start","/api/sso/redirect","/api/sso/callback","/.well-known/openid-configuration","/api/sso/metadata","/api/sso/jwks"]:
    r=call("GET",p,timeout=5)
    if r["status"]!=404: show(p, r)
# 2. Waterfall 多次请求，收集所有 seat
seats=set()
for i in range(5):
    for cat in ["game","finance","ecommerce","social"]:
        r=call("POST","/openrtb2/bid",body={"id":"w"+str(i)+"_"+cat,"imp":[{"id":"i1","banner":{"w":320,"h":50},"bidfloor":0.5,"ext":{"cat":cat}}],"site":{"domain":"dellai.xyz"},"device":{"ua":UA,"ip":"0.0.0.0"},"at":2,"tmax":2000},timeout=8)
        try:
            j=json.loads(r["body"])
            for sb in j.get("seatbid",[]):
                seats.add(sb.get("seat","?"))
        except: pass
print("[R5] Waterfall seats across 20 bids (4x5): " + str(sorted(seats)))
# 3. admin invite 端点
adm = open(r"d:/训练数据/admin_tok.txt").read().strip()
for p in ["/api/admin/invite","/api/admin/invites","/api/admin/invite/list","/api/admin/codes"]:
    r=call("GET",p,tok=adm,timeout=6)
    if r["status"]!=404: show("ADM " + p, r)
# 4. 试 signup admin via invite
r=call("POST","/api/admin/invite/generate",body={"email":"audit_admin2@test.com","password":"Admin12345"},tok=adm,timeout=6)
show("ADM invite generate POST", r)
# 5. 检查 admin 页面
for p in ["/account.html","/admin.html","/admin","/activity.html"]:
    r=call("GET",p,timeout=5)
    if r["status"]==200: print("[R5] FOUND: " + p)