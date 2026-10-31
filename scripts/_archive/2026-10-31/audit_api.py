import json, urllib.request, urllib.error, time
BASE='https://dellai.xyz'
adv_tok = open(r'd:/训练数据/adv_tok.txt', encoding='utf-8').read().strip()
pub_tok = open(r'd:/训练数据/pub_tok.txt', encoding='utf-8').read().strip()
pub_key = 'pub_56b0ce8a6394c162f27b9ae0a49a02f1'
UA = 'Mozilla/5.0'
def call(method, path, body=None, tok=None, extra=None, timeout=20):
    url = BASE + path if path.startswith('/') else path
    headers = {'User-Agent': UA, 'Accept': 'application/json'}
    if extra: headers.update(extra)
    if tok: headers['Authorization'] = 'Bearer ' + tok
    data = None
    if body is not None:
        if isinstance(body, (dict, list)):
            body = json.dumps(body); headers['Content-Type']='application/json'
        data = body.encode('utf-8') if isinstance(body, str) else body
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode('utf-8','replace')
            return {'ok':True,'status':r.status,'ms':int((time.time()-t0)*1000),'body':raw[:1500]}
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8','replace')[:1500]
        return {'ok':False,'status':e.code,'ms':int((time.time()-t0)*1000),'body':raw}
    except Exception as e:
        return {'ok':False,'status':'EXC','ms':int((time.time()-t0)*1000),'body':str(e)[:500]}
def show(label, r):
    print(f'\n[{label}] HTTP {r["status"]} {r["ms"]}ms')
    try:
        j = json.loads(r['body'])
        print(json.dumps(j, ensure_ascii=False)[:1000])
    except: print(r['body'][:1000])
results = {}
print('\n=== ADV ===')
r=call('GET','/api/advertiser/me',tok=adv_tok); show('adv/me',r); results['adv_me']=r
r=call('GET','/api/campaigns',tok=adv_tok); show('adv/campaigns list',r); results['adv_camps']=r
r=call('GET','/api/creatives',tok=adv_tok); show('adv/creatives list',r); results['adv_creatives']=r
cbody={'name':'AuditCamp'+str(int(time.time())),'goal':'install','app_category':'game','bid_type':'CPM','bid':20.0,'budget':5000.0,'daily_budget':1000.0,'geo':'US','audience':'all'}
r=call('POST','/api/campaign/',body=cbody,tok=adv_tok); show('POST /api/campaign/',r); results['adv_create']=r
r=call('POST','/api/creatives/upload',body={'name':'audit.png','mime':'image/png','url':'https://picsum.photos/seed/a/300/250.png'},tok=adv_tok); show('POST /api/creatives/upload',r); results['adv_up']=r
r=call('POST','/api/intent-match',body={'campaign_id':1,'user_features':{'age':25,'gender':'M','category':'game','country':'US'}},tok=adv_tok); show('POST /api/intent-match',r); results['adv_intent']=r
r=call('POST','/api/creative-auto/generate',body={'brief':'A casual match3 game for women 18-30','format':'image','lang':'en'},tok=adv_tok); show('POST creative-auto/generate',r); results['adv_ai']=r
r=call('POST','/openrtb2/bid',body={'id':'audit-1','imp':[{'id':'i1','banner':{'w':320,'h':50},'bidfloor':0.5,'ext':{'cat':'game'}}],'site':{'domain':'dellai.xyz'},'device':{'ua':UA,'ip':'0.0.0.0'},'at':2,'tmax':3000}); show('POST /openrtb2/bid',r); results['bid']=r
print('\n=== PUB ===')
r=call('GET','/api/publisher/key',tok=pub_tok); show('GET /api/publisher/key (bearer)',r); results['pub_key_bearer']=r
r=call('GET','/api/publisher/key',extra={'X-Api-Key':pub_key}); show('GET /api/publisher/key (x-api-key)',r); results['pub_key_xak']=r
r=call('GET','/api/publisher/report',tok=pub_tok); show('GET /api/publisher/report',r); results['pub_report']=r
r=call('POST','/api/apps',body={'name':'AuditGame','domain':'audit-dom-819757.example.com','category':'game'},tok=pub_tok); show('POST /api/apps',r); results['pub_app']=r
r=call('POST','/api/ad-units',body={'app_id':1,'name':'Audit Reward','format':'rewarded','bidfloor':0.5},tok=pub_tok); show('POST /api/ad-units',r); results['pub_unit']=r
r=call('POST','/api/publisher/integrity',body={'ad_unit_id':1},tok=pub_tok); show('POST /api/publisher/integrity',r); results['pub_integrity']=r
r=call('POST','/api/publisher/payment',body={'method':'alipay','account':'audit@alipay.com'},tok=pub_tok); show('POST /api/publisher/payment',r); results['pub_pay']=r
print('\n=== OPS ===')
r=call('GET','/api/activity',tok=adv_tok); show('GET /api/activity (adv tok)',r); results['ops_adv']=r
r=call('GET','/api/activity'); show('GET /api/activity (anon)',r); results['ops_anon']=r
r=call('POST','/api/activity/',body={'name':'Audit Act','type':'reward','budget':100,'start':'2026-10-01T00:00:00Z','end':'2027-01-01T00:00:00Z'},tok=adv_tok); show('POST /api/activity/',r); results['ops_create']=r
r=call('POST','/api/admin/login',body={'username':'admin','password':'admin123'}); show('POST /api/admin/login admin/admin123',r); results['admin_guess']=r
print('\n=== OTHER ===')
r=call('POST','/api/dsp/register',body={'name':'AuditDSP','endpoint':'https://mydsp.example.com/bid'}); show('POST /api/dsp/register',r); results['dsp']=r
r=call('GET','/api/reports/settlement',tok=adv_tok); show('GET /api/reports/settlement',r); results['settle']=r
r=call('POST','/api/notify',body={'bid_id':'b-oe','event':'impression'}); show('POST /api/notify',r); results['notify']=r
r=call('GET','/api/bid/winrate'); show('GET /api/bid/winrate',r)
r=call('GET','/api/bid/throttle'); show('GET /api/bid/throttle',r)
r=call('GET','/api/ml/health'); show('GET /api/ml/health',r)
r=call('GET','/api/identity/stats'); show('GET /api/identity/stats',r)
r=call('GET','/api/ecpm/evals'); show('GET /api/ecpm/evals',r)
open(r'd:/训练数据/audit_results.json','w',encoding='utf-8').write(json.dumps(results,ensure_ascii=False,indent=2))
print('\n[saved] audit_results.json')