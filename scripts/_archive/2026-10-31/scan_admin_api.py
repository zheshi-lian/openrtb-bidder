import os, re
for f in os.listdir('d:/训练数据/AI广告/openrtb-bidder/public'):
    if not f.endswith('.html'): continue
    c = open('d:/训练数据/AI广告/openrtb-bidder/public/'+f, encoding='utf-8', errors='replace').read()
    hits = []
    for m in re.finditer(r"['\"](/api/admin/[^'\"]*)['\"]", c):
        hits.append(m.group(1))
    if hits:
        print(f.ljust(30), sorted(set(hits)))