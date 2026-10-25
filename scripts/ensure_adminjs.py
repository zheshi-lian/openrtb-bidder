# -*- coding: utf-8 -*-
"""统一 /admin.js 的位置：凡挂 console_top.js 的页面，admin.js 必须放在 <head> 最前

为什么必须补（线上故障 → 用户报「三级目录进去就跳到登录页」）：
  console_top.js 的页面级门禁靠 window.Auth 判登录态，而 window.Auth 由 admin.js 提供。
  只引 console_top.js、没引 admin.js 的页面（waterfall / launchpad / growth-network …）
  拿到的 window.Auth 是 undefined → 门禁一律判定"未登录" → 已登录的运营点进去也被踢到
  /login.html?next=/waterfall.html。
  （console_top.js 里另加了 session() 兜底直读 applink_admin，双重保险。）

为什么必须放在 <head> 而不是 </body> 前：
  admin.js 会包一层 window.fetch 自动注入 Authorization: Bearer。
  按"脚本放 body 末尾"的常规写法，页面自己的内联脚本早已执行完（waterfall.html 的
  loadWf()/loadCompare() 就写在业务脚本末尾），那时包装还没装上 → 请求裸奔 → 接口返回 401
  → 页面显示"需要管理员登录（401）"，看着又像没登录。
  插到 <head> 后，普通（非 defer）脚本会阻塞解析，保证包装先于任何业务代码生效。

登录条为什么不会冒出来：admin.js 的 mountBar() 见到 #ctop 就隐藏自己；
  本脚本只处理挂了 console_top.js 的页面，而这些页面都已在 <body> 后带 #ctop
  （由 scripts/ensure_console_nav.py 保证）。login.html 有自己的会话逻辑，跳过。

幂等：已在 head 则不重复插入；已在 body 的会被移上来。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')

SKIP = {'login.html'}
TAG = '<script src="/admin.js"></script>'

changed, moved, skipped = [], [], []

for name in sorted(os.listdir(PUB)):
    if not name.endswith('.html') or name in SKIP:
        continue
    p = os.path.join(PUB, name)
    src = open(p, encoding='utf-8').read()
    if 'console_top.js' not in src:
        continue

    # 目标位置：<head> 内、且排在 <meta charset> 之后（若页面没写 charset 则紧跟 <head>）
    # ⚠ 为什么不能插到 <meta charset> 前面：脚本会先被解析/执行，浏览器在读到 charset 声明前
    #   就要猜编码 → 中文页面可能整页乱码。编码声明必须永远在最前。
    def target_pos(s):
        m = re.search(r'<head[^>]*>', s)
        if not m:
            return -1
        pos = m.end()
        c = re.search(r'<meta\s+charset=["\']?[^>]*>', s[pos:pos + 1024], re.I)
        return pos + c.end() if c else pos

    if not re.search(r'<head[^>]*>', src):
        continue
    tp = target_pos(src)

    # 已在正确位置：跳过
    if src.count('/admin.js') == 1 and src.find('/admin.js') > tp and src.find('/admin.js') - len(TAG) >= 0:
        if src[tp:tp + 4096].find('/admin.js') >= 0:
            skipped.append(name)
            continue

    # 先摘掉原有的 admin.js 标签（连同它占的整行），避免重复
    if '/admin.js' in src:
        new_src, n = re.subn(r'[ \t]*<script src="/admin\.js"></script>[ \t]*\r?\n?', '', src)
        if n:
            src = new_src
            moved.append(name)

    # 再把标签插到目标位置（单独一行，不与 meta/title 粘行）
    tp = target_pos(src)
    src = src[:tp] + '\n' + TAG + '\n' + src[tp:]
    # 顺手补缺失的闭合标签（advanced.html 历史上就没有 </body></html>，浏览器能容错但不规范）
    if '</body>' not in src:
        src = src.rstrip() + '\n</body>\n</html>\n'
    open(p, 'w', encoding='utf-8', newline='').write(src)
    changed.append(name)

print('admin.js 归入 <head>: %d 个页面' % len(changed))
for c in changed:
    print('   + %s%s' % (c, '（原在 body，已上移）' if c in moved else '（原缺失）'))
if skipped:
    print('\n已在 head、跳过: %s' % ', '.join(skipped))
