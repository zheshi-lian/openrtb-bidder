# -*- coding: utf-8 -*-
r"""
AppLink 路演 PPT「核心要点化」改造脚本（v2）
源：AppLink_BP_改前备份.pptx（未改造版）  →  目标：AppLink — 下一代广告基础设施（商业计划书）.pptx

v2 相对 v1 的修正：
  1) 不再做无信息量的删减：品类×模型能力矩阵（P11）补全为 7 行 + 两条注脚；
     AI 结构性变化（P7）每条写清「来龙去脉 + 来源」；P3/P4/P12/P16 长句只做断句整理，不删逻辑。
  2) 修掉 P9 逻辑硬伤：去掉「身份通」，改为「身份 / 账本 / 权限三隔离」；
     新增「为什么不是既做矛又做盾」：不自营、不赚价差、同场同规则、数据只回流本主体。
  3) P3 亮点 2 讲清「双角色解决的是什么、不解决什么」；亮点 4 去掉 v6 版本号，改成能力结论。
  4) P4 用「ESMM 双塔（真实日志训练）」替代 v6；16 种 → 多种（可扩展）。
  5) 改标题：P13 去「轻资产」、P14 去「拼结构和信任」、P15 改中性表述。
"""
import copy
from lxml import etree
from pptx import Presentation
from pptx.util import Emu
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn

SRC = r'd:\训练数据\AppLink_BP_改前备份.pptx'
DST = r'd:\训练数据\AppLink — 下一代广告基础设施（商业计划书）.pptx'

WHITE, BLUE, AMBER, GRAY, SOFT, DIM = 'FFFFFF', '3B82F6', 'F59E0B', '94A3B8', 'CBD5E1', '64748B'
FONT = 'Noto Sans SC'

# ---------------- 底层工具 ----------------
def _default_run():
    xml = ('<a:r xmlns:a="%s"><a:rPr lang="zh-CN" sz="1200" b="0" i="0">'
           '<a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill>'
           '<a:latin typeface="%s"/><a:ea typeface="%s"/>'
           '<a:cs typeface="%s"/><a:sym typeface="%s"/></a:rPr>'
           '<a:t></a:t></a:r>' % ('http://schemas.openxmlformats.org/drawingml/2006/main', FONT, FONT, FONT, FONT))
    return etree.fromstring(xml)


def _default_para():
    xml = ('<a:p xmlns:a="%s"><a:pPr algn="l" marL="0" indent="0">'
           '<a:lnSpc><a:spcPct val="125000"/></a:lnSpc><a:defRPr/></a:pPr></a:p>'
           % 'http://schemas.openxmlformats.org/drawingml/2006/main')
    p = etree.fromstring(xml)
    p.append(_default_run())
    return p


def _set_rpr(r, size, color, bold):
    rPr = r.find(qn('a:rPr'))
    if rPr is None:
        return
    rPr.set('sz', str(int(round(size * 100))))
    rPr.set('b', '1' if bold else '0')
    for f in rPr.findall(qn('a:solidFill')):
        rPr.remove(f)
    sf = etree.SubElement(rPr, qn('a:solidFill'))
    rPr.insert(0, sf)
    clr = etree.SubElement(sf, qn('a:srgbClr'))
    clr.set('val', color)


def _make_para(tpl, segs, size, color, bold):
    if isinstance(segs, (str, tuple)):
        segs = [segs]
    p = copy.deepcopy(tpl)
    runs = p.findall(qn('a:r'))
    keep = runs[0]
    for r in runs[1:]:
        p.remove(r)
    prev = keep
    for i, seg in enumerate(segs):
        text = seg[0]
        c = seg[1] if len(seg) > 1 and seg[1] else color
        b = seg[2] if len(seg) > 2 and seg[2] is not None else bold
        r = keep if i == 0 else copy.deepcopy(keep)
        if i > 0:
            prev.addnext(r)
        prev = r
        _set_rpr(r, size, c, b)
        t = r.find(qn('a:t'))
        t.text = text
        t.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    return p


def set_lines(target, lines, size=13, color=SOFT, bold=False):
    """target: shape / cell / lxml 元素。lines: str 或 [[(text,color,bold),...], ...]"""
    if hasattr(target, 'text_frame'):
        target = target.text_frame
    el = getattr(target, '_element', target)
    if el.tag not in (qn('a:txBody'), qn('p:txBody')):
        tb = el.find(qn('p:txBody'))
        if tb is None:
            tb = el.find(qn('a:txBody'))
        if tb is not None:
            el = tb
    tpl = None
    for p in el.findall(qn('a:p')):
        if p.find(qn('a:r')) is not None:
            tpl = copy.deepcopy(p)
            break
    if tpl is None:
        tpl = _default_para()
    for p in list(el.findall(qn('a:p'))):
        el.remove(p)
    if isinstance(lines, str):
        lines = [lines]
    for line in lines:
        if isinstance(line, str):
            line = [(line, None, None)]
        segs = line if isinstance(line, (list, tuple)) else [(str(line), None, None)]
        el.append(_make_para(tpl, segs, size, color, bold))


def move(el, x=None, y=None, w=None, h=None):
    el = getattr(el, '_element', el)
    xfrm = el.find(qn('p:spPr') + '/' + qn('a:xfrm'))
    if xfrm is None:
        xfrm = el.find('.//' + qn('a:xfrm'))
    if xfrm is None:
        return
    off, ext = xfrm.find(qn('a:off')), xfrm.find(qn('a:ext'))
    if x is not None:
        off.set('x', str(int(x)))
    if y is not None:
        off.set('y', str(int(y)))
    if w is not None:
        ext.set('cx', str(int(w)))
    if h is not None:
        ext.set('cy', str(int(h)))


def clone(slide, src, tag='c'):
    spTree = slide.shapes._spTree
    el = copy.deepcopy(getattr(src, '_element', src))
    spTree.append(el)
    ids = [int(e.get('id')) for e in spTree.iter(qn('p:cNvPr')) if e.get('id')]
    cnv = el.find('.//' + qn('p:cNvPr'))
    cnv.set('id', str(max(ids) + 1))
    cnv.set('name', (cnv.get('name') or 'Shape') + tag)
    return el


def add_row(table):
    tbl = table._tbl
    trs = tbl.findall(qn('a:tr'))
    new = copy.deepcopy(trs[-1])
    trs[-1].addnext(new)
    return new


def set_row_h(table, h):
    for tr in table._tbl.findall(qn('a:tr')):
        tr.set('h', str(int(h)))


def by_name(slide, name):
    for sh in slide.shapes:
        if sh.name == name:
            return sh
    raise KeyError(name)


def tb(slide, x, y, w, h, lines, size=13, color=SOFT, bold=False):
    sh = slide.shapes.add_textbox(Emu(int(x)), Emu(int(y)), Emu(int(w)), Emu(int(h)))
    sh.text_frame.word_wrap = True
    set_lines(sh, lines, size, color, bold)
    return sh


def new_slide(section, title, title_size=30):
    s = prs.slides.add_slide(prs.slide_layouts[6])          # BLANK
    s.background.fill.solid()
    s.background.fill.fore_color.rgb = RGBColor(0x0F, 0x17, 0x2A)
    bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(1016000), Emu(1898650), Emu(10160000), Emu(12700))
    bar.fill.solid()
    bar.fill.fore_color.rgb = RGBColor(0x1E, 0x29, 0x3B)
    bar.line.fill.background()
    tb(s, 1016000, 635000, 5080000, 381000, section, 14, BLUE)
    tb(s, 1016000, 1016000, 10160000, 635000, title, title_size, WHITE, True)
    return s


def reorder(order_idx):
    lst = prs.slides._sldIdLst
    els = list(lst)
    picked = [els[i] for i in order_idx]
    for e in els:
        lst.remove(e)
    for e in picked:
        lst.append(e)


prs = Presentation(SRC)
S = {i: s for i, s in enumerate(prs.slides, 1)}

# ================= P2 目录 =================
set_lines(by_name(S[2], 'AutoShape 14'), '一个账户 × 四个入口，能力边界清晰', 12, GRAY)
set_lines(by_name(S[2], 'AutoShape 21'), '不正面竞争，只切巨头结构缺口', 12, GRAY)

# ================= P3 五个投资亮点 =================
set_lines(by_name(S[3], 'AutoShape 7'),
          'AppLovin 2025 财年营收 54.81 亿美元、净利 33.34 亿（净利率 61%），营收 +70%、净利 +111%：'
          '我们走的是同一条「撮合 + 模型」的路，但站在中立第三方的位置，只切它结构上不做的部分。', 12, GRAY)
move(by_name(S[3], 'AutoShape 7'), h=800000)
set_lines(by_name(S[3], 'AutoShape 10'),
          '双角色解决的是「供需同源」：1 个接入者 = 1 份供给 + 1 份需求，配互补互换与收益 1:1.2 转额度，'
          '零现金先让网络转起来；但它不解决「有没有真实付费广告主」——所以止损线写死：'
          '3 个月内至少 1 家真钱跑通竞价 → 扣费 → 归因 → 结算 → 对账全链路。', 12, GRAY)
move(by_name(S[3], 'AutoShape 10'), h=800000)
set_lines(by_name(S[3], 'AutoShape 14'),
          'OpenRTB 2.6、二价清算、eCPM′、9 层闭环均以代码存在，可当场跑：'
          '本地压测 p99 30.3ms，公网 HTTPS 端到端 p50 515ms（两个口径都给，不挑对自己有利的那个）。', 12, GRAY)
move(by_name(S[3], 'AutoShape 14'), h=800000)
set_lines(by_name(S[3], 'AutoShape 16'), '模型可审计，提升路径明确', 16, WHITE, True)
set_lines(by_name(S[3], 'AutoShape 17'),
          '生产模型是自有真实日志训练的 ESMM 双塔（CTR + CVR 联合预估），'
          '预估能力已逼近该数据的理论上限（约 99% / 97%）：继续提升只能靠新特征（AI 交互），'
          '不靠换数据集、也不靠加塔——这是技术路线，不是版本号。', 12, GRAY)
move(by_name(S[3], 'AutoShape 17'), h=800000)
set_lines(by_name(S[3], 'AutoShape 20'),
          '效果可证明，而非单方报表', 16, WHITE, True)
set_lines(by_name(S[3], 'AutoShape 21'),
          'holdout / ghost ads / geo-lift 三类增量实验 + S2S HMAC 双端账本逐笔对账；'
          '下一代形态已写进公式——eCPM′ 含 UX_cost，打扰用户的广告在排序里被扣钱。', 12, GRAY)
move(by_name(S[3], 'AutoShape 21'), h=800000)

# ================= P4 引擎已跑通 =================
set_lines(by_name(S[4], 'AutoShape 7'), '多种', 36, BLUE, True)   # 原「16种」，数量会变，改为可扩展表述
set_lines(by_name(S[4], 'AutoShape 8'), '广告形态（通用形态 + AI 原生，可持续扩展）', 12, GRAY)
set_lines(by_name(S[4], 'AutoShape 9'), 'ESMM', 36, BLUE, True)
set_lines(by_name(S[4], 'AutoShape 10'), '双塔模型（CTR + CVR 联合预估），自有真实日志训练', 12, GRAY)
set_lines(by_name(S[4], 'AutoShape 15'), [
    '注册广告主 / 开发者账号（实测 3.0s / 0.9s）',
    '/openrtb2/bid 返回真实出价与二价回传',
    '广告主基准看板：大盘 vs 自身',
    '分品类三层评分（9 个品类）',
], 13, SOFT)
set_lines(by_name(S[4], 'AutoShape 16'), [
    '情报工具查任意包名（Duolingo：413 条授权）',
    '双端账本逐笔对账 + 增量报告模板',
    '实时意图（秒级过期）+ 授权 OneID',
    'iOS / Android / Unity / Flutter / Web SDK 全栈',
], 13, SOFT)

# ================= P5 价值主张：按品类兑现 =================
set_lines(by_name(S[5], 'AutoShape 3'),
          '广告3.0：不是"更准地打扰"，而是在被需要的时刻抵达', 32, WHITE, True)
set_lines(by_name(S[5], 'AutoShape 6'), [
    '在不被需要的时刻出现，用频次换注意',
    '代价：打扰感强，边际收益归零，合规风险最高',
], 13, GRAY)
set_lines(by_name(S[5], 'AutoShape 8'), [
    '用长期画像猜"谁可能被说服"',
    '代价：依赖跨 App 追踪，ATT / PIPL 下越来越难',
], 13, GRAY)
set_lines(by_name(S[5], 'AutoShape 11'), [
    '理解"此刻正在发生什么"，在需要时出现',
    '需要实时理解能力 + 不留存设计',
], 13, SOFT)
set_lines(by_name(S[5], 'AutoShape 13'),
          '核心区别：理解是为了此刻的抵达，而不是为了永久的监视', 16, WHITE, True)
set_lines(by_name(S[5], 'AutoShape 14'), [
    [('AI 工具 · 不打断任务', AMBER, True)],
    '生成中只给提示，任务完成后才推荐',
], 13, GRAY)
set_lines(by_name(S[5], 'AutoShape 15'), [
    [('游戏 · 用户主动选择', AMBER, True)],
    '激励视频本就是 3.0 形态：不打扰与变现不冲突，我们让这一刻更值钱',
], 13, SOFT)
set_lines(by_name(S[5], 'AutoShape 16'), [
    [('内容 / 媒体 · 原生融合', AMBER, True)],
    '不伤害留存的前提下提升 eCPM',
], 13, GRAY)

# ================= P6 eCPM' 公式（去掉版本号） =================
set_lines(by_name(S[6], 'AutoShape 10'), [
    '· Bid × pCTR × pCVR（ESMM 双塔，自有真实日志训练）',
    '· Q 质量度',
    '· UX_cost（按垂类放大：AI 应用 ×1.3、金融 ×1.5）',
], 12, SOFT)

# ================= P7 AI 四个结构性变化（写清来龙去脉 + 来源） =================
set_lines(by_name(S[7], 'AutoShape 3'),
          'AI 带来四个结构性变化，广告 3.0 的窗口已经打开', 32, WHITE, True)

items = [
    ('①', '界面在消失：入口从"页面"变成"对话框"',
     '来龙去脉：先有搜索框才有搜索广告，先有信息流才有信息流广告——广告位一直由页面形态决定。'
     '现在入口变成对话：用户"问"而不是"搜"，答案里直接带商品与广告。'
     'ChatGPT 周活已达约 10 亿量级，OpenAI 已在 40+ 国家上线广告（按 CPM / CPC 售卖）。'
     '→ 广告第一次长在答案里，而不是长在页面上。'),
    ('②', '决策被代理：广告必须能被机器读懂',
     '来龙去脉：过去比价、挑选、下单由人完成，广告只要说服人；现在 Agent 替用户比价、下单，'
     '商品信息看不懂、不敢信，连候选集都进不去。'
     '→ 广告必须结构化、可验证、可机器比较：这不再是优化项，而是入场券。'),
    ('③', '创意在泛滥：壁垒从创意转移到排序与信任',
     '来龙去脉：过去创意稀缺（设计、拍摄成本高），谁有好素材谁赢；'
     'Meta Muse / Advantage+ 已能自动生成创意，约 900 万企业在使用 AI 创作工具。'
     '→ 创意供给趋于无限，稀缺的变成"在正确的时刻选中正确的素材"的排序能力，'
     '以及"这个数是不是真的"的信任能力。'),
    ('④', '需求侧已经付费：钱却被平台自营赚走',
     '来龙去脉：新广告位上线不到 200 天跑到约 10 亿美元年化 run-rate，'
     '说明广告主已经愿意为"AI 场景里的注意力"付钱；'
     '但这笔钱 100% 由平台自己赚走，第三方拿不到中立的分发、度量与结算。'
     '→ 需求已被验证，缺位的是中立基础设施——这就是我们的位置。'),
]
slots = [('AutoShape 5', 'AutoShape 6', 'AutoShape 7'),
         ('AutoShape 9', 'AutoShape 10', 'AutoShape 11'),
         ('AutoShape 13', 'AutoShape 14', 'AutoShape 15')]
base_y, step = 1950000, 1160000
for i, (mk, tt, ds) in enumerate(items):
    if i < 3:
        m, t, d = (by_name(S[7], n) for n in slots[i])
    else:
        src = (by_name(S[7], n) for n in slots[2])
        m = clone(S[7], next(src), 'd')
        t = clone(S[7], next(src), 'd')
        d = clone(S[7], next(src), 'd')
    y = base_y + i * step
    move(m, x=1016000, y=y, w=508000, h=381000)
    move(t, x=1651000, y=y, w=9525000, h=381000)
    move(d, x=1651000, y=y + 380000, w=9525000, h=620000)
    set_lines(m, mk, 20, AMBER, True)
    set_lines(t, tt, 19, WHITE, True)
    set_lines(d, ds, 12, GRAY)

move(by_name(S[7], 'Connector 8'), y=3020000)
move(by_name(S[7], 'Connector 12'), y=4180000)
move(clone(S[7], by_name(S[7], 'Connector 12'), 'd'), y=5340000)
foot = clone(S[7], by_name(S[7], 'AutoShape 15'), 'f')
move(foot, x=1016000, y=6480000, w=10160000, h=280000)
set_lines(foot, '来源：OpenAI、Meta 公开信息与行业媒体报道，均为二手信息，路演前须以官方公告复核。', 10, DIM)

# ================= P9 一个账户 × 四个模块（隔离 + 矛与盾） =================
set_lines(by_name(S[9], 'AutoShape 3'),
          '一个账户 × 四个模块：同一套竞价引擎的四个入口', 30, WHITE, True)
set_lines(by_name(S[9], 'AutoShape 5'),
          '同一主体可同时持有媒体与广告主两个角色；但身份、账本、权限三隔离——'
          '媒体侧看不到广告主的出价 / 素材 / 转化数据，广告主侧看不到媒体底价 / 填充率 / 其他买方出价；'
          '变现收益只能"转"为投放额度（1:1.2，单向、两条流水可查），不是资金混池。', 13, GRAY)
move(by_name(S[9], 'AutoShape 5'), y=2200000, h=620000)

mods = [
    ('AutoShape 7', 'AutoShape 8', 'A · Launchpad｜获客', [
        '获客杠杆 · 出海验证场',
        '填 App 链接 → AI 生成素材 → 推荐市场 → 7 天跑完',
        '输出：分市场 CTR / CPI / 次留 + 结论',
        '定价：¥2000 起',
    ]),
    ('AutoShape 9', 'AutoShape 10', 'B · 互推网络｜留存', [
        '留存杠杆 · 三种关系分开讲',
        '① 同主体双角色：收益转额度',
        '② 异主体互补：互换流量',
        '③ 多 App 矩阵：自有互推',
    ]),
    ('AutoShape 11', 'AutoShape 12', "C · eCPM' 引擎｜效率", [
        '效率杠杆 · 交付引擎',
        'Bid × pCTR × pCVR × Q × D × C − UX_cost',
        'oCPI 超目标成本 20% 赔付',
        'ESMM 双塔已上线（自有真实日志训练）',
    ]),
    ('AutoShape 13', 'AutoShape 14', 'D · 意图与隐私｜信任', [
        '信任杠杆 · 实时意图 + 授权 OneID',
        '请求当下推理，秒级过期',
        '端侧 / 边缘推理，原文不出设备',
        '不监听麦克风、不扫应用列表',
    ]),
]
for tname, bname, title, body in mods:
    set_lines(by_name(S[9], tname), title, 13, BLUE, True)
    move(by_name(S[9], tname), y=3050000, h=381000)
    set_lines(by_name(S[9], bname), body, 12, SOFT)
    move(by_name(S[9], bname), y=3450000, h=1600000)

move(by_name(S[9], 'Connector 6'), y=2960000)
move(by_name(S[9], 'Connector 15'), y=5100000)

head = clone(S[9], by_name(S[9], 'AutoShape 5'), 'h')
move(head, x=1016000, y=5180000, w=10160000, h=330000)
set_lines(head, '为什么不是「既做矛又做盾」', 14, AMBER, True)
body = clone(S[9], by_name(S[9], 'AutoShape 8'), 'b')
move(body, x=1016000, y=5510000, w=10160000, h=950000)
set_lines(body, [
    [('① 平台不自营：', WHITE, True),
     ('不持有流量、不持有预算，收入只来自固定比例交易抽成，不赚买卖价差——没有"低买高卖"的动机。', SOFT, False)],
    [('② 同场同规则：', WHITE, True),
     ('关联方参与竞价走同一条拍卖、同一套 eCPM′，不享受任何排序优待，出价与胜出全程入账可审计。', SOFT, False)],
    [('③ 数据不跨主体：', WHITE, True),
     ('投放数据只以聚合口径回流到该主体自己的账户，用于自己的出价与预算节奏；不进其他广告主的定价，也不做平台自营投放的输入。', SOFT, False)],
], 12, SOFT)
set_lines(by_name(S[9], 'AutoShape 16'),
          '另有：情报 SaaS 三件套（引流钩子，非收入线）｜ 公平竞价承诺（关联方同一条拍卖、同一套 eCPM′）', 12, GRAY)
move(by_name(S[9], 'AutoShape 16'), y=6520000, h=300000)

# ================= P10 客户准入清单（保留全部信息量） =================
admission = [
    ['CPM 品牌曝光', '现在就能接', '不依赖预估', '唯一"无模型依赖"单型'],
    ['CPC', '现在就能接', 'CTR 塔（AUC 0.7629）', '主力单型'],
    ['oCPI（激活 / 注册）', '现在就能接', 'CVR 塔（AUC 0.6174）', '门槛：累计 ≥20 转化才开赔付'],
    ['次留 / 付费等深度转化', '2026 Q4', '更多真实样本', '0.x% 级稀疏目标，区分度不足'],
    ['游戏 oROAS / LTV 出价', '能预估 · 不能赔付', '规则版代理已上线，LTV 塔未建', '赔付需等塔 + ≥20 转化'],
    ['AI 应用场景专属优化', '2026 Q4', '交互特征未进特征集', '现并入通用 tools 类目（评分最低档）'],
    ['电商 GMV 预测', '2027', '缺价值预估与交易数据', '需等第二曲线或外部数据合作'],
]
tbl = by_name(S[10], 'Table 5').table
for r, row in enumerate(admission, start=1):
    for c, val in enumerate(row):
        set_lines(tbl.cell(r, c), val, 12, SOFT if c == 0 else (WHITE if c == 1 else GRAY))

# ================= P11 品类 × 模型能力矩阵（完整保留 + 补 AI 类目） =================
set_lines(by_name(S[11], 'AutoShape 3'),
          '品类 × 模型能力矩阵：现在能服务谁，谁要等新塔', 30, WHITE, True)
tbl11 = by_name(S[11], 'Table 5').table
add_row(tbl11)                 # 补一行：AI 应用专属类目
set_row_h(tbl11, 381000)
matrix = [
    ['品类', '主流单型', '需要的能力', '结论'],
    ['AI 创作 / 生产力工具', 'oCPI（安装 / 激活）', 'pCTR + pCVR', '现在就能服务（第一优先）'],
    ['中小工具 / 效率类', 'CPM / CPC', 'pCTR', '现在就能服务'],
    ['游戏（休闲 / 益智）', 'oCPI', 'pCTR + pCVR', '可接 oCPI；oROAS 要等塔'],
    ['游戏（中重度）/ 订阅制 AI', 'oROAS', 'LTV 塔（与游戏同构）', '能预估、不能赔付'],
    ['AI 应用专属类目（新建）', '场景内交互优化', 'AI 交互特征进训练集', '2026 Q4；现暂落通用 tools（评分最低档）'],
    ['电商 / 本地生活', 'oCPA / GMV', '价值预测 + 交易数据', '短期不接'],
    ['金融 / 教育 / B2B', '线索质量', '长周期归因（30-90 天）', '短期不接'],
]
rows11 = tbl11.rows
for r, row in enumerate(matrix):
    for c, val in enumerate(row):
        set_lines(rows11[r].cells[c], val, 11.5, WHITE if r == 0 else (SOFT if c == 0 else (WHITE if c == 1 else GRAY)),
                  True if r == 0 else False)

set_lines(by_name(S[11], 'AutoShape 6'), [[
    ('接通清单（比挂新塔更紧迫）：', AMBER, True),
    ('① AI 交互特征进训练特征集　② eCPM′ 从双跑切正赛　③ 接 MMP 归因回传　④ LTV 塔（等第一批客户续费日志）', GRAY, False),
]], 13, GRAY)
move(by_name(S[11], 'AutoShape 6'), y=5280000, h=480000)
note2 = clone(S[11], by_name(S[11], 'AutoShape 6'), 'n')
move(note2, x=1016000, y=5800000, w=10160000, h=680000)
set_lines(note2, [[
    ('AI 应用单独建类目，不并入传统类目：', BLUE, True),
    ('ai_assistant / ai_writing / ai_image / ai_coding —— 类目是知识图谱的节点，'
     '边 = 品类↔品类、品类↔意图、品类↔阶段。落地三步：建类目 1 周 → 接交互特征 4-6 周 → 出基准。', GRAY, False),
]], 12, GRAY)

# ================= P12 冷启动三步走（保留完整信息） =================
set_lines(by_name(S[12], 'AutoShape 7'),
          '接入 6-10 家同一簇的双角色开发者（AI 创作 / 文本工具）：既是媒体也是广告主。'
          '零现金先转起来：簇内互补互换 + 变现收益 1:1.2 兑换投放额度。'
          '再拿 1-2 家真金白银跑通竞价 → 扣费 → 归因 → 结算 → 对账全链路。', 13, SOFT)
set_lines(by_name(S[12], 'AutoShape 11'),
          '供给侧：通过聚合自定义 Network 适配器接入外部应用（出海 MAX / AdMob / LevelPlay；国内 TopOn / TradPlus）。'
          '需求侧：接入外部 DSP / ADX。目标：eCPM 提升 20-30%，自有流量占比 ≤ 20%。', 13, SOFT)
set_lines(by_name(S[12], 'AutoShape 15'),
          '销售拓展 + 开发者拓展 + 垂直行业聚焦（AI 创作 → 翻译 → 笔记 → 图像，不铺全品类）。'
          '目标：月消耗迈向 ¥1000 万，毛利为正。', 13, SOFT)

# ================= P13 对标 AppLovin（改标题 + 机会主义读法） =================
set_lines(by_name(S[13], 'AutoShape 3'),
          '对标 AppLovin：五个关键动作，我们的替代做法', 30, WHITE, True)
tbl13 = by_name(S[13], 'Table 5').table
set_lines(tbl13.cell(1, 3), '双角色网络：不买工作室，接入者自带供需', 12, SOFT)
set_lines(by_name(S[13], 'AutoShape 6'), [[
    ('机会主义读法：', AMBER, True),
    ('AppLovin 每一次扩张都暴露一个缺口——电商自助开放 = 中小广告主没有中立交易所；'
     '收购 Adjust = 第三方验证缺位；MAX 锁定 = 靠 1:1.2 额度破解。'
     '我们站在缺口里，不撞它的墙。', GRAY, False),
]], 13, GRAY)

# ================= P14 对比矩阵（改标题） =================
set_lines(by_name(S[14], 'AutoShape 3'),
          '对比矩阵：逐项对照，我们的差异点在哪', 30, WHITE, True)

# ================= P15 商业模式（改标题） =================
set_lines(by_name(S[15], 'AutoShape 3'),
          '商业模式与单位经济：收入怎么来、钱怎么分', 30, WHITE, True)

# ================= P16 里程碑（保留 5 条） =================
set_lines(by_name(S[16], 'AutoShape 16'), [
    '500 家双角色账户',
    '月消耗 ¥1000 万',
    '验证包转化 ≥ 30%',
    '毛利为正，单位经济跑通',
    '第一批仅 6-10 家 AI 创作工具客户起步',
], 13, SOFT)

# ================= P2 目录：02 副标题改为增长口径 =================
set_lines(by_name(S[2], 'AutoShape 9'), '增长：广告主更低 CAC，开发者更高 eCPM', 12, GRAY)

# ================= P6 公式页：明确定位为「特点」 =================
set_lines(by_name(S[6], 'AutoShape 3'),
          '【特点 · 非主张】把"用户体验"写进定价公式——打扰用户会真的少赚钱', 22, WHITE, True)

# ================= 新增页 A：价值主张 = 增长 + 可信 =================
A_slide = new_slide('02 · 核心价值主张', '价值主张：让两边的增长都能算清楚')
cols = [1016000, 4496000, 7976000]
value_cols = [
    ('广告主 · 增长', '同样的预算买到更多有效用户：获客成本（CAC）更低、投产（ROAS）更高；每一笔花在哪，可查可对。'),
    ('开发者 · 增长', '同样的流量卖出更高价格：eCPM 与填充率更高，分成 70–80%；赚到的钱还能 1:1.2 变买量预算。'),
    ('双方 · 可信', '我们不自营流量、不自营预算，只收固定比例抽成、不赚买卖价差；中立、可对账、可验证。'),
]
for i, (head_txt, body_txt) in enumerate(value_cols):
    tb(A_slide, cols[i], 2100000, 3200000, 381000, head_txt, 15, BLUE, True)
    tb(A_slide, cols[i], 2500000, 3200000, 1100000, body_txt, 13, SOFT)
tb(A_slide, 1016000, 3720000, 10160000, 420000, [[
    ('做到的机制：', WHITE, True),
    ('模型更准 → 排序更准（eCPM′）→ 买得更便宜（二价清算）→ 卖得更贵（多买方并发竞价）→ 越投越准（转化回流 + 增量证明）', SOFT, False),
]], 14, SOFT)
tb(A_slide, 1016000, 4300000, 10160000, 700000, [[
    ('注意：', AMBER, True),
    ('「不打扰 / eCPM′ 里的 UX_cost」是特点与机制，用来回答「怎么做到」；它不是价值主张——'
     '客户掏钱买的是增长与可信，不是道德偏好。', GRAY, False),
]], 13, GRAY)
tb(A_slide, 1016000, 5250000, 10160000, 420000,
   '广告主得到更低的 CAC，开发者得到更高的 eCPM，双方得到一本对得上的账。', 17, WHITE, True)

# ================= 新增页 B：增长飞轮 =================
B_slide = new_slide('02 · 核心价值主张', '增长飞轮：变现的钱，直接变买量的钱')
tb(B_slide, 1016000, 1980000, 10160000, 420000,
   '在一个账户里，开发者卖流量赚到的钱不用提现出网，可 1:1.2 转为投放额度，继续买用户。', 15, SOFT)
steps = [
    ('① 流量进入竞价', '开发者接 SDK，用户触发广告位，一次广告请求进来'),
    ('② 多买家同时出价', 'eCPM′ 最高者胜出；按二价清算，不多收广告主的钱'),
    ('③ 展示 → 计量 → 月结', '开发者拿 70–80% 分成，每一笔可查'),
    ('④ 收益 1:1.2 转额度', '平台补贴 20%，两条流水可查（是「转」不是「通」）'),
    ('⑤ 用额度买用户（oCPI）', '只为「激活」付费，模型挑最可能转化的人'),
    ('⑥ 用户变多 → 流量变多', '回到 ①，下一轮 eCPM′ 与模型都更准'),
]
for i, (h, b) in enumerate(steps):
    x = cols[i % 3]
    y = 2600000 + (i // 3) * 1400000
    tb(B_slide, x, y, 3200000, 330000, h, 14, BLUE, True)
    tb(B_slide, x, y + 330000, 3200000, 800000, b, 12, SOFT)
tb(B_slide, 1016000, 5520000, 10160000, 700000, [[
    ('门槛从「先有钱」变成「先有量」：', WHITE, True),
    ('传统路径要先掏现金投广告、再变现、提现、再投；在 MAX / 各类聚合平台上赚的钱只能提现出网。'
     'AppLink 允许零现金起量。', GRAY, False),
]], 13, GRAY)

# ================= 新增页 C：三条链路 =================
C_slide = new_slide('04 · 产品', '三条链路：钱和广告到底怎么走')
tb(C_slide, 1016000, 1980000, 10160000, 420000,
   '给不懂广告的人：一条花钱买用户，一条把流量卖钱，一条负责把两边的钱和数对平。', 15, SOFT)
chains = [
    ('① 广告主链路：花钱买用户', [
        '1 充值：钱进账上，随时可查',
        '2 建计划：说清目标与最高出价（如一个激活 ≤ 30 元）',
        '3 竞价：模型判断「这个人值不值这个价」',
        '4 胜出：eCPM′ 最高者上，只按第二名扣钱（二价）',
        '5 归因：确认这个人真是广告带来的',
        '6 报表与优化：花多少、买到多少、跟同行比如何 → 越投越准',
    ], '人话：你给一笔预算和一个目标，我们帮你把人买到，只按第二名扣钱，每一笔都能查。'),
    ('② 开发者链路：把流量卖钱', [
        '1 接 SDK：一次接入（iOS / Android / Unity / Flutter / Web）',
        '2 发请求：用户触发广告位（开屏 / 激励 / 信息流…）',
        '3 多买家竞价：一次请求，所有买家同时抢',
        '4 胜出展示：出价最高者上，可见性可测（OMID）',
        '5 计量与月结：逐笔入账，开发者分成 70–80%',
        '6 收益转额度：1:1.2 变买量预算',
    ], '人话：一次请求让所有买家抢，谁给得多谁上，月底分账；钱还能直接变预算。'),
    ('③ 运营管理链路：把账算平', [
        '1 准入与合规：资质、GARM 分级、素材审核、授权',
        '2 反作弊：无效流量（IVT）过滤',
        '3 模型门禁：AUC / ECE / 校准达标才上线',
        '4 双端账本：广告主与媒体各记一本，S2S HMAC 为权威',
        '5 增量证明：holdout / ghost ads / geo-lift 三类实验',
        '6 结算风控：实时扣费、媒体月结、余额与额度风控',
    ], '人话：广告生意最容易扯皮的是「数对不上」——我们用两个账本 + 三种实验把数和钱对平。'),
]
for i, (h, lines, plain) in enumerate(chains):
    x = cols[i]
    tb(C_slide, x, 2500000, 3200000, 381000, h, 15, BLUE, True)
    tb(C_slide, x, 2920000, 3200000, 2300000, lines, 12, SOFT)
    tb(C_slide, x, 5300000, 3200000, 900000, plain, 12, AMBER)

# ================= P14 对比矩阵：补齐对标维度 =================
tbl14 = by_name(S[14], 'Table 5').table
for _ in range(4):
    add_row(tbl14)
set_row_h(tbl14, 296000)
matrix14 = [
    ['维度', '巨头', 'AppLovin / Unity / Mintegral', 'AppLink'],
    ['起投 / 学习期', '门槛低、学习期长', '偏游戏、偏中大预算', '¥2000 起，7 天出报告'],
    ['对象', '全行业', '手游为主，扩电商 / web', '先只做 AI 创作工具一个簇'],
    ['一站式（获客 + 变现 + 分析）', '分散在多套产品', '获客与变现分开，度量另购', '一个账户：获客 + 变现 + 归因 + 基准'],
    ['现金流门槛', '先充值', '先充值', '可零现金起量：收益 1:1.2 转额度'],
    ['投后分析与归因', '单方报表', 'Adjust / 热云（自掌或另购）', 'MMP 对接 + 三类增量实验自证'],
    ['出海 / 多市场', '各自为政', '全球化流量（汇量强项）', 'Launchpad：一个账户跑 3–5 个市场'],
    ['变现与获客', '分属不同产品', '部分打通', '同一账户，收益转额度'],
    ['效果证明', '单方报表', '单方报表', '增量测试 + 双端账本'],
    ['定向', '长期画像', '设备级数据', '即时意图 + 授权 OneID'],
    ['媒体分成', '50–60%', '60–70%', '70–80%'],
    ['打扰成本内化（特点）', '无', '无', 'UX_cost 进 eCPM′'],
]
rows14 = tbl14.rows
for r, row in enumerate(matrix14):
    for c, val in enumerate(row):
        set_lines(rows14[r].cells[c], val, 11.5,
                  WHITE if r == 0 else (SOFT if c == 0 else (WHITE if c == 3 else GRAY)),
                  True if r == 0 else False)

# ================= 重排页序：飞轮插在 P5 后，三条链路插在产品章节前 =================
# 现有 17 页（索引 0-16）+ 新增 A(17 价值主张) B(18 增长飞轮) C(19 三条链路)
# 目标顺序：P1-P4 → A → P5(形态/品类兑现) → B → P6 → P7 → P8 → C → P9 … P17
reorder([0, 1, 2, 3, 17, 4, 18, 5, 6, 7, 19, 8, 9, 10, 11, 12, 13, 14, 15, 16])

prs.save(DST)
print('saved:', DST)
