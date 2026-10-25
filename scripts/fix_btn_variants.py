# -*- coding: utf-8 -*-
"""
把页面自造的按钮变体类换成 design.css 的语义类。

问题（"效果没做出来"型）：
  页面自己定义了 .btn-ghost{background:#1f2942;...} / .btn-danger{background:#f87171;...}，
  元素写成 class="btn btn-ghost"。
  但 design.css 里也有 .btn{background:linear-gradient(...);color:#e8eefc}，
  两者同为【单类】选择器，而 design.css 后加载 → .btn 赢：
  结果"幽灵按钮"和"删除按钮"在屏幕上是同一个蓝色实心按钮 —— 代码里写了颜色，界面上没有。

  同一个根因也出现在 activity_admin 的 `<span class="pill p0">` 上
  （.p0 的背景色被 .pill 覆盖，四种活动状态看起来全是同一个灰）。

修法：改用 design.css 已有的语义类（.primary / .ghost / .danger），
      并删掉页面里那两条永远轮不到它生效的规则。

用法： python scripts/fix_btn_variants.py [--apply]
"""
import io, os, re, shutil, sys

PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')
APPLY = '--apply' in sys.argv

# 自造变体 → design.css 语义类（design.css 里是 .btn.primary / .btn.ghost / .btn.danger）
RENAME = [
    ('btn btn-ghost', 'btn ghost'),
    ('btn btn-danger', 'btn danger'),
    ('btn btn-primary', 'btn primary'),
]

files = sorted(f for f in os.listdir(PUB) if f.endswith('.html') and '备份' not in f)
changed = []

for f in files:
    p = os.path.join(PUB, f)
    src = io.open(p, encoding='utf-8').read()
    orig = src
    acts = []

    # ① 类名改名（HTML 属性与 JS 字符串里都要改）
    for old, new in RENAME:
        n = src.count(old)
        if n:
            src = src.replace(old, new)
            acts.append('%s -> %s (x%d)' % (old, new, n))

    # ② 删掉页面里那两条被 .btn 盖掉的规则
    for sel in ('btn-ghost', 'btn-danger'):
        m = re.search(r'\.%s\s*\{[^}]*\}' % re.escape(sel), src)
        if m:
            src = src[:m.start()] + src[m.end():]
            acts.append('删除 .%s 规则' % sel)

    if src == orig or not acts:
        continue
    changed.append((f, acts))
    if APPLY:
        bak = os.path.join(PUB, f.replace('.html', '_改前备份_20261021.html'))
        if not os.path.exists(bak):
            shutil.copy2(p, bak)
        io.open(p, 'w', encoding='utf-8').write(src)

for f, acts in changed:
    print(f)
    for a in acts:
        print('    - ' + a)

print('\n%s  %d 个页面' % ('[APPLY] 已落盘' if APPLY else '[DRY-RUN]', len(changed)))
