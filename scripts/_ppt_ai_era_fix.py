# -*- coding: utf-8 -*-
# _ppt_ai_era_fix.py —— 修复目检发现的两处问题（2026-11-01）
# ① 新克隆页(idx9)缺页面背景：白底上白字标题不可见 → 从 P8 拷贝 p:bg；①②③④正文超框 → 缩短。
# ② P30(idx29) 风险⑤文本框与③卡片重叠 → 下移到卡片底缘之下、缩为一行 10pt。
import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import copy
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.oxml.ns import qn

PATH = r'D:\训练数据\AppLink—下一代广告基础设施（商业计划书）4_ai_era.pptx'
p = Presentation(PATH)
log = []

# ── ① 新页补背景 + 缩文 ────────────────────────────────────────────────
src, dst = p.slides[7], p.slides[9]
src_cSld = src._element.find(qn('p:cSld'))
dst_cSld = dst._element.find(qn('p:cSld'))
if dst_cSld.find(qn('p:bg')) is None:
    bg = src_cSld.find(qn('p:bg'))
    if bg is not None:
        dst_cSld.insert(0, copy.deepcopy(bg))
        log.append('[OK] 新页 p:bg 已拷贝')
    else:
        log.append('[MISS] 源页也无 p:bg（背景在母版）')

def set_text(needle, text, tag):
    for sh in dst.shapes:
        if sh.has_text_frame and needle in sh.text_frame.text:
            para = sh.text_frame.paragraphs[0]
            if para.runs:
                para.runs[0].text = text
                for r in para.runs[1:]:
                    r.text = ''
            for extra in sh.text_frame.paragraphs[1:]:
                for r in extra.runs:
                    r.text = ''
            log.append('[OK] ' + tag)
            return
    log.append('[MISS] ' + tag)

set_text('Cloudflare 2026-06：自动化请求占网页流量 57.5%，AI 代理流量',
         '自动化请求已占网页流量 57.5%（Cloudflare 2026-06）。AI 能合成曝光，制造不出真人的真实互动。→ 已落地：报表「真人曝光占比」；ai_task「完成任务才结算」=注意力凭证。', '新页·①文缩短')
set_text('用户下一次提问发生在 agent 里，不在网页上；巨头做自家闭环',
         '用户下一次提问发生在 agent 里；巨头做自家闭环，第三方 agent 缺中立供给层。→ 已立项：Agent 工具面广告协议（MCP 工具面 + OpenRTB 扩展 + 效果分账），沙盒先行。', '新页·②文缩短')
set_text('创意无限的时代，稀缺的是「选得准 + 信得过」。eCPM′ =（质量度×出价）',
         '创意无限的时代，稀缺的是「选得准 + 信得过」。eCPM′ 已实现、shadow 双跑中 → 一致率达标后按垂类灰度切正赛：零代码、可回滚、可审计。', '新页·③文缩短')
set_text('AI 绕过网站，最先饿死中小工具站的展示收入。→ AI 原生位三件套（ai_hint / ai_result / ai_task）',
         'AI 绕过网站，最先饿死中小工具站的展示收入。→ ai_hint / ai_result / ai_task 三件套打包为长尾媒体默认变现配置，媒体报表透出真人占比。', '新页·④文缩短')

# ── ② P30 风险⑤下移缩字 ───────────────────────────────────────────────
s30 = p.slides[29]
for sh in s30.shapes:
    if sh.has_text_frame and '开放 web 展示流量长期萎缩' in sh.text_frame.text:
        sh.top = Inches(6.98)
        sh.height = Inches(0.45)
        tf = sh.text_frame
        tf.word_wrap = False
        para = tf.paragraphs[0]
        full = ''.join(r.text for r in para.runs)
        # 重写为一行短版
        if para.runs:
            para.runs[0].text = '⑤ 开放 web 展示流量长期萎缩　'
            para.runs[1].text = '对策：真人互动凭证（ai_task/rewarded）+ agent 中立供给层（已立项）+ GEO/结算层订阅——展示仅防御保留。'
            for r in para.runs[2:]:
                r.text = ''
            for r in para.runs:
                r.font.size = Pt(10)
        log.append('[OK] P30·⑤下移缩字')
        break

p.save(PATH)
print('\n'.join(log))
print('SAVED')
