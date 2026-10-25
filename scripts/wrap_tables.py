#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
wrap_tables.py —— 全站裸 <table> 统一包一层 <div class="tablewrap">

为什么必须做（2026-10-22 走查）：
  1) design.css 里 table 曾有 overflow:hidden —— 宽表（账号清单 10 列、竞价明细等）
     超出容器时【末列被表格自身边框裁掉】，用户看到的就是"表格内容被隐藏"。
  2) 表格被塞进 960px 容器里互相挤压换行，"格式错乱"。
  包一层 .tablewrap 后：表格宽度不够时【横向滚动】，内容永远完整可见。

用法：
  python scripts/wrap_tables.py            # dry-run，只报告
  python scripts/wrap_tables.py --apply    # 落盘（自动备份 *_改前备份_20261022.html）

规则：
  * 只处理 public/*.html，跳过文件名含「备份」的历史快照；
  * 用【嵌套计数】找 <table> 的配对 </table>，嵌套表不会被拆错；
  * 直接父级已经是 .tablewrap（或带 overflow-x）的跳过，不重复包裹；
  * 找不到配对 </table> 的（残缺 HTML）跳过并报告，绝不硬改。
"""
import io
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public')
APPLY = '--apply' in sys.argv
BAK = '_改前备份_20261022.html'

TABLE_OPEN = re.compile(r'<table\b', re.I)
TABLE_CLOSE = re.compile(r'</table\s*>', re.I)


def match_table_end(s, start):
    """从 start（<table 的位置）开始做嵌套计数，返回配对 </table> 的结束下标；找不到返回 -1。"""
    depth = 0
    pos = start
    while True:
        m_open = TABLE_OPEN.search(s, pos)
        m_close = TABLE_CLOSE.search(s, pos)
        if not m_close:
            return -1
        if m_open and m_open.start() < m_close.start():
            depth += 1
            pos = m_open.end()
            continue
        depth -= 1
        pos = m_close.end()
        if depth == 0:
            return m_close.end()


def already_wrapped(s, start):
    """table 的直接父级 div 是否已经是滚动容器。"""
    head = s[max(0, start - 4000):start]
    last_open = head.rfind('<div')
    last_close = head.rfind('</div>')
    if last_open < 0 or last_open < last_close:
        return False
    tag = head[last_open:last_open + 400]
    end = tag.find('>')
    if end < 0:
        return False
    return ('tablewrap' in tag[:end]) or ('overflow-x' in tag[:end])


def process(path):
    s = io.open(path, encoding='utf-8', errors='ignore').read()
    out = []
    pos = 0
    n = 0
    skipped = 0
    while True:
        m = TABLE_OPEN.search(s, pos)
        if not m:
            break
        start = m.start()
        end = match_table_end(s, start)
        if end < 0:
            skipped += 1
            pos = m.end()
            continue
        # ⚠ 必须先回填 [pos, start) 区间再判断：
        #   早期版本在"已包裹"分支直接 pos=end 跳出，跳过的那一段正文永远不会被 append，
        #   结果是把两个页面写成半截文件（改前备份可回滚）。
        out.append(s[pos:start])
        if already_wrapped(s, start):
            # 已在外层滚动容器里：原样保留整张表，不重复包裹
            out.append(s[start:end])
            pos = end
            continue
        out.append('<div class="tablewrap">')
        out.append(s[start:end])
        out.append('</div>')
        pos = end
        n += 1
    out.append(s[pos:])
    return ''.join(out), n, skipped


def main():
    total = 0
    files = 0
    for name in sorted(os.listdir(ROOT)):
        if not name.endswith('.html') or '备份' in name:
            continue
        path = os.path.join(ROOT, name)
        new, n, skipped = process(path)
        if n == 0:
            continue
        files += 1
        total += n
        print('%-34s %3d 表' % (name, n) + ('  (跳过 %d 个无闭合)' % skipped if skipped else ''))
        if APPLY:
            bak = path[:-5] + BAK
            if not os.path.exists(bak):
                with io.open(bak, 'w', encoding='utf-8') as f:
                    f.write(io.open(path, encoding='utf-8', errors='ignore').read())
            with io.open(path, 'w', encoding='utf-8') as f:
                f.write(new)
            # 落盘自检：写完后必须能读回同样长度，否则回滚并中止（绝不留下半截文件）
            back = io.open(path, encoding='utf-8', errors='ignore').read()
            if abs(len(back) - len(new)) > 2:
                with io.open(path, 'w', encoding='utf-8') as f:
                    f.write(io.open(bak, encoding='utf-8', errors='ignore').read())
                raise SystemExit('写入校验失败，已回滚：%s（%d -> %d）' % (name, len(new), len(back)))
    print('\n合计：%d 个文件 / %d 张表 —— %s' % (files, total, '已落盘' if APPLY else 'dry-run（未改文件）'))


if __name__ == '__main__':
    main()
