import os, re, json
d = r'd:/训练数据'
urls = {}
for fn in os.listdir(d):
    if not fn.endswith('.html'): continue
    txt = open(os.path.join(d, fn), encoding='utf-8').read()
    for m in re.findall(r"['\"](/api/[a-zA-Z0-9_/.-]+)['\"]", txt):
        urls.setdefault(m, set()).add(fn)
for u in sorted(urls.keys()):
    print(u, '  <=', ', '.join(sorted(urls[u])))
