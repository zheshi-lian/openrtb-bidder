# -*- coding: utf-8 -*-
"""修正 #dirnav 与 #ctop 的顺序：#dirnav 必须跟在 #ctop 后面

症状（用户报「advertiser-dashboard.html 页面里还嵌着二级目录」）：
  页面把 <div id="dirnav"> 写在 <div id="ctop"> 之前，三级目录就渲染到了控制台顶栏
  【上方】，看起来像页面自己内嵌了一段目录，而不是控制台的一部分。
  另外这些页面的 #dirnav 缺 .dirnav 类，两行 pill 会贴在一起（第二行只有 2px
  上边距），表现为"目录里只显示一行"。

规则：
  ① <body> 后顺序固定为 #ctop → #dirnav → 页面内容
  ② #dirnav 必须带 .dirnav 类（domainnav.js 也会兜底补类，这里一次性修好）

幂等：顺序已正确且类已补齐的页面跳过。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')

DIRNAV_RE = re.compile(r'[ \t]*<div id="dirnav"[^>]*></div>[ \t]*\r?\n?')
CTOP_RE = re.compile(r'[ \t]*<div id="ctop"[^>]*></div>[ \t]*\r?\n?')

changed, skipped, failed = [], [], []

for name in sorted(os.listdir(PUB)):
    if not name.endswith('.html'):
        continue
    p = os.path.join(PUB, name)
    src = open(p, encoding='utf-8').read()
    if 'console_top.js' not in src:
        continue
    m_dir = DIRNAV_RE.search(src)
    m_ct = CTOP_RE.search(src)
    if not m_dir:
        skipped.append(name + '（无 #dirnav，由 domainnav 自动挂载）')
        continue
    if not m_ct:
        failed.append((name, '缺 #ctop'))
        continue

    dir_html = m_dir.group(0).strip()
    # 补 .dirnav 类
    if 'class="' in dir_html:
        if 'dirnav' not in dir_html.split('class="', 1)[1].split('"', 1)[0].split():
            dir_html = dir_html.replace('class="', 'class="dirnav ', 1)
    else:
        dir_html = dir_html.replace('id="dirnav"', 'id="dirnav" class="dirnav"', 1)

    # 摘掉原来的 #dirnav，插到 #ctop 之后
    src = src[:m_dir.start()] + src[m_dir.end():]
    m_ct = CTOP_RE.search(src)
    src = src[:m_ct.end()] + dir_html + '\n' + src[m_ct.end():]
    open(p, 'w', encoding='utf-8', newline='').write(src)
    changed.append(name)

print('修正 #dirnav 位置: %d 个页面' % len(changed))
for c in changed:
    print('   + %s' % c)
if skipped:
    print('\n跳过: %s' % ', '.join(skipped))
if failed:
    print('\n失败:')
    for f, why in failed:
        print('   ! %s (%s)' % (f, why))
