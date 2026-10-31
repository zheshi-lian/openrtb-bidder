# -*- coding: utf-8 -*-
r"""
v12b 补丁：修区号、修重叠、统一收入线编号、结尾页改增长口径。
（不重排页码；工具函数内联，避免导入触发脚本顶层逻辑）
"""
import copy
from lxml import etree
from pptx import Presentation
from pptx.util import Emu
from pptx.oxml.ns import qn

SRC = r'd:\训练数据\AI广告\openrtb-bidder\AppLink — 下一代广告基础设施（商业计划书）2.pptx'
WHITE, BLUE, AMBER, GRAY, SOFT, DIM = 'FFFFFF', '3B82F6', 'F59E0B', '94A3B8', 'CBD5E1', '64748B'
FONT = 'Noto Sans SC'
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


prs = Presentation(SRC)
S = list(prs.slides)

# P3 底部补充：下移避免与第 5 条要点重叠
sh = find(S[2], '商业化不必等竞价闭环')
if sh:
    set_lines(sh, ['9｜商业化不必等竞价闭环：AI 增长看板 + AI Creative Studio 吃公开数据与客户自带数据，今天就能开始卖（§6.9）',
                   '10｜AI 增长四方向已对齐：生成式创意 / 预测性分析 / 对话式营销（反向做）/ 实时动态优化（§7.9）'], 10, DIM)
    move(sh, y=6.82 * IN, h=0.55 * IN)

# 新页区号统一到 01 段
sh = find(S[4], '冷启动 · 新顺序')
if sh:
    set_lines(sh, '01 · 商业化路径', 14, BLUE)
sh = find(S[5], 'AI 增长工作台')
if sh and len(sh.text_frame.text) < 30:
    set_lines(sh, '01 · AI 增长工作台', 14, BLUE)

# 商业模式：收入线编号统一
sh = find(S[18], '收入线（唯一规模化）')
if sh:
    set_lines(sh, '收入线 1（唯一规模化）', 14, WHITE, True)

# 结尾页：改增长口径
sh = find(S[20], '广告不再强行插入')
if sh:
    set_lines(sh, '增长不该靠人盯。', 40, WHITE, True)
sh = find(S[20], '而是在被需要的时刻抵达')
if sh:
    set_lines(sh, ['广告主只需要给出：目标 + 预算。',
                   '剩下的交给引擎 —— 让增长发生'], 20, WHITE)
sh = find(S[20], '下一代广告基础设施')
if sh:
    set_lines(sh, 'AppLink · AI 驱动的全自动增长平台', 14, GRAY)

prs.save(SRC)
print('patched, pages =', len(prs.slides))
