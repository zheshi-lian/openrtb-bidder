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
            return r.status, r.read().decode("utf-8","replace")[:600]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8","replace")[:600]
    except Exception as e:
        return "EXC", str(e)[:200]
# 1. 新生成邀请码
adm = open(r"d:/训练数据/admin_tok.txt").read().strip()
s,b = call("POST","/api/admin/invites",body={"note":"v10"},tok=adm)
print("[1] INVITE: "+str(s)+" "+b); sys.stdout.flush()
try: code=json.loads(b)["code"]
except: code=None
if code:
    print("[1] code="+code); sys.stdout.flush()
    # 2. 用 register-admin 端点注册
    for body in [
        {"invite_code":code,"email":"audit_subadmin9@test.com","password":"Subadmin12345","display_name":"SubAdminV10","name":"SubAdminV10"},
        {"invite_code":code,"username":"audit_subadmin9@test.com","password":"Subadmin12345"},
        {"code":code,"email":"audit_subadmin10@test.com","password":"Subadmin12345","display_name":"SubAdminV10"},
    ]:
        s,b = call("POST","/api/account/register-admin",body=body)
        print("[2] register-admin => "+str(s)+" "+b[:500]); sys.stdout.flush()
    # 3. 登录后验证子管理员权限
    for body in [{"username":"audit_subadmin9@test.com","password":"Subadmin12345"},{"username":"audit_subadmin10@test.com","password":"Subadmin12345"}]:
        s,b = call("POST","/api/account/login",body=body)
        if s==200:
            print("[3] LOGIN => "+str(s)+" "+b[:500]); sys.stdout.flush()
            break
# 4. 快速跑一次 admin 能创建多少邀请码
for note in ["sales","dev","finance"]:
    s,b = call("POST","/api/admin/invites",body={"note":note},tok=adm)
    try: print("[4] "+note+": "+json.loads(b).get("code","?"))
    except: print("[4] "+note+": "+str(s))
    sys.stdout.flush()
print("[DONE]"); sys.stdout.flush()