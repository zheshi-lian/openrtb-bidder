# -*- coding: utf-8 -*-
"""
add_design_system.py —— 把漏网的页面并入全站统一设计系统

背景（2026-10-22 走查）：全站 83 个页面里有 13 个没引 /design.css，
它们自己写了一套 .wrap/.card/表格样式 —— 容器宽度、表格裁切、按钮外观各自为政，
这正是"点不同页面格式不一样"的最后一块来源。

处理分两类（风险分级，不搞一刀切）：
  A. 文档型页面（compliance/help/member-accept/openapi/privacy/status/terms）
     —— 结构就是 .wrap + .card + 表格，直接接 design.css，与全站同一套令牌。
  B. 演示型页面（ai-app-demo / reward-demo / demo-console）
     —— 有各自的完整 UI 设计，不接管视觉；只补一条 .tablewrap 横滚规则，
        避免刚包裹的表格在窄容器里溢出到页面外。

用法：python scripts/add_design_system.py [--apply]
"""
import io
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public')
APPLY = '--apply' in sys.argv

DOC_PAGES = ['compliance.html', 'help.html', 'member-accept.html', 'openapi.html',
             'privacy.html', 'status.html', 'terms.html']
DEMO_PAGES = ['ai-app-demo.html', 'reward-demo.html', 'demo-console.html']

LINK = '<link rel="stylesheet" href="/design.css">'
MINI = ('<style>/* 表格横向滚动：宽表不再溢出到页面外（本页视觉自管，仅补这一条） */\n'
        '.tablewrap{overflow-x:auto;-webkit-overflow-scrolling:touch}\n'
        '.tablewrap>table{width:100%;min-width:max-content}</style>')


def insert_before_head_end(s, block):
    i = s.lower().rfind('</head>')
    if i < 0:
        return None
    return s[:i] + block + s[i:]


def main():
    for name in DOC_PAGES:
        p = os.path.join(ROOT, name)
        s = io.open(p, encoding='utf-8', errors='ignore').read()
        if 'design.css' in s:
            print('SKIP %-24s 已接入' % name)
            continue
        new = insert_before_head_end(s, LINK)
        if new is None:
            print('SKIP %-24s 没有 </head>' % name)
            continue
        print('%-24s + design.css' % name)
        if APPLY:
            with io.open(p, 'w', encoding='utf-8') as f:
                f.write(new)

    for name in DEMO_PAGES:
        p = os.path.join(ROOT, name)
        s = io.open(p, encoding='utf-8', errors='ignore').read()
        if '.tablewrap{overflow-x:auto' in s.replace(' ', ''):
            print('SKIP %-24s 已有 tablewrap 规则' % name)
            continue
        new = insert_before_head_end(s, MINI)
        if new is None:
            print('SKIP %-24s 没有 </head>' % name)
            continue
        print('%-24s + tablewrap 横滚' % name)
        if APPLY:
            with io.open(p, 'w', encoding='utf-8') as f:
                f.write(new)

    print('\n%s' % ('已落盘' if APPLY else 'dry-run（未改文件）'))


if __name__ == '__main__':
    main()
