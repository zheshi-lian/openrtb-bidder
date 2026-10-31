# -*- coding: utf-8 -*-
r"""
v13 补丁：四层基础设施主线（供给接入 · 撮合 · 信任结算 · 数据飞轮）。
- 改 6 处现有页（目录/亮点/演进/准入表/商业模式/里程碑/为什么是现在）
- 新增 4 页：Agent 市场、数据飞轮、供给侧价值主张、结算与信用层
输入：工作区副本 _tmp_aplink_bp.pptx；输出同名覆盖（回写桌面由外层脚本做）。
"""
import copy
from lxml import etree
from pptx import Presentation
from pptx.util import Emu
from pptx.dml.color import RGBColor
from pptx.oxml.ns import qn
from pptx.enum.shapes import MSO_SHAPE

SRC = r'D:\训练数据\_tmp_aplink_bp.pptx'
WHITE, BLUE, AMBER, GRAY, SOFT, DIM = 'FFFFFF', '3B82F6', 'F59E0B', '94A3B8', 'CBD5E1', '64748B'
FONT = 'Noto Sans SC'
IN = 914400
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'


def _default_run():
    xml = ('<a:r xmlns:a="%s"><a:rPr lang="zh-CN" sz="1200" b="0" i="0">'
           '<a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill>'
           '<a:latin typeface="%s"/><a:ea typeface="%s"/>'
           '<a:cs typeface="%s"/><a:sym typeface="%s"/></a:rPr>'
           '<a:t></a:t></a:r>' % (A, FONT, FONT, FONT, FONT))
    return etree.fromstring(xml)


def _default_para():
    xml = ('<a:p xmlns:a="%s"><a:pPr algn="l" marL="0" indent="0">'
           '<a:lnSpc><a:spcPct val="125000"/></a:lnSpc><a:defRPr/></a:pPr></a:p>'
           % A)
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


def move(el, y=None, h=None):
    el = getattr(el, '_element', el)
    xfrm = el.find(qn('p:spPr') + '/' + qn('a:xfrm'))
    if xfrm is None:
        xfrm = el.find('.//' + qn('a:xfrm'))
    if xfrm is None:
        return
    off, ext = xfrm.find(qn('a:off')), xfrm.find(qn('a:ext'))
    if y is not None:
        off.set('y', str(int(y)))
    if h is not None:
        ext.set('cy', str(int(h)))


def find(slide, kw):
    for sh in slide.shapes:
        if sh.has_text_frame and kw in sh.text_frame.text:
            return sh
    return None


def find_all(slide, kw):
    return [sh for sh in slide.shapes if sh.has_text_frame and kw in sh.text_frame.text]


def slide_text(s):
    return ' '.join(sh.text_frame.text for sh in s.shapes if sh.has_text_frame)


prs = Presentation(SRC)
S = list(prs.slides)

# ---------- 1. 目录页：05 描述改四层护城河 ----------
sh = find(S[1], '不正面竞争，只切巨头结构缺口')
if sh:
    set_lines(sh, '四层护城河：供给关系 · 结算信任 · 数据飞轮 · 撮合定价权')
sh = find(S[1], '两条路径：工具先行，闭环紧随')
if sh:
    set_lines(sh, '两条路径：工具先行，闭环紧随；飞轮与结算层随真实流水分层建设')

# ---------- 2. 执行摘要亮点 4：飞轮框架 ----------
sh = find(S[2], '模型可审计，提升路径明确')
if sh:
    set_lines(sh, '模型可审计 + 数据飞轮', 16, WHITE, True)
sh = find(S[2], '生产模型是自有真实日志训练的 ESMM')
if sh:
    set_lines(sh, ['生产模型是自有真实日志训练的 ESMM 双塔（CTR + CVR 联合预估），当前簇内已逼近理论上限（约 99% / 97%）——'
                   '每开一个新品类 / 新特征，就是新一轮飞轮：距离上限的空间就是加速空间，不是终点。'], 12, SOFT)

# ---------- 3. 为什么是现在 ②：补一句反向吃 AI ----------
sh = find(S[7], '这不再是优化项，而是入场券')
if sh:
    orig = sh.text_frame.text.strip()
    set_lines(sh, [orig, [('→ AppLink 的解法不止「被读懂」：让 agent 作为买方 / 卖方代理进入撮合层交易——见 04 · Agent 市场', AMBER)]], 11.5, SOFT)
    move(sh, h=1.3 * IN)

# ---------- 4. 产品演进页：三段改四段 ----------
sh = find(S[9], '从「交易平台」到「增长引擎」：三段演进，每一段解决一个问题')
if sh:
    set_lines(sh, '从「交易平台」到「增长引擎」再到「AI-native 市场」：四段演进', 30, WHITE, True)
sh = find(S[9], '注：这三段顺序推进，不并行许诺')
if sh:
    set_lines(sh, '注：前三段顺序推进，不并行许诺——第一段没用真实资金跑通之前，不对外销售第二段的承诺（§4.10.5 纪律）；'
                  '第四段 Agent 市场以 API / 沙盒先行，不承诺开市时点。', 10.5, DIM)
sh = find(S[9], '终点：AI 驱动的全自动增长平台')
if sh:
    set_lines(sh, '终点：AI-native 竞价市场 —— 人、算法与 agent 同场撮合；广告主只输入「目标 + 预算」，平台输出「用户 + 证据」', 12.5, AMBER)

# ---------- 5. 客户准入表：加 Agent API 行 ----------
tblsh = next((sh for sh in S[11].shapes if sh.has_table), None)
if tblsh is not None:
    tbl = tblsh.table
    tr = copy.deepcopy(tbl._tbl.findall(qn('a:tr'))[-1])
    tbl._tbl.append(tr)
    row = tbl.rows[len(tbl.rows) - 1]
    vals = ['Agent API（买方 / 卖方代理）', '2027', 'agent 通道 + 结算信用层',
            '先沙盒与只读竞价数据，随 Auto-bid 逐步开放']
    for i, c in enumerate(row.cells):
        set_lines(c.text_frame, vals[i], 10.5, SOFT)
    # 底部一句话下移避让
    sh = find(S[11], '一句话给客户')
    if sh:
        move(sh, y=6.35 * IN)

# ---------- 6. 商业模式：收入线 3 ----------
sh = find(S[18], 'AI 增长看板 + AI Creative Studio 订阅')
if sh:
    orig_lines = [ln for ln in sh.text_frame.text.split('\n') if ln.strip()]
    orig_lines.append('收入线 3（第二阶段）：结算与信用服务 —— 跨境收付通道 / 账期信用 / 争议仲裁；真实流水跑通后再建通道，本轮不重投入')
    set_lines(sh, orig_lines, 11.5, SOFT)

# ---------- 7. 融资里程碑：补供给侧与飞轮指标 ----------
sh = find(S[19], '500 家双角色账户')
if sh:
    lines = [ln for ln in sh.text_frame.text.split('\n') if ln.strip()]
    lines.append('供给侧：外部流量占比 ≥ 80%，聚合适配器覆盖 MAX / AdMob / TopOn / TradPlus')
    lines.append('飞轮：MMP 归因回传完整度 ≥ 85%，双端账本对账差异为 0')
    set_lines(sh, lines, 11, SOFT)
    move(sh, h=1.7 * IN)

# ---------- 8. 新增 4 页 ----------
def new_slide(title_txt, header_txt, blocks, punch=None):
    layout = prs.slide_masters[0].slide_layouts[6]  # BLANK
    s = prs.slides.add_slide(layout)
    s.background.fill.solid()
    s.background.fill.fore_color.rgb = RGBColor(0x0F, 0x17, 0x2A)
    tb(s, 1.11 * IN, 0.56 * IN, 8.0 * IN, 0.42 * IN, header_txt, 14, BLUE)
    tb(s, 1.11 * IN, 1.02 * IN, 11.11 * IN, 0.69 * IN, title_txt, 30, WHITE, True)
    rect = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(int(1.11 * IN)), Emu(int(1.86 * IN)),
                              Emu(int(11.11 * IN)), Emu(int(0.014 * IN)))
    rect.fill.solid()
    rect.fill.fore_color.rgb = RGBColor(0x33, 0x41, 0x55)
    rect.line.fill.background()
    y = 2.20
    for head, body in blocks:
        tb(s, 1.11 * IN, y * IN, 11.11 * IN, 0.85 * IN,
           [[(head + '　', WHITE, True), (body, SOFT, False)]], 12.5)
        y += 0.92
    if punch:
        tb(s, 1.11 * IN, (y + 0.12) * IN, 11.11 * IN, 0.5 * IN, punch, 12, AMBER, True)
    return s


# N4 Agent 市场（放在演进页之后）
s_agent = new_slide(
    '第四段 · Agent 市场：让 agent 成为交易参与方（2027+）', '04 · 产品 · 演进',
    [('买方 agent', '带预算进撮合层自动竞价：Auto-bid 的 agent 化；API / MCP 通道 + OpenRTB agent 扩展，授权、限额、频控由平台裁决。'),
     ('卖方 agent', '媒体侧自动定价库存、自动接量；平台提供授权白名单与结算兜底，不让 agent 裸奔。'),
     ('平台角色', '不自己下场当买方——做「所有 agent 的交易所」：控制撮合层与结算层，才有 AI-native 时代的定价权。'),
     ('与结算层联动', 'agent 间高频交易比人对人更需要中立结算与信用——AI-native 市场是结算基础设施的最大订单来源。')],
    '落地节奏：API 文档与沙盒先行（openapi 已上线）→ 只读竞价数据 → 半自动出价 → agent 市场开市。')

# N3 数据飞轮（放在品类矩阵页之后）
s_fly = new_slide(
    '数据飞轮：真实转化回传，越跑越值钱', '04 · 产品 · 飞轮',
    [('飞轮闭环', '接入 → 转化回传 → 模型校准 → eCPM′ 更准 → ROAS 更高 → 更多预算与媒体 → 更多数据；每一圈都在加厚护城河。'),
     ('燃料', 'CTR AUC 0.7629 / CVR AUC 0.6174——离理论上限的距离就是飞轮加速空间；每开一个新品类，飞轮再转一轮。'),
     ('独占资产', '同簇基准（转化率 / eCPM / 填充）只有在本平台投放的客户看得到——竞品抄不走的复利型数据资产。'),
     ('D 因子', '2026 Q4 接 MMP（Adjust / AppsFlyer）：归因回传完整度直接进排序公式，回传越全，成本达标概率预估越准。')],
    '边界一句话：理解不留痕，结果留账 —— 意图与对话原文不留存，转化结果聚合留存用于建模。')

# N1 供给侧价值主张（放在冷启动三步走之前）
s_sup = new_slide(
    '供给侧价值主张：媒体为什么选我们', '05 · 冷启动与增长',
    [('双引擎供给', '自有双角色簇（保底 + 数据干净）× 聚合适配器接外部长尾（MAX / AdMob / TopOn / TradPlus）——目标外部流量占比 ≥ 80%。'),
     ('媒体的三笔账', 'eCPM +20-30%（多买方并发 + 二价清算）｜变现收益 1:1.2 兑换投放额度｜UX_cost 写进排序：不牺牲媒体留存换填充。'),
     ('长尾垂直的独占货盘', 'AI 工具场景上下文（品类图谱 ai_assistant / ai_writing / ai_image / ai_coding）——巨头聚合器没有的类目数据。'),
     ('接入成本', 'iOS / Android / Unity / Flutter / Web SDK 全栈，7 天接入出量；Waterfall ↔ Bidding 一键切换，中立聚合不锁定。')],
    '供给侧与需求侧同等考核：接入应用数、DAU、填充率与月消耗一起进里程碑。')

# N2 结算与信用层（放在商业模式页之前）
s_set = new_slide(
    '结算与信用层：AI 大宗商品化后剩下的东西', '07 · 商业模式与融资',
    [('论点', '创意 AI 能生成、出价 AI 能算；但「这笔钱该不该结、结给谁、出了争议谁仲裁」需要银行关系、牌照与长期信任——大模型拿不走。'),
     ('三层展开', 'S2S HMAC 双端账本（已上线，逐笔可对）→ 跨境收付通道（广告主 CNY ↔ 出海开发者 USD）→ 信用体系（账期分级 + 信用额度）与争议仲裁。'),
     ('定位', '中立第三方结算：不赚价差黑箱，账本逐笔可验——信任本身就是资产，也是竞争壁垒。'),
     ('节奏', '真实流水跑通后再建通道（第二阶段），本轮不重投入；agent 市场是其最大订单来源。')],
    '一句话：AI 会长大宗商品化创意与出价；我们押注 AI 拿不走的部分——供给关系、结算信任、数据闭环、撮合定价权。')

# ---------- 9. 重排页序 ----------
def idx_of(kw):
    for i, s in enumerate(prs.slides):
        if kw in slide_text(s):
            return i
    raise AssertionError(kw)


def relocate(el_kw, anchor_kw, after=True):
    xml_slides = prs.slides._sldIdLst
    ids = list(xml_slides)
    src = idx_of(el_kw)
    el = ids[src]
    xml_slides.remove(el)
    ids = list(xml_slides)
    anchor = idx_of(anchor_kw)
    pos = anchor + 1 if after else anchor
    xml_slides.insert(pos, el)


relocate('第四段 · Agent 市场', '第三段 · 全自动增长', after=True)
relocate('数据飞轮：真实转化回传', '品类 × 模型能力矩阵', after=True)
relocate('供给侧价值主张：媒体为什么选我们', '冷启动三步走', after=False)
relocate('结算与信用层：AI 大宗商品化', '商业模式与单位经济', after=False)

prs.save(SRC)
print('patched v13, slides =', len(Presentation(SRC).slides))
