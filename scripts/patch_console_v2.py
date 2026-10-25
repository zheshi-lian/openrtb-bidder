# -*- coding: utf-8 -*-
"""
console.html 第二轮收口（配合 split_ops_console.py 的第一轮拆分）。

要解决的问题：
  ① 页内还有一排自己写的分区按钮 #console-tabs，与全站三级目录（domainnav）是
     【两套 pill、两种实现】。用户看到的后果就是"同一个页面有两排长得一样的按钮"，
     且页内那排不受 sitemap.js 管辖 → 加了页面忘了同步，又是一处漂移源。
     → 删掉自带那排，把 4 个分区登记进 sitemap 的 sections，由 domainnav 统一渲染。
       代价：每个分区容器必须带 .panel（domainnav 用 .closest('.panel') 识别），
       本页分区里已有 .box 自带卡片外观，所以 .panel 的卡片外观要整体去掉（.panel.secpanel）。

  ② 「账号管理（租户开通）」与 /account.html（账号与权限）是同一件事的两个入口，
     且 console 页内那套功能更少、却更显眼。→ 删掉页内的，统一走「客户与服务 › 账号与权限」。

  ③ 「怎么用这张台子」里还写着"开通账号、启停账号都在各自分区里"，分区删了就成了
     指向不存在东西的说明。→ 改写为明确的"什么在哪"指引。
"""
import io, os

PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')
SRC = os.path.join(PUB, 'console.html')

txt = io.open(SRC, encoding='utf-8').read()


def cut(start, end, label):
    """删掉从 start 标记 到 end 标记（不含 end）之间的内容"""
    global txt
    i = txt.find(start)
    assert i >= 0, '未找到起始标记[%s]：%s' % (label, start)
    j = txt.find(end, i + len(start))
    assert j > i, '未找到结束标记[%s]：%s' % (label, end)
    txt = txt[:i] + txt[j:]
    print('删除 %s' % label)


def rep(old, new, label):
    global txt
    assert old in txt, '未命中[%s]：%s' % (label, old[:60])
    txt = txt.replace(old, new, 1)
    print('改写 %s' % label)


# ── ① 分区容器：借 .panel 让 domainnav 接管，但去掉卡片外观 ──────────────
rep('  .sec{padding:0}\n  .sec-hide{display:none}\n',
    '  /* 分区容器：全站三级目录（domainnav）通过 .closest(\'.panel\') 识别页内分区，\n'
    '     所以这里必须带 .panel；但分区里已经有 .box 自带卡片外观，\n'
    '     于是用 .panel.secpanel（特异性 2 类 > design.css 的 .panel）把卡片外观整体去掉，只当容器。 */\n'
    '  .panel.secpanel{background:transparent;border:0;padding:0;box-shadow:none}\n'
    '  .panel.secpanel:hover{border-color:transparent;box-shadow:none}\n',
    '样式：新增 .secpanel')

# ── ② 删掉页面自带的分区按钮排 ──────────────────────────────────────────
cut('<!-- 分区导航：把', '<div id="sec-overview"', '自带分区按钮排')

# ── ③ 四个分区 → panel 容器（首项可见，其余初始隐藏）────────────────────
rep('<div id="sec-overview" class="sec">',
    '<div id="sec-overview" class="panel secpanel">', '分区容器 sec-overview')
for sid in ('sec-adv', 'sec-pub', 'sec-rw'):
    rep('<div id="%s" class="sec sec-hide">' % sid,
        '<div id="%s" class="panel secpanel" style="display:none">' % sid,
        '分区容器 %s' % sid)

# ── ④ 删掉「账号管理」分区（统一走 /account.html）───────────────────────
cut('<div id="sec-acc" class="sec sec-hide">', '<script>', '页内账号管理分区')

# ── ⑤ 删掉自带的分区切换 IIFE（改由 domainnav 接管）─────────────────────
cut('  // ===== 分区切换：默认只看概览', '  // 明细数据先落内存', '自带分区切换 JS')

# ── ⑥ 删掉账号相关的全部函数 ───────────────────────────────────────────
rep('var advRows = [], pubRows = [], accRows = [];', 'var advRows = [], pubRows = [];', '内存变量去掉 accRows')
cut('  function renderAcc() {', '  function load() {', 'renderAcc')
cut('  function registerAccount() {', '  // Fix-03：把对账告警', '账号相关函数')
rep('  load();\n  loadAccounts();\n', '  load();\n', '底部调用去掉 loadAccounts')

assert 'accRows' not in txt, 'accRows 残留'
assert 'loadAccounts' not in txt, 'loadAccounts 残留'
assert 'console-tabs' not in txt, 'console-tabs 残留'

# ── ⑦ 文案：说得清「什么在哪」───────────────────────────────────────────
rep('平台经营对象总览：KPI / 广告主与计划 / 媒体方 / 激励审计 / 账号。（情报与实验已拆到各自页面）',
    '平台经营对象总览：KPI、广告主与计划、媒体方、激励审计。账号管理在「客户与服务」，情报与实验在「研究台」。',
    '页头副标题')

old_guide = '''      ① <b>模式</b>：只有「平台运行模式」卡片能改投放是否真实扣费；切到生产会校验账本可信度（对账告警 > 0 会被拒绝）。<br>
      ② <b>看数</b>：概览只留 KPI；明细按上方分区切换，计划/媒体/账号都支持关键词筛选，不再一屏铺满。<br>　　情报类（App SDK 指纹 / 商店元数据 / 选量 / 跨端关联 / 数据资产）在 <a href="/ops-intel.html" style="color:#7fd1ff">情报台</a>；验证类（变现效率基准 / 意图推荐 / MVP 沙箱）在 <a href="/ops-lab.html" style="color:#7fd1ff">实验台</a>。<br>
      ③ <b>改数</b>：充值、开通账号、启停账号都在各自分区里；删除类操作都有二次确认。'''
assert old_guide in txt, '指引文案未命中'
rep(old_guide, '''      ① <b>模式</b>：只有「平台运行模式」卡片能改投放是否真实扣费；切到生产会校验账本可信度（对账告警 > 0 会被拒绝）。<br>
      ② <b>看数</b>：概览只留 KPI；广告主 / 媒体方的明细用上面的分区切，都支持关键词筛选，不再一屏铺满。<br>
      ③ <b>改数</b>：本页只做<b>充值</b>（计划表右侧）。开通账号 / 启用停用 / 改密码 / 删除 → <a href="/account.html" style="color:#7fd1ff">客户与服务 › 账号与权限</a>。<br>
      ④ <b>不在本页的</b>：情报类（App SDK 指纹 / 商店元数据 / 选量 / 跨端关联 / 数据资产）→ <a href="/ops-intel.html" style="color:#7fd1ff">研究台 › 情报台</a>；验证类（变现效率基准 / 意图推荐 / MVP 沙箱）→ <a href="/ops-lab.html" style="color:#7fd1ff">研究台 › 实验台</a>。''',
    '怎么用这张台子')

io.open(SRC, 'w', encoding='utf-8').write(txt)
print('\nconsole.html 收口完成，剩余 %d 行' % len(txt.split('\n')))
