# -*- coding: utf-8 -*-
"""
统一运营后台各页的【页面标题 = 三级目录 pill 名】。

为什么必须一致（第一性原理）：
  三级目录里的 pill 是用户"记住的入口名"。点进去页面标题却是另一个词
  （比如 pill 叫「引擎能力」、页面写着「高级能力台」），用户第一反应是
  "我是不是点错了"，然后退回去重找一遍 —— 这是信息架构最典型的失效。
  sitemap.js 是导航唯一真源，所以这里的做法是【让页面去对齐 pill】，而不是反过来。

本脚本只改 <title> 与 <header> 里的 <b> 主标题，不动页面任何业务逻辑。
改前自动备份到 <name>_改前备份_20261020.html。
"""
import io, os, shutil

PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')

# 文件 → (新 title, 新 <b> 主标题, 新的 header 说明)
# 新标题取 sitemap.js 里对应的 pill 名，一个字都不要变。
TARGETS = {
    'console.html': (
        '总览 · 平台运营',
        '总览',
        '平台经营对象：KPI、广告主与计划、媒体方、激励审计。账号管理在「客户与服务」，情报与实验在「研究台」。'),
    'dashboard.html': (
        '实时大盘 · 平台运营',
        '实时大盘',
        '平台侧实时指标（广告主 / 媒体 / 竞价），与「总览」同源，只是更实时。'),
    'ops_console.html': (
        '信任与合规 · 平台运营',
        '信任与合规',
        '审计日志、管理员邀请码、2FA 与强口令、作用域隔离、充值订单核验、ads.txt —— 仅管理员可见。'),
    'contracts.html': (
        '合同与电子签 · 平台运营',
        '合同与电子签',
        '运营维护模板（广告主服务协议 / 开发者分成协议 / 发票），生成合同后由对方一键电子签（记录签署人与 HMAC 签名，可验真）。'),
    'strategy.html': (
        '投放策略 · 平台运营',
        '投放策略',
        '需求源排序与底价、A/B 实验、品牌安全黑名单。改动立即作用于竞价链路（后端强制执行，不是仅前端展示）。'),
    'advanced.html': (
        '引擎能力 · 平台运营',
        '引擎能力',
        '引擎自带能力的清单与联调入口：品牌安全、投放节奏、身份图谱、MMP 归因、增量实验、模型平台、竞价工程。'),
}

changed, skipped, failed = [], [], []

for name, (title, b, hint) in TARGETS.items():
    p = os.path.join(PUB, name)
    if not os.path.exists(p):
        failed.append((name, '文件不存在'))
        continue
    src = io.open(p, encoding='utf-8').read()
    acts = []

    # ① <title>
    i = src.find('<title>')
    j = src.find('</title>', i)
    if i < 0 or j < 0:
        failed.append((name, '找不到 <title>'))
        continue
    old_title = src[i + 7:j]
    if old_title != title:
        src = src[:i + 7] + title + src[j:]
        acts.append('title: %s -> %s' % (old_title, title))

    # ② <header> 里的 <b> 主标题：只改第一个 header 块里的第一个 <b>
    h = src.find('<header>')
    he = src.find('</header>', h)
    if h < 0 or he < 0:
        failed.append((name, '找不到 <header>'))
        continue
    block = src[h:he]
    bi = block.find('<b>')
    bj = block.find('</b>', bi)
    if bi < 0 or bj < 0:
        failed.append((name, 'header 里找不到 <b> 主标题'))
        continue
    old_b = block[bi + 3:bj]
    if old_b != b:
        block = block[:bi + 3] + b + block[bj:]
        acts.append('主标题: %s -> %s' % (old_b, b))
    src = src[:h] + block + src[he:]

    # ③ header 说明：把 header 里第一个 <span class="hint"> 的文案换掉（保留后续带 id 的 hint）
    h = src.find('<header>')
    he = src.find('</header>', h)
    block = src[h:he]
    si = block.find('<span class="hint">')
    if si >= 0:
        sj = block.find('</span>', si)
        old_hint = block[si + len('<span class="hint">'):sj]
        if old_hint != hint:
            block = block[:si] + '<span class="hint">' + hint + block[sj:]
            acts.append('副标题已更新')
        src = src[:h] + block + src[he:]

    if not acts:
        skipped.append(name)
        continue

    bak = os.path.join(PUB, name.replace('.html', '_改前备份_20261020.html'))
    if not os.path.exists(bak):
        shutil.copy2(p, bak)
    io.open(p, 'w', encoding='utf-8').write(src)
    changed.append((name, acts))

for n, a in changed:
    print('改写 %s' % n)
    for x in a:
        print('     - ' + x)
if skipped:
    print('\n已是目标文案、跳过: %s' % ', '.join(skipped))
if failed:
    print('\n失败:')
    for f, why in failed:
        print('   ! %s (%s)' % (f, why))
print('\n完成')
