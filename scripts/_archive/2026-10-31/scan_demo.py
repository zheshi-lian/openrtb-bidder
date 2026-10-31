import re, sys
files = ['media-demo.html','index.html','ecpm_demo.html','home.html','pub_sdk.js','nav.js']
for f in files:
    c = open('d:/训练数据/AI广告/openrtb-bidder/public/'+f, encoding='utf-8').read()
    print('===== '+f+' ('+str(len(c))+') =====')
    # 找所有 fetch(url) 和 fetch(...url 的用法
    urls = set()
    for m in re.finditer(r"fetch\(['\"]([^'\"]+)['\"]", c):
        urls.add(m.group(1))
    for u in sorted(urls):
        print('  fetch '+u)
    # 找 api_key / ad_unit 硬编码
    for m in re.finditer(r"api_key[^,;]{0,60}|ad_unit[^,;]{0,60}|ad_unit_id[^,;]{0,60}", c):
        v = m.group(0)
        if 'pub_' in v or 'au_' in v or 'demo' in v.lower():
            print('  hardcode: '+v[:120])
    print()