# -*- coding: utf-8 -*-
"""
split_attribution_console.py —— 把归因/SKAN/增量/身份控制台域（18 条路由）从 server.js 拆到
routes_attribution_console.js。

用法：python scripts/split_attribution_console.py           # dry-run（只打印将要删除的行段）
      python scripts/split_attribution_console.py --apply    # 落盘

纪律（与上一轮拆分的教训一致）：
  · 按【内容标记】定位，不靠行号硬删：拆完行号会变，硬编码行号第二次跑必错。
  · 删除前先断言边界行的实际内容，不匹配就中止（宁可不拆，不能拆坏）。
  · 挂载点放在被删块的原位置，保证 Express 路由注册顺序不变。
"""
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'server.js')

APPLY = '--apply' in sys.argv


def read_lines():
    with io.open(SRC, 'r', encoding='utf-8') as f:
        return f.read().split('\n')


def find_block(lines, start_marker, end_marker, label):
    """按内容标记定位一个连续块，返回 (start_idx, end_idx) 左闭右闭。"""
    si = None
    for i, l in enumerate(lines):
        if l.startswith(start_marker):
            si = i
            break
    if si is None:
        raise SystemExit('[abort] %s: 找不到起始标记 %r' % (label, start_marker))
    ei = None
    for j in range(si, len(lines)):
        if lines[j].startswith(end_marker):
            ei = j
            break
    if ei is None:
        raise SystemExit('[abort] %s: 找不到结束标记 %r' % (label, end_marker))
    return si, ei


def main():
    lines = read_lines()
    print('server.js 当前行数: %d' % len(lines))

    # 块 A：/api/attribution/skan/postback（6809 起，到 Waterfall 段注释前）
    a0, a1 = find_block(
        lines,
        '// ── SKAN 回传入账端点',
        '// ===== ② Waterfall',
        '块A skan-postback',
    )
    # 块 B：attribution config / skan / incrementality / identity（7223 起，到信任层段前）
    b0, b1 = find_block(
        lines,
        "app.get('/api/attribution/config'",
        '// ===== 信任层：ads.txt',
        '块B attribution-console',
    )
    print('块A: %d..%d (%d 行)' % (a0 + 1, a1, a1 - a0))
    print('块B: %d..%d (%d 行)' % (b0 + 1, b1, b1 - b0))
    # 边界断言：块 B 的末行必须是身份总览路由的收尾
    tail = [l for l in lines[b1 - 4:b1] if l.strip()]
    if not any('/api/publisher/identity/overview' in l for l in lines[max(0, b1 - 40):b1]):
        raise SystemExit('[abort] 块B 末段里没有 /api/publisher/identity/overview，位置可能漂移')

    MOUNT = [
        '// ===== 归因 / SKAN / 增量度量 / 身份图谱控制台域（2026-10-25 拆出 → routes_attribution_console.js，18 条路由）=====',
        "require('./routes_attribution_console').mount({ app, pool, security, attribution, identity,",
        '  publisherOrApiKey, ATTR_DEFAULT, ensureAttribCfgTable, getAttribCfg,',
        '  // attribCfgCache 是 server.js 的模块级可变状态：改配置后必须失效它，',
        '  // 跨文件无法直接赋值，故以回调形式交给模块调用。',
        '  invalidateAttribCfg: () => { attribCfgCache = { ts: 0, map: {} }; } });',
        '',
    ]

    out = []
    out.extend(lines[:a0])                 # 块 A 之前
    out.extend(lines[a1:b0])               # 块 A 与块 B 之间
    out.extend(MOUNT)                      # 挂载点放在块 B 原位置
    out.extend(lines[b1:])                 # 块 B 之后

    print('拆后行数: %d（-%d）' % (len(out), len(lines) - len(out)))
    if not APPLY:
        print('\n[dry-run] 未落盘。确认无误后加 --apply')
        return
    with io.open(SRC, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(out))
    print('[apply] 已落盘')


if __name__ == '__main__':
    main()
