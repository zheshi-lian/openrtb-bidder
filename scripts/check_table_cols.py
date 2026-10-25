# -*- coding: utf-8 -*-
"""
check_table_cols.py —— 静态表格列数一致性体检（只报告，不改文件）

用户报"account.html 表格格式错乱"的直接原因之一：表头 10 列、失败占位行 colspan=9，
少一格时整行会塌向左侧。这类"静态就能查出来"的错列不该靠肉眼找。

范围：public/*.html（跳过备份）里【静态写在 HTML 中】的 <table>；
      JS 拼出来的行（innerHTML）不计（无法静态判定，另行人工看）。
输出：表头列数 vs 每个 tr 的实际列数（colspan 按数值累加）。
"""
import glob
import io
import os
import re

TD = re.compile(r'<t([hd])([^>]*)>', re.I)
COLSPAN = re.compile(r'colspan\s*=\s*["\']?(\d+)', re.I)


def cols_of(row_html):
    n = 0
    for m in TD.finditer(row_html):
        cs = COLSPAN.search(m.group(2) or '')
        n += int(cs.group(1)) if cs else 1
    return n


def check(path):
    s = io.open(path, encoding='utf-8', errors='ignore').read()
    problems = []
    for t in re.finditer(r'<table\b[\s\S]*?</table\s*>', s, re.I):
        html = t.group(0)
        if '<%' in html:
            continue
        first_row = re.search(r'<tr\b[\s\S]*?</tr\s*>', html, re.I)
        if not first_row:
            continue
        head = cols_of(first_row.group(0))
        if head == 0:
            continue
        line = s[:t.start()].count('\n') + 1
        for r in re.finditer(r'<tr\b[\s\S]*?</tr\s*>', html, re.I):
            row = r.group(0)
            if '${' in row or '+ ' in row or "'+" in row:
                continue  # 动态拼接行跳过
            c = cols_of(row)
            if c and c != head:
                problems.append((line, head, c, row[:90].replace('\n', ' ')))
    return problems


def main():
    total = 0
    for p in sorted(glob.glob('public/*.html')):
        if '备份' in p or '_tmp' in p:
            continue
        probs = check(p)
        if probs:
            total += len(probs)
            print('== %s' % os.path.basename(p))
            for line, head, c, snippet in probs[:8]:
                print('   行 %-5d 表头 %d 列 / 本行 %d 列  %s' % (line, head, c, snippet))
    print('\n列数不一致行数：%d' % total)


if __name__ == '__main__':
    main()
