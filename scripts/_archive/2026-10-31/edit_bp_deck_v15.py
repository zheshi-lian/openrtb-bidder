# -*- coding: utf-8 -*-
# v15：v14 的修复段因插页后索引整体 +1 打错了页。本脚本按【标题文本】定位页，重做溢出修复。
# 操作对象是 v14 输出的 _updated.pptx（新页与三处状态行已就位，保持不动）。
from pptx import Presentation
from pptx.util import Inches, Pt, Emu

F = r'C:\Users\Administrator\Desktop\AppLink — 下一代广告基础设施（商业计划书）3_updated.pptx'
prs = Presentation(F)

def find_slide(key):
    for i, s in enumerate(prs.slides):
        for sh in s.shapes:
            if sh.has_text_frame and key in sh.text_frame.text:
                return i, s
    return -1, None

def pagefix(key, reporter, fn):
    i, s = find_slide(key)
    print(f'{reporter}: slide {i+1}')
    fn(s)

# ── S20 商业化：两处正文加高 ──
def fix20(s):
    for sh in s.shapes:
        if not sh.has_text_frame: continue
        t = sh.text_frame.text.strip()
        if t.startswith('真实闭环数据不够'):
            sh.height = Inches(0.70); print('  S20 链条行加高')
        elif t.startswith('· AI 增长看板 / AI Creative Studio'):
            sh.height = Inches(1.25); print('  S20 工具先行加高')
pagefix('原顺序：数据不够', 'S20 商业化', fix20)

# ── S23 商业模式三栏：加高 + 中栏缩字号 ──
def fix23(s):
    hit = 0
    for sh in s.shapes:
        if not sh.has_text_frame: continue
        x, y = Emu(sh.left).inches, Emu(sh.top).inches
        t = sh.text_frame.text.strip()
        if abs(y - 2.8) < 0.35 and x < 2.0:
            sh.height = Inches(1.15); hit += 1
        elif abs(y - 3.07) < 0.35 and 4.0 < x < 6.0 and t.startswith('AI 增长看板'):
            sh.height = Inches(1.30)
            for p in sh.text_frame.paragraphs:
                for r in p.runs:
                    if r.font.size and r.font.size.pt > 11: r.font.size = Pt(10.5)
            hit += 1
        elif abs(y - 2.8) < 0.35 and x > 8.0:
            sh.height = Inches(1.15); hit += 1
    print('  S23 三栏修复:', hit)
pagefix('清算机制', 'S23 商业模式', fix23)

# ── S24 里程碑：缩 11→10 ──
def fix24(s):
    hit = 0
    for sh in s.shapes:
        if not sh.has_text_frame: continue
        x, y = Emu(sh.left).inches, Emu(sh.top).inches
        if abs(x - 7.5) < 0.2 and abs(y - 2.92) < 0.2 and sh.text_frame.text.strip().startswith('500 家'):
            for p in sh.text_frame.paragraphs:
                for r in p.runs:
                    if r.font.size and r.font.size.pt > 10: r.font.size = Pt(10)
            hit += 1
    print('  S24 里程碑缩字:', hit)
pagefix('天使轮融资', 'S24 融资', fix24)

# ── S25 团队页：标题行错乱重写 + 加高两处 ──
def fix25(s):
    hit = 0
    for sh in s.shapes:
        if not sh.has_text_frame: continue
        t = sh.text_frame.text.strip()
        if t.startswith('团队骨干与背景要求'):
            p = sh.text_frame.paragraphs[0]
            p.runs[0].text = '团队骨干与背景要求 · 种子期 4 人，后续扩工程 / 增长与客户成功 / 产品 / 合规顾问'
            for r in p.runs[1:]: r._r.getparent().remove(r._r)
            sh.height = Inches(0.40); hit += 1
        elif t == '平台已自研，可当场演示':
            sh.height = Inches(0.40); hit += 1
    print('  S25 标题行修复:', hit)
pagefix('团队骨干与背景要求', 'S25 团队', fix25)

prs.save(F)
print('saved.')
