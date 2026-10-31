# -*- coding: utf-8 -*-
# AppLink BP v3 → v4（2026-10-25）：
#   ① 新增「AI 增长引擎闭环」页（洞察→建议→体检→执行→归档 五步链 + Copilot + 一句话），插到第 12 页后
#   ② 第 21 页三张卡状态行同步（情报+体检 / 语料库 / 实验闭环）
#   ③ 修溢出真伤：S20 两处、S23 三栏正文、S24 里程碑、S25 两处标题行；标题框 12.58→11.11 收进画布
# 设计语言完全继承：bg 0F172A / 卡 1E293B / 顶条三色 3B82F6·F59E0B·94A3B8 / Noto Sans SC
import copy, shutil, unicodedata
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn

SRC = r'C:\Users\Administrator\Desktop\AppLink — 下一代广告基础设施（商业计划书）3.pptx'
DST = r'C:\Users\Administrator\Desktop\AppLink — 下一代广告基础设施（商业计划书）3_updated.pptx'
shutil.copyfile(SRC, DST)
prs = Presentation(DST)

FONT = 'Noto Sans SC'
BG = RGBColor(0x0F, 0x17, 0x2A)
CARD = RGBColor(0x1E, 0x29, 0x3B)
BLUE = RGBColor(0x3B, 0x82, 0xF6)
AMBER = RGBColor(0xF5, 0x9E, 0x0B)
GRAY = RGBColor(0x94, 0xA3, 0xB8)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
BODY = RGBColor(0xCB, 0xD5, 0xE1)
MUTED = RGBColor(0x64, 0x74, 0x8B)

def set_bg(slide):
    bg = slide.background
    bg.fill.solid()
    bg.fill.fore_color.rgb = BG

def box(slide, x, y, w, h, fill=None):
    sh = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    sh.shadow.inherit = False
    if fill is None:
        sh.fill.background()
    else:
        sh.fill.solid(); sh.fill.fore_color.rgb = fill
    sh.line.fill.background()
    return sh

def text(slide, x, y, w, h, runs, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, space_after=None):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    if isinstance(runs, tuple): runs = [runs]
    for i, (t, size, color, bold) in enumerate(runs):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        if space_after is not None: p.space_after = Pt(space_after)
        r = p.add_run(); r.text = t
        r.font.name = FONT; r.font.size = Pt(size); r.font.bold = bold; r.font.color.rgb = color
        r.font._rPr.set('lang', 'zh-CN')
        ea = r.font._rPr.makeelement(qn('a:ea'), {'typeface': FONT}); r.font._rPr.append(ea)
    return tb

# ── ① 新增闭环页 ─────────────────────────────────────────────
src = prs.slides[11]
slide = prs.slides.add_slide(src.slide_layout)
set_bg(slide)
text(slide, 1.11, 0.69, 5.56, 0.39, ('04 · 产品 · 闭环', 14, BLUE, False))
text(slide, 1.11, 1.11, 11.11, 0.69, ('AI 增长引擎闭环：从「看见问题」到「自己执行」', 28, WHITE, True))
box(slide, 1.11, 2.08, 11.11, 0.012, fill=CARD)

steps = [
    ('① 洞察·归因', '✅ 已上线', BLUE,
     '指标环比掉 15%+ 才报；归因到国家 / 形态 / 时段并给贡献占比；样本不足只说不足，不编趋势。'),
    ('② 建议·深链', '✅ 已上线', BLUE,
     '每条建议必须带 evidence（两数对比）与深链直达对应工作台；调预算类可一键预览→确认执行。'),
    ('③ 体检·判决', '✅ 10-25 上线', AMBER,
     '锚点 CPA 取保本线与历史×0.8 的紧者；3× 数据门 → 成本带 1 / 1.5×；该杀该留该扩是算术不是感觉。'),
    ('④ 执行·护栏', '✅ 10-25 上线', AMBER,
     '预算阶梯单次 ±50% 硬上限；每步 dry_run 预览 → 本人二次确认 → 逐笔审计、可回滚。'),
    ('⑤ 归档·资产', '✅ 10-25 上线', GRAY,
     '实验假设按 ICE 排序、单变量强制、结论归档攒胜率；赢家素材与评论异议回灌语料库。'),
]
CW, GAP, Y, CH = 2.08, 0.18, 2.30, 2.72
for i, (t, chip, col, body) in enumerate(steps):
    x = 1.11 + i * (CW + GAP)
    box(slide, x, Y, CW, CH, fill=CARD)
    box(slide, x, Y, CW, 0.06, fill=col)
    text(slide, x + 0.16, Y + 0.20, CW - 0.32, 0.30, (t, 12.5, WHITE, True))
    text(slide, x + 0.16, Y + 0.56, CW - 0.32, 0.26, (chip, 10, col, False))
    text(slide, x + 0.16, Y + 0.92, CW - 0.32, CH - 1.06, (body, 10, BODY, False))
    if i < 4:
        text(slide, x + CW - 0.03, Y + CH / 2 - 0.16, 0.26, 0.3, ('→', 13, GRAY, True), align=PP_ALIGN.CENTER)

text(slide, 1.11, 5.22, 11.11, 0.32,
     ('↺ 飞轮在引擎内部也成立：⑤ 的胜出素材与真实评论异议回灌 ② 的生成输入，每一轮实验都在加厚语料库。', 10.5, MUTED, False))
text(slide, 1.11, 5.72, 11.11, 0.34,
     ('增长 Copilot（灰度中）：只读全链数据、按白名单出提案——写操作永远回到 ④ 的人工确认，护栏先于自动化。', 10.5, MUTED, False))
text(slide, 1.11, 6.48, 11.11, 0.50,
     ('一句话：别人的 AI 增长停在「给建议」；这条链已上线到「可执行、可审计、可归档」——每一步本人只按一次确认，引擎绝不擅自改投放配置。',
      12, AMBER, True))

# 移到第 12 页之后（索引 12）
sldIdLst = prs.slides._sldIdLst
new_id = list(sldIdLst)[-1]
sldIdLst.remove(new_id)
sldIdLst.insert(12, new_id)

# ── ② 第 21 页（现为 22）三张卡状态行 ────────────────────────
s21 = prs.slides[21]
def replace_run(shape, new_text):
    for p in shape.text_frame.paragraphs:
        if p.runs:
            p.runs[0].text = new_text
            for r in p.runs[1:]: r._r.getparent().remove(r._r)
            return True
    return False
edits = {
    '📋 （情报能力 ✅ 已上线）': '📋（情报 + 体检 ✅ 已上线）',
    '📋 2026 Q4–2027 Q1（批量生成 ✅ 已上线）': '📋（批量生成 ✅ 语料库 ✅ 实验闭环 ✅）',
    '· 自动 A/B（creative_ab ✅）': '· 自动 A/B → 胜出组再生成 ✅',
}
n_edit = 0
for sh in s21.shapes:
    if sh.has_text_frame and sh.text_frame.text.strip() in edits:
        n_edit += replace_run(sh, edits[sh.text_frame.text.strip()])
print('slide21 edits:', n_edit)

# ── ③ 溢出修复 ──────────────────────────────────────────────
def shapes_at(slide, x, y, tol=0.3):
    out = []
    for sh in slide.shapes:
        if sh.has_text_frame and sh.left is not None:
            if abs(Emu(sh.left).inches - x) < tol and abs(Emu(sh.top).inches - y) < 0.35:
                out.append(sh)
    return out

# S20（现索引 19）
s20 = prs.slides[19]
for sh in s20.shapes:
    if sh.has_text_frame:
        t = sh.text_frame.text.strip()
        if t == '真实闭环数据不够 → 没有可信证据 → 广告主不敢把钱放进来 → 没有消耗 → 更没有闭环。':
            sh.height = Inches(0.70)
        elif t.startswith('· AI 增长看板 / AI Creative Studio'):
            sh.height = Inches(1.25)
# S23（现索引 22）三栏正文：缩 11.5→10.5 并加高
s23 = prs.slides[22]
for sh in s23.shapes:
    if not sh.has_text_frame: continue
    x, y = Emu(sh.left).inches, Emu(sh.top).inches
    t = sh.text_frame.text
    if abs(y - 2.8) < 0.35 and x < 2.0:      # 左栏 收入线
        sh.height = Inches(1.15)
    elif abs(y - 3.07) < 0.35 and 4.0 < x < 6.0:  # 中栏 工具收入线（真伤 80%）
        sh.height = Inches(1.25)
        for p in sh.text_frame.paragraphs:
            for r in p.runs:
                if r.font.size and r.font.size.pt > 11: r.font.size = Pt(10.5)
    elif abs(y - 2.8) < 0.35 and x > 8.0:    # 右栏 清算机制
        sh.height = Inches(1.15)
# S24（现索引 23）里程碑：缩 11→10
s24 = prs.slides[23]
for sh in s24.shapes:
    if sh.has_text_frame and sh.left is not None and abs(Emu(sh.left).inches - 7.5) < 0.2 and abs(Emu(sh.top).inches - 2.92) < 0.2:
        for p in sh.text_frame.paragraphs:
            for r in p.runs:
                if r.font.size and r.font.size.pt > 10: r.font.size = Pt(10)
# S25（现索引 24）两处标题行错乱：重写 + 加高
s25 = prs.slides[24]
fix25 = {
    '团队骨干与背景要求': '团队骨干与背景要求 · 种子期 4 人，后续扩工程 / 增长与客户成功 / 产品 / 合规顾问',
}
for sh in s25.shapes:
    if not sh.has_text_frame: continue
    t = sh.text_frame.text.strip()
    if t.startswith('团队骨干与背景要求'):
        for p in sh.text_frame.paragraphs:
            if p.runs:
                p.runs[0].text = fix25['团队骨干与背景要求']
                for r in p.runs[1:]: r._r.getparent().remove(r._r)
        sh.height = Inches(0.40)
    elif t == '平台已自研，可当场演示':
        sh.height = Inches(0.40)
# 全片：12.58 宽标题框收进画布（右缘 13.69 → 12.22）
n_title = 0
for sl in prs.slides:
    for sh in sl.shapes:
        if sh.has_text_frame and sh.left is not None and abs(Emu(sh.left).inches - 1.11) < 0.05 \
           and abs(Emu(sh.width).inches - 12.58) < 0.05 and Emu(sh.width).inches + Emu(sh.left).inches > 13.34:
            sh.width = Inches(11.11); n_title += 1
print('title boxes tightened:', n_title)

prs.save(DST)
print('saved:', DST, '| slides:', len(prs.slides))
