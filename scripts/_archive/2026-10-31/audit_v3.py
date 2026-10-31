import json, urllib.request, urllib.error, time
BASE="https://dellai.xyz"
UA="Mozilla/5.0"
def call(method, path, body=None, tok=None, extra=None, timeout=20):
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
            return {"ok":True,"status":r.status,"body":raw[:1500]}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8","replace")[:1500]
        return {"ok":False,"status":e.code,"body":raw}
    except Exception as e:
        return {"ok":False,"status":"EXC","body":str(e)[:500]}
def show(label, r):
    line = "[R3] " + label + " => HTTP " + str(r["status"])
    print(line)
    try:
        j = json.loads(r["body"])
        print(json.dumps(j, ensure_ascii=False)[:800])
    except Exception:
        print(r["body"][:400])
# 1. 演示账号能否真登录？
for u,p,role in [("admin","admin123","admin"),("demobrand","demo123","advertiser"),("demomedia","demo123","publisher")]:
    r=call("POST","/api/account/login",body={"username":u,"password":p})
    show("LOGIN " + role + " " + u + "/" + p, r)
r=call("POST","/api/admin/login",body={"username":"admin","password":"admin123"})
show("ADMIN login direct", r)
# 2. 试 SSO 端点
for path in ["/api/sso/start","/api/sso/redirect","/api/sso/callback","/api/sso/metadata","/api/sso/discovery","/api/sso/jwks","/.well-known/openid-configuration","/api/sso"]:
    r=call("GET",path)
    if r["status"]!=404:
        show("SSO " + path, r)
# 3. 新报表端点
for toklabel, tokval in [("pub", open(r"d:/训练数据/pub_tok.txt", encoding="utf-8").read().strip())]:
    for p in ["/api/reports/publisher","/api/report/advertiser","/api/reports/settlement","/api/reports/reconciliation"]:
        r=call("GET",p,tok=tokval)
        show(p + " pubtok", r)
# 4. Waterfall 验证 - 多次竞价看是否有不同 DSP 返回
seats = set()
for i in range(6):
    r=call("POST","/openrtb2/bid",body={"id":"w"+str(i),"imp":[{"id":"i1","banner":{"w":320,"h":50},"bidfloor":0.5,"ext":{"cat":"game"}}],"site":{"domain":"dellai.xyz"},"device":{"ua":UA,"ip":"0.0.0.0"},"at":2,"tmax":3000})
    try:
        j=json.loads(r["body"])
        for sb in j.get("seatbid",[]):
            seats.add(sb.get("seat","?"))
    except: pass
print("[R3] Waterfall seats across 6 bids: " + str(sorted(seats)))
# 5. admin invite code 猜测 + 尝试
r=call("GET","/api/admin/invite")
show("admin invite get", r)
for code in ["AB12CD34EF56","INVITE","DEMO","TEST","ADMIN","APPLINK","WELCOME","APPROVAL","START"]: 
    r=call("POST","/api/signup/admin",body={"invite_code":code,"email":"admin_audit@test.com","password":"Admin123456"})
    if r["status"]!=401 and r["status"]!=404:
        show("INVITE " + code, r)
        break
# 6. /api/reports/settlement (with adv tok)
r=call("GET","/api/reports/settlement",tok=open(r"d:/训练数据/adv_tok.txt", encoding="utf-8").read().strip())
show("settlement advtok", r)
# 7. 忘记密码端点
for p in ["/api/forgot-password","/api/account/forgot","/api/password-reset","/api/reset-password"]:
    r=call("POST",p,body={"email":"admin@test.com"})
    if r["status"]!=404: show("forgot " + p, r)
# 8. creative/convert, /creative/bulk, /demo/win - 上次的 404
for p in ["/api/creative/convert","/api/creative/bulk","/api/demo/win"]:
    r=call("POST",p,body={"test":1})
    show("recheck " + p, r)