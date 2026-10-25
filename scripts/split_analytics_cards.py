# -*- coding: utf-8 -*-
"""把报表卡片从 analytics.html 迁移出去后的收尾：
  ① 删除已迁到 adv-report.html 的两个卡片（card-perf / card-camps）
  ② 给 loadDelivery() 里的 campTbl 加空值保护

为什么必须加保护：
  loadDelivery() 原本同时负责"投放监控 + 检查清单 + 计划明细"三件事。
  卡片删掉后 document.querySelector('#campTbl tbody') 返回 null，
  紧接着 campTbl.innerHTML='' 会抛 TypeError，
  导致【同一个函数里的投放监控与检查清单也一起不刷新】——
  删卡片本意是让看板更清爽，结果会把看板剩下的功能搞坏。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, 'public', 'analytics.html')

src = open(P, encoding='utf-8').read()
orig = src

# ① 删除两个卡片块（连同其上方的注释行）
for card in ('card-perf', 'card-camps'):
    # 先吃掉紧邻其上的注释行（形如  <!-- ② xxx -->）
    # 注释行是可选的：card-perf 上方有注释，card-camps 没有，写成必选会漏删后者
    pat = re.compile(
        r'(?:[ \t]*<!--[^\n]*-->\n)?'                 # 可选的前置注释行
        r'[ \t]*<div class="panel"[^>]*id="%s"[\s\S]*?\n[ \t]*</div>\n' % card,
        re.M)
    src = pat.sub('', src)

# ② 给 campTbl 加空值保护
OLD = """    const campTbl = document.querySelector('#campTbl tbody');
    campTbl.innerHTML = '';"""
NEW = """    // 计划明细卡片已迁到独立的「报表」页（/adv-report.html）。
    // 这里必须判空：卡片不在本页时 querySelector 返回 null，
    // 直接 .innerHTML 会抛错并中断本函数，导致投放监控与检查清单也一起不刷新。
    const campTbl = document.querySelector('#campTbl tbody');
    if (!campTbl) return;
    campTbl.innerHTML = '';"""
if OLD in src:
    src = src.replace(OLD, NEW, 1)

# 同步处理末尾的"暂无计划"分支（它同样依赖 campTbl，但在 return 之后不会到达，无需改）

if src == orig:
    print('未发生改动，请检查匹配规则')
    raise SystemExit(1)

open(P, 'w', encoding='utf-8', newline='').write(src)

for card in ('card-perf', 'card-camps'):
    print('%s 已从 analytics.html 移除: %s' % (card, ('id="%s"' % card) not in src))
print('campTbl 空值保护已加入: %s' % ('if (!campTbl) return;' in src))
print('loadDelivery 仍存在: %s' % ('function loadDelivery' in src))
print('loadPerf 仍存在: %s' % ('function loadPerf' in src))
