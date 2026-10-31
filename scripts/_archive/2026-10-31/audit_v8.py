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
adm = open(r"d:/训练数据/admin_tok.txt").read().strip()
# 1. 生成新的 invite 代码
s,b = call("POST","/api/admin/invites",body={"email":"audit_subadmin@test.com","note":"walk-through"},tok=adm)
print("[1] GEN INVITE: " + str(s) + " " + b)
sys.stdout.flush()
try:
    code = json.loads(b)["code"]
except: code = None
if code:
    print("[1] code=" + code); sys.stdout.flush()
    # 2. 用邀请码注册子管理员 (试多种端点)
    for path, body in [
        ("/api/signup/admin", {"invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
        ("/api/admin/signup", {"invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
        ("/api/admin/register", {"invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
        ("/api/admin/create", {"invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
        ("/api/signup", {"role":"admin","invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
        ("/api/account/signup", {"role":"admin","invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
        ("/api/account/register", {"role":"admin","invite_code":code,"email":"audit_subadmin@test.com","password":"Subadmin12345","name":"SubAdmin"}),
    ]:
        s,b = call("POST",path,body=body)
        if s!=404:
            print("[2] "+path+" => " + str(s) + " " + b[:400])
            sys.stdout.flush()
    # 3. 检查 login.html 里的按钮实际调用
    print("[3] 尝试 demobrand 其他常见密码..."); sys.stdout.flush()
    for p in ["Brand1234","brand_123","demo_123","Demo1234","Demobrand123","demo123456","BrandDemo123"]:
        s,b = call("POST","/api/account/login",body={"username":"demobrand","password":p})
        if s==200:
            try:
                j=json.loads(b)
                if j.get("token"):
                    print("[3] demobrand/"+p+" OK! token type=" + j.get("type","?"))
                    sys.stdout.flush()
                    break
            except: pass
# 4. 再确认 waterfall - 每个请求看 seat + nbr
for i in range(4):
    s,b = call("POST","/openrtb2/bid",body={"id":"wb"+str(i),"imp":[{"id":"i1","banner":{"w":320,"h":50},"bidfloor":0.5,"ext":{"cat":"game"}}],"site":{"domain":"dellai.xyz"},"device":{"ua":UA,"ip":"0.0.0.0"},"at":2,"tmax":2000})
    try:
        j=json.loads(b)
        seats = [sb.get("seat") for sb in j.get("seatbid",[])]
        print("[4] bid#"+str(i)+" seats=" + str(seats) + " nbr=" + str(j.get("nbr","-")))
        sys.stdout.flush()
    except: pass
print("[DONE]"); sys.stdout.flush()