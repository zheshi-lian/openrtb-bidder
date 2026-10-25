#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
把面向用户的「开发者注册」文案统一改成「开发者入驻」（2026-10-21 走查反馈）。

口径：开发者是「接入 + 开通变现能力」，与广告主「注册开户」不是同一个动作；
      行业说法（AppLovin / 穿山甲 / 汇量）也是 Onboarding / 入驻，不是 register。

规则：
  1) 只改 public/ 下的活跃文件（含 .html / .js / .txt），跳过 *_改前备份_* 历史快照；
  2) 只替换「开发者注册」这一短语，不动「广告主注册」；
  3) 默认 dry-run，加 --apply 才落盘。
"""
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public')
APPLY = '--apply' in sys.argv
TARGET = '开发者注册'
REPL = '开发者入驻'
EXTS = ('.html', '.js', '.txt', '.md')

changed = []
for name in sorted(os.listdir(ROOT)):
    p = os.path.join(ROOT, name)
    if not os.path.isfile(p):
        continue
    if not name.endswith(EXTS):
        continue
    if '改前备份' in name:
        continue
    try:
        src = open(p, encoding='utf-8').read()
    except Exception:
        continue
    if TARGET not in src:
        continue
    out = src.replace(TARGET, REPL)
    changed.append((name, src.count(TARGET)))
    if APPLY:
        open(p, 'w', encoding='utf-8', newline='').write(out)

print(('[APPLY] ' if APPLY else '[DRY-RUN] ') + '命中 %d 个文件' % len(changed))
for n, c in changed:
    print('  %-40s %d 处' % (n, c))
if not APPLY and changed:
    print('\n加 --apply 落盘')
