# -*- coding: utf-8 -*-
"""给控制台页面补齐导航三件套：sitemap.js + console_top.js + domainnav.js

起因：sitemap.js 里新增 links 后，父页与三级页被 verify_nav_ssot 判定为"缺导航"——
      目录里有了入口，页面本身却没挂渲染器，进去照样看不到三级目录。

★ 2026-10-20：扫描范围由【硬编码 TARGETS】改为【自动反查】——
   凡引了 console_top.js 的 .html 都算控制台页，缺什么补什么。
   硬编码列表就是漂移源：每加一个域就要记得回来改一次列表，
   漏改的表现是"导航里能点进去、进去却没有三级目录"，与 sitemap.js 当年
   手工维护 UNITS/PUBREP 路径列表是同一类事故。

规则（顺序很重要）：
  三个脚本必须按 sitemap → console_top → domainnav 引入：
  console_top / domainnav 都要读 window.AppLinkSite，顺序反了会静默不渲染。
  它们统一放在 </body> 前（在页面业务脚本之后执行）。

三个检查项【互相独立】：页面可能已经引了 console_top.js 却没引 domainnav.js。
早期版本用 `if 'console_top.js' not in src` 一把包住，导致这类页面被整体跳过、
永远补不上 domainnav —— 这是本脚本踩过的坑，改成分项补齐。

用法： python scripts/ensure_console_nav.py [文件名...]
       不带参数 = 扫描全部控制台页；带参数 = 只处理指定文件。
幂等：已存在则跳过，可重复执行。
⚠ 已改用 nav-bundle.js 的页面视为"已具备三件套"，本脚本不会再把它拆开。
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')

# login.html 是刻意排除的：它自带会话逻辑与自己的跳转处理，
# 不属于任何角色链路，也不该被控制台顶栏/三级目录影响（与 check_live_page.js 同一口径）。
SKIP = {'login.html'}

# 2026-10-21：导航三件套（sitemap → console_top → domainnav）可以合并引成
# nav-bundle.js 一个请求。所以"这页是不是控制台页"要看两种情况，
# 只认 console_top.js 会把已合并的页面全部漏掉。
def is_console_page(html):
    return ('console_top.js' in html) or ('nav-bundle.js' in html)


if len(sys.argv) > 1:
    TARGETS = list(sys.argv[1:])
else:
    TARGETS = []
    for fn in sorted(os.listdir(PUB)):
        if not fn.endswith('.html') or '备份' in fn or fn in SKIP:
            continue
        try:
            html = open(os.path.join(PUB, fn), encoding='utf-8', errors='ignore').read()
        except Exception:
            continue
        if is_console_page(html):
            TARGETS.append(fn)

changed, skipped, failed = [], [], []

for name in TARGETS:
    p = os.path.join(PUB, name)
    if not os.path.exists(p):
        failed.append((name, '文件不存在'))
        continue
    src = open(p, encoding='utf-8').read()
    acts = []

    # ① 补 </body>（少数页面缺闭合标签）
    if '</body>' not in src:
        src = src.rstrip() + '\n</body>\n</html>\n'
        acts.append('闭合标签')

    # ② 引入导航脚本（放在 </body> 前，保证在页面业务脚本之后执行）
    #    #ctop / #dirnav 容器不再强制补：console_top 与 domainnav 都会自挂载
    #    （缺 #dirnav 时 domainnav 自动插到 #ctop 之后），强补只会给 0 三级的
    #    纯父页留一个会被立刻摘掉的空容器。
    idx = src.rfind('</body>')
    tags = ''
    # ⚠ 已经改用合并包的页面不要拆开：它本来就是三件套，只是合在一个请求里。
    if '/nav-bundle.js' not in src:
        # 合并包不存在时才分项补；三者互相独立，缺哪个补哪个。
        if '/sitemap.js' not in src:
            tags += '<script src="/sitemap.js"></script>\n'
            acts.append('sitemap.js')
        if '/console_top.js' not in src:
            tags += '<script src="/console_top.js"></script>\n'
            acts.append('console_top.js')
        if '/domainnav.js' not in src:
            tags += '<script src="/domainnav.js"></script>\n'
            acts.append('domainnav.js')
    if tags:
        # 已有 sitemap.js 但 domainnav 插到它前面就乱序了：统一把三个脚本整段放在最后
        src = src[:idx] + tags + src[idx:]

    if not acts:
        skipped.append(name)
        continue

    open(p, 'w', encoding='utf-8', newline='').write(src)
    changed.append((name, acts))

print('扫描控制台页 %d 个' % len(TARGETS))
print('补齐导航: %d 个页面' % len(changed))
for c, a in changed:
    print('   + %-28s %s' % (c, ' '.join(a)))
if skipped:
    print('\n已具备、跳过: %d 个' % len(skipped))
if failed:
    print('\n失败:')
    for f, why in failed:
        print('   ! %s (%s)' % (f, why))
