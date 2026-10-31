# -*- coding: utf-8 -*-
r"""
AppLink 路演 PPT v11 改造：把「从交易平台到增长引擎」写进产品章
  - P3  标题：五个投资亮点 -> 投资亮点（口径与 §1.2 的 8 条一致）
  - P10 标题：四个入口 -> 四个增长杠杆；底部注脚加演进提示
  - 新增一页（插在原 P12 之后 = 新 P13）：三段演进 + AI 增长产品四个共同特征
用法： python edit_bp_deck_v11.py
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


def tb(slide, x, y, w, h, lines, size=13, color=SOFT, bold=False):
    sh = slide.shapes.add_textbox(Emu(int(x)), Emu(int(y)), Emu(int(w)), Emu(int(h)))
    sh.text_frame.word_wrap = True
    set_lines(sh, lines, size, color, bold)
    return sh


def find(slide, kw):
    for sh in slide.shapes:
        if sh.has_text_frame and kw in sh.text_frame.text:
            return sh
    return None


def new_slide(section, title, title_size=28):
    s = prs.slides.add_slide(prs.slide_layouts[6])          # BLANK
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


IN = 914400
prs = Presentation(SRC)
S = {i: s for i, s in enumerate(prs.slides, 1)}

# ================= P3 标题：五个投资亮点 -> 投资亮点 =================
sh = find(S[3], '五个投资亮点')
if sh is not None:
    set_lines(sh, '投资亮点：模式已验证，引擎已跑通，演进路径已排好', 30, WHITE, True)

# ================= P10：四个入口 -> 四个增长杠杆 + 演进提示 =================
sh = find(S[10], '一个账户 × 四个模块')
if sh is not None:
    set_lines(sh, '一个账户 × 四个模块：同一套引擎的四个增长杠杆', 30, WHITE, True)

sh = find(S[10], '另有：情报 SaaS 三件套')
if sh is not None:
    set_lines(sh, '另有：情报 SaaS 三件套（引流钩子，非收入线）｜公平竞价承诺（关联方同一条拍卖、同一套 eCPM′）｜演进：引擎 ✅ → 增长套件 🔄 → 全自动增长 📋（见下下页）', 11, GRAY)

# ================= 新增页：三段演进 + AI 增长四特征 =================
s_new = new_slide('04 · 产品 · 演进', '从「交易平台」到「增长引擎」：三段演进，每一段解决一个问题')

CARDS = [
    dict(x=1.15, accent=BLUE,
         kicker='第一段 · 引擎',
         title='成交得掉、账对得上',
         status='✅ 已上线',
         lines=['OpenRTB 2.6 + 二价清算',
                'eCPM′ 排序，含 UX_cost',
                '16 种形态（5 种 AI 原生）',
                '双端账本，逐笔可对账',
                '引擎内部 p99 30.3ms'],
         out='解决的问题：能不能成交 → 能'),
    dict(x=4.90, accent=AMBER,
         kicker='第二段 · 增长套件',
         title='接入 7 天出量，不用人盯素材',
         status='🔄 12 周–2027 Q1',
         lines=['垂直增长模板：AI 对话类一键配好广告位 + 阶段映射 + 参数',
                '中立聚合：Waterfall ↔ Bidding 一键切换',
                '多 Network eCPM / 填充率 / 延迟同屏对比',
                '创意自动化：按目标批量出文案与图片 + 多语言 + 自动 A/B'],
         out='解决的问题：接入后能不能出量 → 能'),
    dict(x=8.65, accent=GRAY,
         kicker='第三段 · 全自动增长',
         title='只给目标与预算，剩下平台决定',
         status='📋 2027 H2',
         lines=['Auto-bid：输入目标 ROAS / CPI + 预算，出价交给平台',
                'LTV 前置：对潜在高 LTV 用户单独加价，不等 180 天',
                '增量证明自动出报告（holdout / ghost / geo-lift）',
                '依赖：归因回传 → D 因子 → LTV 塔，样本不到不上线'],
         out='解决的问题：客户还要不要人盯 → 不要'),
]

CW, CY, CH = 3.45 * IN, 2.25 * IN, 3.90 * IN
for c in CARDS:
    x = c['x'] * IN
    card = s_new.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Emu(int(x)), Emu(int(CY)), Emu(int(CW)), Emu(int(CH)))
    try:
        card.adjustments[0] = 0.06
    except Exception:
        pass
    card.fill.solid()
    card.fill.fore_color.rgb = RGBColor.from_string(CARD_BG)
    card.line.color.rgb = RGBColor.from_string(CARD_LINE)
    card.line.width = Emu(9525)
    card.shadow.inherit = False

    accent = s_new.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(int(x)), Emu(int(CY)), Emu(int(CW)), Emu(int(0.055 * IN)))
    accent.fill.solid()
    accent.fill.fore_color.rgb = RGBColor.from_string(c['accent'])
    accent.line.fill.background()
    accent.shadow.inherit = False

    px, pw = x + 0.20 * IN, CW - 0.40 * IN
    tb(s_new, px, CY + 0.18 * IN, pw, 0.30 * IN, c['kicker'], 12, c['accent'], True)
    tb(s_new, px, CY + 0.50 * IN, pw, 0.35 * IN, c['title'], 15, WHITE, True)
    tb(s_new, px, CY + 0.92 * IN, pw, 0.28 * IN, c['status'], 11.5, DIM)
    tb(s_new, px, CY + 1.28 * IN, pw, CH - 2.05 * IN, [('· ' + t) for t in c['lines']], 11, SOFT)
    tb(s_new, px, CY + CH - 0.72 * IN, pw, 0.45 * IN, c['out'], 11.5, c['accent'], True)

FOOT1 = ('对齐当下最好的 AI 增长产品的四个共同特征 —— 生成式创意 = 创意自动化（§4.10.3）｜'
         '预测性分析 = pLTV 与价值档标签（§5.6）｜对话式营销 = 广告进入对话流，不做 Bot、不与客户竞争（§2.6）｜'
         '实时动态优化 = 上下文改写文案与排序（§4.4）')
tb(s_new, 1.15 * IN, 6.30 * IN, 11.10 * IN, 0.45 * IN, FOOT1, 10.5, DIM)
tb(s_new, 1.15 * IN, 6.72 * IN, 11.10 * IN, 0.40 * IN,
   '终点：AI 驱动的全自动增长平台 —— 广告主只输入「目标 + 预算」，平台输出「用户 + 证据」', 12, AMBER, True)

# ================= 重排：新页插到原 P12 之后（新 P13） =================
n = len(prs.slides)
order = list(range(0, 12)) + [n - 1] + list(range(12, n - 1))
reorder(order)

prs.save(DST)
print('saved ->', DST)
