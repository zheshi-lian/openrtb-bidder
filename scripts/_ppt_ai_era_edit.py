# -*- coding: utf-8 -*-
# _ppt_ai_era_edit.py —— AppLink BP 4_ai_era 版修订脚本（2026-11-01）
# 只改工作区副本 D:\训练数据\AppLink—下一代广告基础设施（商业计划书）4_ai_era.pptx
# 7 处修订：P7 eCPM′行 / P8 数据点加固 / 新增一页(真稀缺与三抓手) / P14 Agent行 /
#           P15 接通清单 / P23 GEO注 / P29 风险⑤。可重复跑（幂等：以替换是否命中为准）。
import copy, io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from pptx import Presentation
from pptx.util import Emu, Inches, Pt

PATH = r'D:\训练数据\AppLink—下一代广告基础设施（商业计划书）4_ai_era.pptx'
p = Presentation(PATH)
log = []

def sh_text(sh):
    return sh.text_frame.text if sh.has_text_frame else ''

def repl(sh, old, new, tag):
    """run 级替换；old 跨 run 时合并到首 run（保留首 run 格式）。"""
    for para in sh.text_frame.paragraphs:
        if old in ''.join(r.text for r in para.runs):
            for r in para.runs:
                if old in r.text:
                    r.text = r.text.replace(old, new)
                    log.append('[OK] ' + tag)
                    return True
            # 跨 run：合并整段到首 run
            full = ''.join(r.text for r in para.runs).replace(old, new)
            para.runs[0].text = full
            for r in para.runs[1:]:
                r.text = ''
            log.append('[OK-merge] ' + tag)
            return True
    log.append('[MISS] ' + tag + ' :: ' + old[:40])
    return False

def find_shape(slide, needle):
    for sh in slide.shapes:
        if needle in sh_text(sh):
            return sh
    return None

def table_setcell(tbl, row, col, new, tag):
    cell = tbl.rows[row].cells[col]
    old = cell.text
    para = cell.text_frame.paragraphs[0]
    if para.runs:
        para.runs[0].text = new
        for r in para.runs[1:]:
            r.text = ''
    else:
        cell.text = new
    # 清掉多余段落（单元格通常单段）
    for extra in cell.text_frame.paragraphs[1:]:
        for r in extra.runs:
            r.text = ''
    log.append('[OK] ' + tag + ' (旧: ' + old[:30] + ')')

# ── 修订1 · P7(idx6)：定价公式表加一行 eCPM′ 排序采纳状态 ─────────────
s7 = p.slides[6]
tbl7 = None
for sh in s7.shapes:
    if sh.has_table:
        tbl7 = sh.table
        break
if tbl7 is not None:
    have = any('shadow' in c.text for row in tbl7.rows for c in row.cells)
    if not have:
        last = tbl7.rows[len(tbl7.rows) - 1]._tr
        newtr = copy.deepcopy(last)
        last.addnext(newtr)
        table_setcell(tbl7, len(tbl7.rows) - 1, 0, 'eCPM′ 排序采纳', 'P7新行·因子')
        table_setcell(tbl7, len(tbl7.rows) - 1, 1, '效果排序替代纯竞价：排序权=定价权', 'P7新行·含义')
        table_setcell(tbl7, len(tbl7.rows) - 1, 2, '🔄 已实现 · shadow 双跑中（一致率达标后按垂类灰度切正赛，切换零代码、回滚秒级）', 'P7新行·状态')

# ── 修订2 · P8(idx7)：①补机器流量数据；④补 Perplexity 证伪 ────────────
s8 = p.slides[7]
sh = find_shape(s8, '→ 广告第一次长在答案里')
if sh is not None:
    repl(sh, '→ 广告第一次长在答案里',
         '机器流量已过半（Cloudflare 2026-06：自动化请求占网页流量 57.5%）。→ 广告第一次长在答案里', 'P8-①机器流量')
sh = find_shape(s8, '新广告位上线不到 200 天')
if sh is not None:
    repl(sh, '说明广告主已经愿意为“AI 场景里的注意力”付钱；中立基础设施缺位——这就是我们的位置。',
         'Perplexity 2026-02 已放弃广告、转向订阅——独立答案引擎卖广告被证伪，中立基础设施层才是空位。这就是我们的位置。', 'P8-④Perplexity')
if find_shape(s8, 'Perplexity 2026-02 已放弃广告') is None:
    sh2 = find_shape(s8, '新广告位上线不到 200 天')
    if sh2 is not None:
        # 引号形态可能不同：整段重写兜底
        para = sh2.text_frame.paragraphs[0]
        full = ''.join(r.text for r in para.runs)
        if 'Perplexity' not in full:
            import re
            full2 = re.sub(r'，说明广告主已经愿意为.*?这就是我们的位置。',
                           '；Perplexity 2026-02 已放弃广告、转向订阅——独立答案引擎卖广告被证伪，中立基础设施层才是空位。这就是我们的位置。', full)
            para.runs[0].text = full2
            for r in para.runs[1:]:
                r.text = ''
            log.append('[OK-regex] P8-④Perplexity')

# ── 修订3 · 新增一页（克隆 P8 版式，放 P9 之后）────────────────────────
NEW_TITLE = 'AI 时代的真稀缺：真人注意力与机器可读的供给'
exists_new = any(NEW_TITLE in sh_text(sh) for sl in p.slides for sh in sl.shapes)
if not exists_new:
    src = p.slides[7]
    new = p.slides.add_slide(src.slide_layout)
    for shp in list(new.shapes):
        shp._element.getparent().remove(shp._element)
    for shp in src.shapes:
        new.shapes._spTree.append(copy.deepcopy(shp._element))
    # 移到 P9(idx8) 之后
    lst = p.slides._sldIdLst
    ids = list(lst)
    lst.remove(ids[-1])
    lst.insert(9, ids[-1])
    ns = p.slides[9]
    def set_whole(needle, text, tag):
        sh = find_shape(ns, needle)
        if sh is None:
            log.append('[MISS] ' + tag)
            return
        tf = sh.text_frame
        para = tf.paragraphs[0]
        if para.runs:
            para.runs[0].text = text
            for r in para.runs[1:]:
                r.text = ''
        else:
            para.add_run().text = text
        for extra in tf.paragraphs[1:]:
            for r in extra.runs:
                r.text = ''
        log.append('[OK] ' + tag)
    set_whole('AI 带来结构性变化', NEW_TITLE, '新页·标题')
    set_whole('界面在消失', '机器流量过半：流量真实性成为稀缺资产', '新页·①题')
    set_whole('ChatGPT 周活已达约 10 亿', 'Cloudflare 2026-06：自动化请求占网页流量 57.5%，AI 代理流量一年增长约 78 倍。AI 能合成内容与曝光，但制造不出真人的一次真实互动。→ 已落地：traffic_class 流水列 + 广告主报表「真人曝光占比」；ai_task「真人完成任务才结算」=最接近注意力凭证的结算单位。', '新页·①文')
    set_whole('决策被代理', 'agent 决策链：广告必须能被机器调用', '新页·②题')
    set_whole('过去比价、挑选、下单由人完成', '用户下一次提问发生在 agent 里，不在网页上；巨头做自家闭环，不会为第三方 agent 做中立供给层。→ 已立项：《Agent 工具面广告协议》（Ads as Tools：MCP 工具面 + OpenRTB agent 扩展 + 效果分账），沙盒先行、Agent M1 作第一个客户端。', '新页·②文')
    set_whole('创意在泛滥', '排序权=定价权：效果排序替代纯竞价', '新页·③题')
    set_whole('过去创意稀缺', '创意无限的时代，稀缺的是「选得准 + 信得过」。eCPM′ =（质量度×出价）×交付×合规 − 体验成本，已实现、shadow 双跑中。→ 双跑一致率达标后按垂类灰度切正赛：切换零代码、回滚秒级，双跑报告脚本可复跑审计。', '新页·③文')
    set_whole('需求侧已经付费', '供给侧变现缺口：长尾媒体的 AI 时代变现包', '新页·④题')
    set_whole('新广告位上线不到 200 天', 'AI 绕过网站，最先饿死中小工具站的展示收入。→ AI 原生位三件套（ai_hint / ai_result / ai_task）打包为长尾媒体默认变现配置；媒体报表透出真人占比与 bot 拦截量，类 pay-per-crawl 计费列二期调研。', '新页·④文')

# ── 修订4 · P14(idx13→插入后14) 客户准入表 Agent API 行 ────────────────
s14 = p.slides[13 + 1]   # 新页插入后原 idx13 变 14
t14 = None
for sh in s14.shapes:
    if sh.has_table:
        t14 = sh.table
        break
if t14 is not None:
    for i, row in enumerate(t14.rows):
        if 'Agent API' in row.cells[0].text and 'RFC' not in row.cells[3].text:
            table_setcell(t14, i, 3, '协议 RFC 已立项（2026-10）：先沙盒与只读竞价数据，随 Auto-bid 逐步开放', 'P14·AgentAPI行')

# ── 修订5 · P15 接通清单 ② ─────────────────────────────────────────────
s15 = p.slides[14 + 1]
sh = find_shape(s15, 'eCPM′ 从双跑切正赛')
if sh is not None and '回滚秒级' not in sh_text(sh):
    repl(sh, '② eCPM′ 从双跑切正赛',
         '② eCPM′ 从双跑切正赛（前置：shadow 一致率达标 + 因子明细归因；切换零代码、回滚秒级）', 'P15·接通清单')

# ── 修订6 · P23 GEO 注 ────────────────────────────────────────────────
s23 = p.slides[22 + 1]
sh = find_shape(s23, 'GEO 就是这个入口上的 SEO')
if sh is not None and '不受其广告退出影响' not in sh_text(sh):
    repl(sh, '国内尚无成熟玩家。',
         '国内尚无成熟玩家。（注：Perplexity 已于 2026-02 转向订阅制——GEO 是「被 AI 答案引用」的生意，不受其广告退出影响。）', 'P23·GEO注')

# ── 修订7 · P29 风险⑤ ────────────────────────────────────────────────
s29 = p.slides[28 + 1]
sh = find_shape(s29, '四个风险')
if sh is not None:
    repl(sh, '四个风险，都有可验证的应对路径', '五个风险，都有可验证的应对路径', 'P29·标题')
if find_shape(s29, '开放 web 展示流量长期萎缩') is None:
    box = s29.shapes.add_textbox(Inches(1.1), Inches(6.32), Inches(11.1), Inches(0.75))
    tf = box.text_frame
    tf.word_wrap = True
    para = tf.paragraphs[0]
    r1 = para.add_run(); r1.text = '⑤ 开放 web 展示流量长期萎缩　'
    r2 = para.add_run(); r2.text = '对策：三条非展示收入线——真人互动凭证（ai_task/rewarded）+ agent 中立供给层（协议已立项）+ GEO 与结算层订阅；展示库存仅防御性保留。'
    for r, sz, b, col in ((r1, 12, True, 'F2C230'), (r2, 11, False, 'D6D6D6')):
        r.font.size = Pt(sz); r.font.bold = b; r.font.color.rgb = __import__('pptx.dml.color', fromlist=['RGBColor']).RGBColor.from_string(col)
    log.append('[OK] P29·风险⑤新增')

p.save(PATH)
print('\n'.join(log))
print('SAVED', PATH)
