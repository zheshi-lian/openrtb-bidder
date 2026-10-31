import json, urllib.request, urllib.error, time
BASE="https://dellai.xyz"
adv_tok = open(r"d:/训练数据/adv_tok.txt", encoding="utf-8").read().strip()
pub_tok = open(r"d:/训练数据/pub_tok.txt", encoding="utf-8").read().strip()
pub_key = "pub_56b0ce8a6394c162f27b9ae0a49a02f1"
UA = "Mozilla/5.0"
def call(method, path, body=None, tok=None, extra=None, timeout=20):
    url = BASE + path if path.startswith("/") else path
    headers = {"User-Agent": UA, "Accept": "application/json"}
    if extra: headers.update(extra)
    if tok: headers["Authorization"] = "Bearer " + tok
    data = None
    if body is not None:
        if isinstance(body, (dict, list)):
            body = json.dumps(body); headers["Content-Type"]="application/json"
        data = body.encode("utf-8") if isinstance(body, str) else body
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8","replace")
            return {"ok":True,"status":r.status,"ms":int((time.time()-t0)*1000),"body":raw[:1500]}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8","replace")[:1500]
        return {"ok":False,"status":e.code,"ms":int((time.time()-t0)*1000),"body":raw}
    except Exception as e:
        return {"ok":False,"status":"EXC","ms":int((time.time()-t0)*1000),"body":str(e)[:500]}
def show(label, r):
    line = "[R2] " + label + " => HTTP " + str(r["status"]) + " " + str(r["ms"]) + "ms"
    print(line)
    try:
        j = json.loads(r["body"])
        print(json.dumps(j, ensure_ascii=False)[:800])
    except Exception:
        print(r["body"][:800])
results = {}
r=call("GET","/api/advertiser/me",tok=adv_tok); show("ADV me",r); results["adv_me"]=r
r=call("POST","/api/publisher",body={"domain":"audit-dom-819757.example.com","email":"audit_pub_819757@test.com","password":"Audit123456","name":"AuditPub","site_url":"https://audit-dom-819757.example.com","contact":"audit_pub_819757@test.com"}); show("IDEMPOTENT PUB signup",r); results["pub_reidemp"]=r
r=call("POST","/api/dsp/register",body={"name":"AuditDSP2","endpoint":"https://mydsp2.example.com/bid"}); show("SECURITY dsp/register",r); results["dsp_sec"]=r
r=call("POST","/api/notify",body={"bid_id":"b-oe","event":"impression"}); show("P0 notify",r); results["notify"]=r
r=call("POST","/api/publisher/integrity",body={"ad_unit_id":1},tok=pub_tok); show("P0 integrity POST pubtok",r); results["integrity"]=r
r=call("GET","/api/publisher/integrity",tok=pub_tok); show("P0 integrity GET pubtok",r); results["integrity_get"]=r
r=call("GET","/api/publisher/integrity",extra={"X-Api-Key":pub_key}); show("P0 integrity X-Api-Key",r); results["integrity_xak"]=r
r=call("POST","/api/publisher/payment",body={"method":"alipay","account":"audit@alipay.com"},tok=pub_tok); show("P0 payment pubtok",r); results["payment"]=r
r=call("GET","/api/activity",tok=pub_tok); show("OPS activity pubtok",r); results["ops_pub"]=r
r=call("POST","/api/admin/login",body={"username":"admin","password":"admin123"}); show("ADMIN admin/admin123",r); results["admin_g1"]=r
r=call("POST","/api/admin/login",body={"username":"admin@applink.xyz","password":"admin123"}); show("ADMIN alt",r); results["admin_g2"]=r
r=call("GET","/api/publisher/key",extra={"X-Api-Key":pub_key}); show("XAK key",r); results["xak_key"]=r
r=call("POST","/api/apps",body={"name":"AuditGame","bundle":"audit-dom-819757.example.com","domain":"audit-dom-819757.example.com","category":"game"},tok=pub_tok); show("PUB app with bundle",r); results["pub_app"]=r
r=call("POST","/api/campaign/",body={"name":"AuditV2Camp","goal":"install","app_category":"game","bid_type":"CPM","bid":20.0,"budget":5000.0,"daily_budget":1000.0,"geo":"US","fallback_html":"<div>Audit</div>"},tok=adv_tok); show("ADV campaign w/fallback_html",r); results["camp_fb"]=r
r=call("POST","/api/creatives/upload",body={"name":"a.png","mime":"image/png","data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="},tok=adv_tok); show("ADV creative upload base64",r); results["up_base64"]=r
r=call("POST","/api/creative-auto/generate",body={"brief":"casual match3 game","format":"image","lang":"en"},tok=adv_tok); show("AI gen",r); results["ai_gen"]=r
r=call("POST","/openrtb2/bid",body={"id":"v2-1","imp":[{"id":"i1","banner":{"w":320,"h":50},"bidfloor":0.5,"ext":{"cat":"game"}}],"site":{"domain":"dellai.xyz"},"device":{"ua":UA,"ip":"0.0.0.0"},"at":2,"tmax":3000}); show("BID v2",r); results["bid_v2"]=r
r=call("GET","/api/ecpm/evals"); show("ECPM evals",r); results["ecpm_evals"]=r
open(r"d:/训练数据/audit_v2_results.json","w",encoding="utf-8").write(json.dumps(results,ensure_ascii=False,indent=2))
print("[saved]")