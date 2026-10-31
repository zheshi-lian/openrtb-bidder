import re, os, sys
base='d:/训练数据/AI广告/openrtb-bidder/public'
files = [os.path.join(base, f) for f in os.listdir(base) if f.endswith('.html')]
all_paths = set()
for fp in files:
    try:
        c = open(fp, encoding='utf-8', errors='replace').read()
    except Exception as e:
        print('READ FAIL', fp, e)
        continue
    for m in re.finditer(r"['\"](/[^'\"]+)['\"]", c):
        p = m.group(1)
        if any(k in p for k in ['api','admin','adv','creative','campaign','publisher','bid','demo']):
            all_paths.add((os.path.basename(fp), p))
print('unique paths:', len(all_paths))
for fp, p in sorted(all_paths):
    sys.stdout.write(os.path.basename(fp).ljust(30) + ' | ' + p[:110] + chr(10))
    sys.stdout.flush()