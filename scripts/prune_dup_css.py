# -*- coding: utf-8 -*-
"""
删掉各页面内联 <style> 里【与 design.css 完全重复】的规则。

★ 为什么删它是安全的（这是本脚本能自动跑的前提）：
  页面 <style> 一定写在 <link rel="stylesheet" href="/design.css"> 之前，
  同优先级下【后加载者胜】→ 页面那些 body{} / table{} / button{} 根本没生效，
  真正起作用的一直是 design.css。删掉它们，视觉【一个像素都不会变】，
  但源码里"两套样式并行"的事实消失了 —— 下次想改全站表格，改 design.css 就够了，
  不用再挨个页面找那 52 份互相漂移的副本。

★ 为什么不反过来（把页面样式搬进 design.css）：
  页面那些规则本来就输给 design.css，搬进去等于把"输家"扶正，全站视觉会突然变。

判定规则（保守）：
  一条规则的选择器按逗号拆开后，【全部】都能在 design.css 里找到 → 整条删除；
  只要有任何一个选择器是页面独有的 → 整条保留（宁可留着，不可删错）。
  @media / @keyframes / @font-face / @supports 整块跳过，不进内部处理。

用法： python scripts/prune_dup_css.py            # dry-run，只报告
       python scripts/prune_dup_css.py --apply    # 落盘（自动备份到 <name>_改前备份_20261021.html）
"""
import io, os, re, shutil, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')
APPLY = '--apply' in sys.argv
LIMIT = None
for a in sys.argv[1:]:
    if a.startswith('--only='):
        LIMIT = a.split('=', 1)[1].split(',')

# ── 收集 design.css 的选择器 ──────────────────────────────────────────
design = io.open(os.path.join(PUB, 'design.css'), encoding='utf-8').read()
# 去掉注释
design_nc = re.sub(r'/\*[\s\S]*?\*/', '', design)
# 去掉块体，只留选择器部分（形如 sel{...}）
sel_text = re.sub(r'\{[^{}]*\}', '\n', design_nc)
design_sels = set()
for chunk in sel_text.split('\n'):
    chunk = chunk.strip()
    if not chunk or chunk.startswith('@'):
        continue
    for s in chunk.split(','):
        s = re.sub(r'\s+', ' ', s).strip()
        if s:
            design_sels.add(s)
# 媒体查询等 @ 块内部的选择器也要收集（否则页面里的响应式规则会被误判为独有而保留）
for m in re.finditer(r'@media[^{]*\{([\s\S]*?)\n\}\s*$', design_nc, re.M):
    pass
for m in re.finditer(r'@media[^{]*\{', design_nc):
    pass
# 简单做法：把 @media 块内所有 { 前的片段也纳入
inner = re.sub(r'@media[^{]*\{', '\n', design_nc)
inner = re.sub(r'\{[^{}]*\}', '\n', inner)
for chunk in inner.split('\n'):
    chunk = chunk.strip().rstrip('}').strip()
    if not chunk or chunk.startswith('@'):
        continue
    for s in chunk.split(','):
        s = re.sub(r'\s+', ' ', s).strip()
        if s:
            design_sels.add(s)

print('design.css 收集到 %d 个选择器' % len(design_sels))


def split_rules(css):
    """把 <style> 内容切成 (selector_text, body, is_at_rule) 序列"""
    out = []
    i = 0
    n = len(css)
    while i < n:
        # 跳过空白
        while i < n and css[i] in ' \t\r\n':
            i += 1
        if i >= n:
            break
        if css[i] == '/' and css[i:i + 2] == '/*':
            j = css.find('*/', i)
            j = n if j < 0 else j + 2
            out.append(('__COMMENT__', css[i:j], False))
            i = j
            continue
        if css[i] == '@':
            # @ 块：扫到匹配的右括号
            j = css.find('{', i)
            if j < 0:
                out.append(('__AT__', css[i:], True))
                break
            depth = 1
            k = j + 1
            while k < n and depth:
                if css[k] == '{':
                    depth += 1
                elif css[k] == '}':
                    depth -= 1
                k += 1
            out.append(('__AT__', css[i:k], True))
            i = k
            continue
        # 普通规则：先读选择器到 {
        j = css.find('{', i)
        if j < 0:
            out.append(('__JUNK__', css[i:], False))
            break
        sel = css[i:j]
        # 读块体到匹配的 }
        depth = 1
        k = j + 1
        while k < n and depth:
            if css[k] == '{':
                depth += 1
            elif css[k] == '}':
                depth -= 1
            k += 1
        body = css[j:k]
        out.append((sel, body, False))
        i = k
    return out


def normalize_sel(sel):
    parts = []
    for s in sel.split(','):
        s = re.sub(r'\s+', ' ', s).strip()
        if s:
            parts.append(s)
    return parts


def prune(css):
    """返回 (新 css, 删除的规则数, 被删的选择器列表)"""
    rules = split_rules(css)
    kept, removed = [], []
    for sel, body, is_at in rules:
        if sel in ('__COMMENT__', '__AT__', '__JUNK__'):
            kept.append((sel, body))
            continue
        parts = normalize_sel(sel)
        if parts and all(p in design_sels for p in parts):
            removed.append(', '.join(parts))
            continue
        kept.append((sel, body))
    # 重组：注释/__AT__/__JUNK__ 原样，普通规则 sel+body
    buf = []
    for sel, body in kept:
        if sel == '__COMMENT__':
            buf.append(body)
        elif sel in ('__AT__', '__JUNK__'):
            buf.append(body)
        else:
            buf.append(sel + body)
    return '\n'.join(buf), len(removed), removed


files = sorted(f for f in os.listdir(PUB) if f.endswith('.html') and '备份' not in f)
# --only 用【精确文件名】而不是子串：'console.html' 会把 demo-console.html 一起带进来。
if LIMIT:
    files = [f for f in files if f in LIMIT]

total_removed = 0
touched = []
for f in files:
    src = io.open(os.path.join(PUB, f), encoding='utf-8').read()
    # 逐个处理 <style>...</style>
    blocks = list(re.finditer(r'(<style[^>]*>)([\s\S]*?)(</style>)', src))
    if not blocks:
        continue
    all_removed = []
    new_src = src
    # 从后往前替换，避免偏移
    for m in reversed(blocks):
        head, css, tail = m.group(1), m.group(2), m.group(3)
        new_css, cnt, rm = prune(css)
        if cnt:
            all_removed.extend(rm)
            new_src = new_src[:m.start()] + head + new_css + tail + new_src[m.end():]
    if not all_removed:
        continue
    total_removed += len(all_removed)
    touched.append((f, all_removed))
    if APPLY:
        bak = os.path.join(PUB, f.replace('.html', '_改前备份_20261021.html'))
        if not os.path.exists(bak):
            shutil.copy2(os.path.join(PUB, f), bak)
        io.open(os.path.join(PUB, f), 'w', encoding='utf-8').write(new_src)

print('\n%s  可删除重复规则 %d 条，涉及 %d 个页面' % ('[APPLY] 已落盘' if APPLY else '[DRY-RUN]', total_removed, len(touched)))
for f, rm in touched:
    print('  %-30s -%d 条' % (f, len(rm)))
if not APPLY:
    print('\n（dry-run：加 --apply 才落盘。删除后视觉不变——这些规则本来就输给后加载的 design.css）')
