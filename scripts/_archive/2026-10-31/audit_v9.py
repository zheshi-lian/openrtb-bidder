import json, urllib.request, urllib.error, sys
BASE="https://dellai.xyz"
UA="Mozilla/5.0"
def call(method, path, body=None, tok=None, extra=None, timeout=6):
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
# 用 J8UFMUKC8BX 这个邀请码注册
for path, body in [
    ("/api/account/register", {"role":"admin","invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/admin/register", {"invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/admin/signup", {"invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/signup/admin", {"invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/signup", {"role":"admin","invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/account/signup", {"role":"admin","invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/admin/invite/redeem", {"invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345"}),
    ("/api/admin/redeem", {"invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345"}),
    ("/api/register/admin", {"invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
    ("/api/register", {"role":"admin","invite_code":"J8UFMUKC8BX","email":"audit_subadmin2@test.com","password":"Subadmin12345","name":"SubAdmin2"}),
]:
    s,b = call("POST",path,body=body)
    if s!=404: print(path+" => "+str(s)+" "+b[:300]); sys.stdout.flush()
print("[DONE]"); sys.stdout.flush()