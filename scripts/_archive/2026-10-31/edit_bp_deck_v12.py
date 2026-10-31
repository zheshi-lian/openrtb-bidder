# -*- coding: utf-8 -*-
r"""
AppLink 路演 PPT v12：主题全面转向「增长」
  P1  封面副定位 / 标语改增长口径
  P2  目录六项副标题改增长口径
  P3  亮点页底部补「不必等闭环」两条
  P5  广告 3.0 降级为【我们怎么做到 · 机制】，后移到产品之后
  P6  价值主张改「让两边的增长都能算清楚」+ 修掉 markdown 星号
  P13 三段演进页底部去重
  P16 商业模式：两条收入线
  P17 融资：资金用途与止损线同步工具线
  新增三页：N1 AI 增长工作台 / N2 为什么现在就能商业化 / N3 AI 增长四方向
  页序重排为 21 页。
⚠ DST = SRC，脚本只能运行一次。回滚点：…2_v11备份.pptx
"""
import copy
from lxml import etree
from pptx import Presentation
from pptx.util import Emu
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn

SRC = r'd:\训练数据\AI广告\openrtb-bidder\AppLink — 下一代广告基础设施（商业计划书）2.pptx'
DST = SRC

WHITE, BLUE, AMBER, GRAY, SOFT, DIM = 'FFFFFF', '3B82F6', 'F59E0B', '94A3B8', 'CBD5E1', '64748B'
FONT = 'Noto Sans SC'
CARD_BG, CARD_LINE = '1E293B', '334155'
IN = 914400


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
    if hasattr(target, 'text_frame'):
        target = target.text_frame
    el = getattr(target, '_element', target)
    if el.tag not in (qn('a:txBody'), qn('p:txBody')):
        tbel = el.find(qn('p:txBody'))
        if tbel is None:
            tbel = el.find(qn('a:txBody'))
        if tbel is not None:
            el = tbel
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


def tb(slide, x, y, w, h, lines, size=13, color=SOFT, bold=False):
    sh = slide.shapes.add_textbox(Emu(int(x)), Emu(int(y)), Emu(int(w)), Emu(int(h)))
    sh.text_frame.word_wrap = True
    set_lines(sh, lines, size, color, bold)
    return sh


def new_slide(section, title, title_size=28):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    s.background.fill.solid()
    s.background.fill.fore_color.rgb = RGBColor(0x0F, 0x17, 0x2A)
    bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(1016000), Emu(1898650), Emu(10160000), Emu(12700))
    bar.fill.solid()
    bar.fill.fore_color.rgb = RGBColor(0x1E, 0x29, 0x3B)
    bar.line.fill.background()
    tb(s, 1016000, 635000, 5080000, 381000, section, 14, BLUE)
    tb(s, 1016000, 1016000, 11500000, 635000, title, title_size, WHITE, True)
    return s


def reorder(order_idx):
    lst = prs.slides._sldIdLst
    els = list(lst)
    picked = [els[i] for i in order_idx]
    for e in els:
        lst.remove(e)
    for e in picked:
        lst.append(e)


def find(slide, kw):
    for sh in slide.shapes:
        if sh.has_text_frame and kw in sh.text_frame.text:
            return sh
    return None


def box(slide, x, y, w, h, accent):
    card = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Emu(int(x)), Emu(int(y)), Emu(int(w)), Emu(int(h)))
    try:
        card.adjustments[0] = 0.06
    except Exception:
        pass
    card.fill.solid()
    card.fill.fore_color.rgb = RGBColor.from_string(CARD_BG)
    card.line.color.rgb = RGBColor.from_string(CARD_LINE)
    card.line.width = Emu(9525)
    card.shadow.inherit = False
    top = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(int(x)), Emu(int(y)), Emu(int(w)), Emu(int(0.055 * IN)))
    top.fill.solid()
    top.fill.fore_color.rgb = RGBColor.from_string(accent)
    top.line.fill.background()
    top.shadow.inherit = False


prs = Presentation(SRC)
S = {i: s for i, s in enumerate(prs.slides, 1)}

# ================= P1 封面：改增长口径 =================
sh = find(S[1], '下一代广告基础设施')
if sh:
    set_lines(sh, 'AI 驱动的全自动增长平台', 40, WHITE, True)
sh = find(S[1], '从"插入"到"抵达"')
if sh:
    set_lines(sh, '同一次竞价，两边一起增长 —— 获客与变现，在同一个闭环里自我循环', 16, SOFT)

# ================= P2 目录：副标题改增长口径 =================
subs = [
    ('对标AppLovin，引擎已跑通，模型可审计', '模式已验证，引擎已跑通，商业化不必等闭环'),
    ('广告3.0：从"插入"到"抵达"', '让两边的增长都能算清楚：增长 + 可信'),
    ('产品与客户准入', 'AI 增长工作台与产品'),
    ('一个账户 × 四个入口，能力边界清晰', '一个账户 × 四个杠杆，能力边界清晰'),
    ('双角色网络，零现金先转起来', '两条路径：工具先行，闭环紧随'),
    ('交易抽成25%，天使轮1500万', '两条收入线，天使轮 1500 万'),
]
for old, new in subs:
    sh = find(S[2], old)
    if sh:
        set_lines(sh, new, 12, GRAY)

# ================= P3 亮点页：底部补两条 =================
tb(S[3], 1.11 * IN, 6.72 * IN, 11.11 * IN, 0.5 * IN,
   '9｜商业化不必等竞价闭环：AI 增长看板 + AI Creative Studio 吃公开数据与客户自带数据，今天就能开始卖（§6.9）'
   '　10｜AI 增长四方向已对齐：生成式创意 / 预测性分析 / 对话式营销（反向做）/ 实时动态优化（§7.9）',
   10.5, DIM)

# ================= P5 广告 3.0：降级为「机制」页 =================
sh = find(S[5], '02 · 核心价值主张')
if sh:
    set_lines(sh, '02 · 我们怎么做到 · 机制', 14, BLUE)
sh = find(S[5], '广告3.0')
if sh:
    set_lines(sh, '【机制】广告 3.0：不是「更准地打扰」，而是在被需要的时刻抵达', 28, WHITE, True)

# ================= P6 价值主张 =================
sh = find(S[6], '价值主张：')
if sh:
    set_lines(sh, '价值主张：让两边的增长都能算清楚', 30, WHITE, True)
sh = find(S[6], '压榨自己')
if sh:
    set_lines(sh,
              '为什么两边同时受益不是零和：我们不赚买卖价差，收入 = 交易额 × 固定比例。增量来自四件事——'
              '① 未变现流量被填充（填充率 ↑）② 模型匹配更准（同样预算拿到更多转化）③ 买方竞争更充分（eCPM ↑）'
              '④ 收益 1:1.2 转额度带来本来不存在的预算。蛋糕做大、两边各多拿一块，我们只按增量收固定比例——'
              '两边增量越大，平台收入越大，所以不存在「压榨自己」。', 11, SOFT)

# ================= P13 三段演进：底部去重 =================
sh = find(S[13], '对齐当下最好的 AI 增长产品的四个共同特征')
if sh:
    set_lines(sh, '注：这三段顺序推进，不并行许诺——第一段没用真实资金跑通之前，不对外销售第二段的承诺（§4.10.5 纪律）。', 10.5, DIM)

# ================= P16 商业模式：两条收入线 =================
sh = find(S[16], '商业模式与单位经济')
if sh:
    set_lines(sh, '商业模式：两条收入线 —— 交易抽成仍是唯一规模化', 30, WHITE, True)
sh = find(S[16], '获客产品（非收入）')
if sh:
    set_lines(sh, '收入线 2（新增 · 不依赖闭环）', 14, WHITE, True)
sh = find(S[16], '情报SaaS三件套')
if sh:
    set_lines(sh, 'AI 增长看板 + AI Creative Studio 订阅 / 按量（§6.9）｜情报 SaaS 与验证包仍是获客产品，不计收入｜'
                  '提前现金流起点 + 最便宜的获客渠道｜定价设计中，不进财务预测', 11, SOFT)

# ================= P17 融资：同步工具线 =================
sh = find(S[17], '研发 45%')
if sh:
    set_lines(sh, '研发 45% · ¥675万（含 AI 增长工具线）', 14, WHITE)
sh = find(S[17], '500 家双角色账户')
if sh:
    set_lines(sh, ['AI 增长看板 v1 上线，≥100 个 App 被看板化',
                   '付费工具客户 ≥ 30 家，其中 ≥20% 授权接入 SDK',
                   '500 家双角色账户',
                   '月消耗 ¥1000 万',
                   '验证包转化 ≥ 30%',
                   '毛利为正，单位经济跑通',
                   '第一批仅 6-10 家 AI 创作工具客户起步'], 11.5, SOFT)
sh = find(S[17], '止损线')
if sh:
    set_lines(sh, '止损线：6 个月内既无 ≥30 家付费工具客户、又无 1 个真实付费广告主 → 转技术授权 / 白牌输出，不续烧', 11, GRAY)

# ================= 新增页 N1 · AI 增长工作台 =================
n1 = new_slide('03 · AI 增长工作台', '不用先看我们的交易所好不好：这三件今天就能用', 28)
CARDS1 = [
    dict(x=1.11, accent=BLUE, kicker='① AI 增长看板（Insight Board）', status='📋 12 周出 v1（情报能力 ✅ 已上线）',
         lines=['商店表现：评分 / 排名 / 更新节奏',
                '已授权了哪些广告平台与聚合（app-ads.txt）',
                '同簇基准（K_MIN 达标后输出）',
                '验证席位 ≥20% 转为 SDK 接入'],
         note='没有人把「变现网络 + 同簇基准 + 能不能互换」放在一张表里'),
    dict(x=4.72, accent=AMBER, kicker='② AI Creative Studio', status='📋 2026 Q4–2027 Q1（批量生成 ✅ 已上线）',
         lines=['App 链接 / 投放目标 → 多语言文案 + 图片 + 脚本',
                'AI 原生形态专用素材（通用工具的形态库里没有）',
                '自动 A/B（creative_ab ✅）'],
         note='把素材产能从瓶颈变成流水线'),
    dict(x=8.33, accent=GRAY, kicker='③ 免费小工具（引流）', status='✅ 已上线',
         lines=['eCPM′ 打分器 / App 情报查询（Duolingo 413 条授权）',
                '10 秒出结果，不用注册',
                '不产生任何扣费'],
         note='先给予再索取，是获客漏斗的第一格'),
]
for c in CARDS1:
    x = c['x'] * IN
    box(n1, x, 2.30 * IN, 3.33 * IN, 3.15 * IN, c['accent'])
    tb(n1, x + 0.18 * IN, 2.48 * IN, 3.0 * IN, 0.55 * IN, c['kicker'], 13, WHITE, True)
    tb(n1, x + 0.18 * IN, 3.05 * IN, 3.0 * IN, 0.30 * IN, c['status'], 10.5, c['accent'])
    tb(n1, x + 0.18 * IN, 3.40 * IN, 3.0 * IN, 1.55 * IN, [('· ' + t) for t in c['lines']], 10.5, SOFT)
    tb(n1, x + 0.18 * IN, 4.90 * IN, 3.0 * IN, 0.45 * IN, c['note'], 10.5, DIM)
tb(n1, 1.11 * IN, 5.75 * IN, 11.11 * IN, 0.4 * IN,
   '三件一起 = AI 增长工作台：不需要客户先相信我们的交易所，用完自然会走到接入 SDK —— 工具线本质上是史上最便宜的获客渠道。', 12, WHITE, True)
tb(n1, 1.11 * IN, 6.28 * IN, 11.11 * IN, 0.5 * IN,
   '验收：12 周内看板 v1 上线、≥100 个 App 被看板化；2027 Q1 末付费工具客户 ≥30 家，其中 ≥20% 授权接入 SDK（§6.9.5）。'
   '通用工具抄不走：它们既没有 AI 原生形态库，也没有品类图谱与互补矩阵。', 10.5, DIM)

# ================= 新增页 N2 · 为什么现在就能商业化 =================
n2 = new_slide('04 · 冷启动 · 新顺序', '为什么现在就能商业化：不必先有竞价闭环', 28)
box(n2, 1.11 * IN, 2.30 * IN, 5.30 * IN, 2.95 * IN, GRAY)
tb(n2, 1.29 * IN, 2.48 * IN, 5.0 * IN, 0.4 * IN, '原策略：闭环死锁', 14, GRAY, True)
tb(n2, 1.29 * IN, 2.95 * IN, 5.0 * IN, 1.0 * IN,
   ['· 没有真实闭环 → 没有可信证据',
    '· 广告主不敢把钱放进来 → 没有消耗',
    '· 没有消耗 → 更没有闭环'], 11.5, SOFT)
tb(n2, 1.29 * IN, 4.05 * IN, 5.0 * IN, 1.0 * IN,
   '根因：交易平台的心智要求客户先相信我们 —— 要换结算方、怕扣错钱、要看别人效果，'
   '这些在闭环跑通之前一个都答不上来。', 10.5, DIM)
box(n2, 6.91 * IN, 2.30 * IN, 5.30 * IN, 2.95 * IN, BLUE)
tb(n2, 7.09 * IN, 2.48 * IN, 5.0 * IN, 0.4 * IN, '新顺序：工具先行', 14, BLUE, True)
tb(n2, 7.09 * IN, 2.95 * IN, 5.0 * IN, 1.3 * IN,
   ['· AI 增长看板 / Creative Studio / 免费工具先进去',
    '· 不换结算方、不迁预算，失败成本 ≈ 一个月订阅',
    '· 建立关系 → 拿到目标与授权数据',
    '· 一起跑出第一个真实闭环 → 交易抽成接棒'], 11.5, SOFT)
tb(n2, 7.09 * IN, 4.35 * IN, 5.0 * IN, 0.8 * IN,
   '关键：工具的价值来自客户的产出，不来自我们的成交 —— 所以不需要客户先相信交易所。', 10.5, DIM)
tb(n2, 1.11 * IN, 5.55 * IN, 11.11 * IN, 0.45 * IN,
   '核心判断：主题从「广告交易平台」换成「增长平台」，最大的收益不是叙事好听，'
   '而是客户第一个问题从「你上面有多少钱在跑」变成「你能帮我做什么」—— 后者今天就能答。', 12.5, AMBER, True)
tb(n2, 1.11 * IN, 6.20 * IN, 11.11 * IN, 0.55 * IN,
   '口径纪律：工具收入与交易抽成分开讲；不得用工具收入冒充交易闭环进展（§6.9.5 诚实义务）。'
   '若到 2027 Q1 只兑现工具线、闭环仍未跑通，必须主动告知投资人并重估定位。', 10.5, DIM)

# ================= 新增页 N3 · AI 增长四方向 =================
n3 = new_slide('03 · 产品 · 方向', 'AI 增长产品的四个方向：我们各自做到哪一步', 28)
tb(n3, 1.30 * IN, 2.28 * IN, 1.90 * IN, 0.35 * IN, '方向', 11, GRAY, True)
tb(n3, 3.30 * IN, 2.28 * IN, 2.70 * IN, 0.35 * IN, '别人怎么做', 11, GRAY, True)
tb(n3, 6.10 * IN, 2.28 * IN, 3.50 * IN, 0.35 * IN, 'AppLink 的落点', 11, GRAY, True)
tb(n3, 9.70 * IN, 2.28 * IN, 2.50 * IN, 0.35 * IN, '状态', 11, GRAY, True)
ROWS = [
    ('① 生成式创意', BLUE, 'Pencil / AdCreative.ai：分析高转化素材 → 批量变体 → 自动 A/B',
     'AI Creative Studio + AI 原生形态专用素材（§4.10.3）', '🔄 批量生成已上线'),
    ('② 预测性分析', AMBER, '预测流失与 LTV，在流失前触发激励广告',
     'pLTV + 价值档标签前置到出价当下（§5.6 / §4.10.4a）', '🔄 规则版已上线'),
    ('③ 对话式营销', GRAY, '点击广告 → 进入 AI Bot 引导转化',
     '反向做：广告进入对话流，不做 Bot、不与客户自己的 AI 竞争（§7.9）', '✅ 形态已上线'),
    ('④ 实时动态优化', BLUE, '按请求上下文实时改写文案与出价',
     '上下文 → 文案变量 + eCPM′ 实时重排（§4.4）', '🔄 排序已上线'),
]
for i, (name, accent, other, ours, status) in enumerate(ROWS):
    y = (2.72 + i * 0.92) * IN
    box(n3, 1.11 * IN, y, 11.13 * IN, 0.80 * IN, accent)
    tb(n3, 1.30 * IN, y + 0.14 * IN, 1.90 * IN, 0.55 * IN, name, 12, accent, True)
    tb(n3, 3.30 * IN, y + 0.16 * IN, 2.70 * IN, 0.55 * IN, other, 10.5, DIM)
    tb(n3, 6.10 * IN, y + 0.16 * IN, 3.50 * IN, 0.55 * IN, ours, 10.5, SOFT)
    tb(n3, 9.70 * IN, y + 0.16 * IN, 2.40 * IN, 0.55 * IN, status, 10.5, accent)
tb(n3, 1.11 * IN, 6.55 * IN, 11.11 * IN, 0.5 * IN,
   '一句话：AI 增长产品的分水岭是从「自动化」到「自主决策」。我们要做的不是一个更好的广告后台，'
   '而是让「目标 → 出价 → 素材 → 归因 → 报告」这条链不需要人。', 12, AMBER, True)

# ================= 页序重排（21 页） =================
n = len(prs.slides)              # 21
N1, N2, N3 = 18, 19, 20          # 0-based：新页追加顺序
order = [0, 1, 2, 3,             # 封面 目录 亮点 引擎
         N2, N1,                 # 两条路径（5） 增长工作台（6）
         5, 6, 7, 8, 9, 10, 11,  # 价值主张 UX AI变化 市场 一账户 准入 品类
         12,                     # 三段演进
         N3,                     # 四方向
         4,                      # 广告3.0（后移为机制页）
         13, 14, 15, 16, 17]     # 冷启动 对标 商业 融资 结尾
reorder(order)

prs.save(DST)
print('saved, pages =', len(prs.slides))
