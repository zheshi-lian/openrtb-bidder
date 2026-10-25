# -*- coding: utf-8 -*-
"""把 Cookie 告知条脚本挂到全站页面（幂等）。

为什么不做"广告 Cookie 同意开关"：平台没有投放任何广告用途的 Cookie，
只有一个后台会话 Cookie(adm) 与登录令牌(localStorage)；加一个假开关等于占位。
所以只做真实存在的存储项告知，并在用户确认后不再打扰。

用法: python scripts/inject_consent.py          # 预览
      python scripts/inject_consent.py --apply  # 写入
"""
import io, os, sys, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')
TAG = '<script src="/consent.js"></script>'
# login.html 自带会话逻辑；admin.html/index.html 等 iframe/Prebid 演示页不挂，避免遮挡演示内容
SKIP = {'login.html'}

changed, skipped = [], []
for name in sorted(os.listdir(PUB)):
    if not name.endswith('.html') or name in SKIP:
        continue
    p = os.path.join(PUB, name)
    try:
        src = io.open(p, encoding='utf-8').read()
    except Exception as e:
        skipped.append((name, 'read fail: %s' % e)); continue
    if TAG in src:
        continue
    if '</body>' not in src:
        skipped.append((name, 'no </body>')); continue
    if '--apply' in sys.argv:
        io.open(p, 'w', encoding='utf-8', newline='').write(src.replace('</body>', TAG + '\n</body>', 1))
    changed.append(name)

print('已/将插入 %d 个页面' % len(changed))
if changed:
    print('  ' + ', '.join(changed[:40]) + (' ...' if len(changed) > 40 else ''))
if skipped:
    print('跳过:')
    for n, why in skipped[:15]:
        print('  %s (%s)' % (n, why))
if '--apply' not in sys.argv:
    print('\nDRY RUN，加 --apply 才写入')
