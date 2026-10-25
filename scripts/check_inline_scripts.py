# -*- coding: utf-8 -*-
"""抽取 HTML 内联脚本做语法自检（避免手写 node -e 时被 PowerShell 转义坑到）。
用法: python scripts/check_inline_scripts.py [files...]
"""
import io, os, re, subprocess, sys, tempfile

targets = sys.argv[1:] or [
    'public/ops_console.html', 'public/adv-account.html', 'public/login.html',
    'public/member-accept.html', 'public/privacy.html', 'public/terms.html',
    'public/home.html', 'public/compliance.html',
]
bad = 0
for f in targets:
    p = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), f)
    if not os.path.exists(p):
        continue
    src = io.open(p, encoding='utf-8').read()
    blocks = re.findall(r'<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>', src, re.S | re.I)
    for i, code in enumerate(blocks):
        fd, tmp = tempfile.mkstemp(suffix='.js')
        with io.open(fd, 'w', encoding='utf-8', newline='') as fh:
            fh.write(code)
        r = subprocess.run(['node', '--check', tmp], capture_output=True, text=True)
        if r.returncode != 0:
            bad += 1
            print('[FAIL] %s block#%d' % (f, i))
            print('   ' + (r.stderr or '').strip().splitlines()[0][:160])
        os.remove(tmp)
    print('%s：内联脚本 %d 个，全部通过' % (f, len(blocks)) if not bad else '')
print('\n结果：%s' % ('有语法错误，见上' if bad else '全部通过'))
sys.exit(1 if bad else 0)
