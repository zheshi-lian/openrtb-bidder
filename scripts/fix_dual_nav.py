# -*- coding: utf-8 -*-
"""消除双顶栏：控制台页同时引入了 nav.js（官网顶栏）与 console_top.js（工作台顶栏），
页面上会叠出两条导航。控制台页只保留 console_top.js。

判定标准：同一页面同时出现 nav.js 与 console_top.js 的引用 → 删掉 nav.js。
纯营销页（只有 nav.js）不受影响。

幂等：无匹配即跳过。
"""
import os
import re

PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')

# 整行匹配 nav.js 的 script 标签（含行首缩进与行尾换行）
NAV_LINE_RE = re.compile(r'^[ \t]*<script[^>]*\bsrc="(?:[^"]*/)?nav\.js"[^>]*>\s*</script>[ \t]*\r?\n?', re.I | re.M)


def read(path):
    raw = open(path, 'rb').read()
    bom = raw.startswith(b'\xef\xbb\xbf')
    return raw.decode('utf-8-sig' if bom else 'utf-8'), bom


def write(path, text, bom):
    data = text.encode('utf-8')
    if bom:
        data = b'\xef\xbb\xbf' + data
    open(path, 'wb').write(data)


def main():
    fixed, skipped = [], []
    for fn in sorted(os.listdir(PUB)):
        if not fn.endswith('.html') or '备份' in fn:
            continue
        path = os.path.join(PUB, fn)
        src, bom = read(path)
        if 'nav.js' not in src or 'console_top.js' not in src:
            continue
        new, n = NAV_LINE_RE.subn('', src)
        if n:
            write(path, new, bom)
            fixed.append('%s (移除 %d 处)' % (fn, n))
        else:
            skipped.append(fn + ' (标签跨行，需手工处理)')
    print('消除双顶栏: %d 个页面' % len(fixed))
    for f in fixed:
        print('   ✓', f)
    if skipped:
        print('需手工处理:')
        for f in skipped:
            print('   !', f)


if __name__ == '__main__':
    main()
