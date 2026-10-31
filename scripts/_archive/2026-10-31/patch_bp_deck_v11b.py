# -*- coding: utf-8 -*-
r"""
v11b 补丁：在「对标 AppLovin」页底部补一行最关键的结构性区别。
只改这一处，不动页序；不依赖其它脚本（工具函数内联，避免导入时执行顶层代码）。
用法： python patch_bp_deck_v11b.py
"""
import copy
from lxml import etree
from pptx import Presentation
from pptx.util import Emu
from pptx.dml.color import RGBColor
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


def tb(slide, x, y, w, h, lines, size=13, color=SOFT, bold=False):
    sh = slide.shapes.add_textbox(Emu(int(x)), Emu(int(y)), Emu(int(w)), Emu(int(h)))
    sh.text_frame.word_wrap = True
    set_lines(sh, lines, size, color, bold)
    return sh


prs = Presentation(SRC)
slides = list(prs.slides)

# 定位「对标 AppLovin」页
target = None
for s in slides:
    txt = ' '.join(sh.text_frame.text for sh in s.shapes if sh.has_text_frame)
    if '对标 AppLovin' in txt and '机会主义读法' in txt:
        target = s
        break
assert target is not None, '未找到对标 AppLovin 页'

LINE = ('最关键的结构性区别：他们用「自有资产换位置」（自有游戏 + MAX + Adjust）；'
        '我们用「中立服务换信任」（不自营、不赚价差、同场同规则）——两条路通向同一个结果：客户要的是增长（§4.10.0）。')
tb(target, 1.11 * IN, 6.60 * IN, 11.11 * IN, 0.45 * IN, LINE, 11.5, AMBER)

prs.save(SRC)
print('patched ->', SRC)
