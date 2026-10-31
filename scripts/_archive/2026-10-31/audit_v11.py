import json, urllib.request, urllib.error, sys
BASE="https://dellai.xyz"
UA="Mozilla/5.0"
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
            return r.status, r.read().decode("utf-8","replace")[:800]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8","replace")[:800]
    except Exception as e:
        return "EXC", str(e)[:200]
adm = open(r"d:/训练数据/admin_tok.txt").read().strip()
# 生成新 invite
s,b = call("POST","/api/admin/invites",body={"note":"final"},tok=adm)
code = json.loads(b)["code"]
print("[1] code="+code); sys.stdout.flush()
# 用正确字段注册
s,b = call("POST","/api/account/register-admin",body={"code":code,"username":"audit_subadmin_final@test.com","password":"Subadmin12345"})
print("[2] REGISTER: "+str(s)+" "+b); sys.stdout.flush()
# 登录
s,b = call("POST","/api/account/login",body={"username":"audit_subadmin_final@test.com","password":"Subadmin12345"})
print("[3] LOGIN: "+str(s)+" "+b[:600]); sys.stdout.flush()
try:
    sub_adm = json.loads(b).get("token")
    if sub_adm:
        # 验证子管理员能干什么
        for p in ["/api/admin/invites","/api/publishers","/api/report/advertiser","/api/reports/settlement"]:
            s,b = call("GET",p,tok=sub_adm,timeout=5)
            print("[4] SUB-ADM "+p+" => "+str(s)+" "+b[:300]); sys.stdout.flush()
print("[DONE]"); sys.stdout.flush()