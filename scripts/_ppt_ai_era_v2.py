# -*- coding: utf-8 -*-
# _ppt_ai_era_v2.py —— 第二轮内容修订（2026-11-01，针对"大而全/双塔/激励没讲透"反馈）
# 改动：① 双塔→三塔统一(4处) ② P5 激励点睛 ③ 新增核心页「巨头被冲击，缝隙里长出来」(P8之后)
#       ④ 删除大而全的"AI 增长四方向"页(信息并入四段演进页注脚) ⑤ GEO 页补信源自营一句
import copy, io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from pptx import Presentation
from pptx.oxml.ns import qn

PATH = r'D:\训练数据\AppLink—下一代广告基础设施（商业计划书）4_ai_era.pptx'
p = Presentation(PATH)
log = []

def sh_text(sh):
    return sh.text_frame.text if sh.has_text_frame else ''

def find_all(needle):
    return [(i, sh) for i, s in enumerate(p.slides) for sh in s.shapes if needle in sh_text(sh)]

def repl_any(needle, old, new, tag):
    hits = find_all(needle)
    if not hits:
        log.append('[MISS] ' + tag)
        return
    i, sh = hits[0]
    for para in sh.text_frame.paragraphs:
        if old in ''.join(r.text for r in para.runs):
            for r in para.runs:
                if old in r.text:
                    r.text = r.text.replace(old, new)
                    log.append(f'[OK] {tag} (P{i+1})')
                    return
            full = ''.join(r.text for r in para.runs).replace(old, new)
            para.runs[0].text = full
            for r in para.runs[1:]:
                r.text = ''
            log.append(f'[OK-merge] {tag} (P{i+1})')
            return
    log.append('[MISS-inner] ' + tag)

# ── ① 双塔 → 三塔（代码实况：ESMM 三塔 pCTR×pCVR×pLTV）────────────────
repl_any('ESMM 双塔（CTR + CVR 联合预估）', 'ESMM 双塔（CTR + CVR 联合预估）',
         'ESMM 三塔（CTR + CVR + LTV 联合预估）', 'P3·三塔')
repl_any('双塔模型（CTR + CVR 联合预估）', '双塔模型（CTR + CVR 联合预估）',
         '三塔模型（CTR + CVR + LTV 联合预估）', 'P4·三塔')
repl_any('ESMM 双塔，自有真实日志训练', 'ESMM 双塔，自有真实日志训练',
         'ESMM 三塔，自有真实日志训练', 'P7表·三塔')
repl_any('ESMM 双塔 · S2S HMAC', 'ESMM 双塔', 'ESMM 三塔', 'P31·三塔')

# ── ② P5 激励点睛：核心区别行改成巨头对比，激励卡改卖点 ────────────────
repl_any('核心区别：理解是为了此刻的抵达',
         '核心区别：理解是为了此刻的抵达，而不是为了永久的监视',
         '核心区别：巨头卖打扰（按曝光计价），我们卖意愿（按完成结算）——AI 合不出真人的主动选择',
         'P5·核心区别')
repl_any('激励视频本就是 3.0 形态',
         '激励视频本就是 3.0 形态：不打扰与变现不冲突，我们让这一刻更值钱',
         '不打扰与变现不冲突；真人完成才结算——激励/ai_task 就是平台的注意力凭证',
         'P5·激励卡')

# ── ③ 新增核心页：巨头被冲击，缝隙里长出来（克隆 P8 版式，插到 P8 之后）──
NEW_TITLE = '巨头的广告逻辑正被 AI 冲击——我们从缝隙里长出来'
if not any(NEW_TITLE in sh_text(sh) for s in p.slides for sh in s.shapes):
    src = p.slides[7]
    new = p.slides.add_slide(src.slide_layout)
    for shp in list(new.shapes):
        shp._element.getparent().remove(shp._element)
    for shp in src.shapes:
        new.shapes._spTree.append(copy.deepcopy(shp._element))
    # 克隆页必须补页面背景（否则白底白字）
    src_cSld = src._element.find(qn('p:cSld'))
    dst_cSld = new._element.find(qn('p:cSld'))
    bg = src_cSld.find(qn('p:bg'))
    if bg is not None and dst_cSld.find(qn('p:bg')) is None:
        dst_cSld.insert(0, copy.deepcopy(bg))
    # 移到 P8(idx7) 之后
    lst = p.slides._sldIdLst
    ids = list(lst)
    lst.remove(ids[-1])
    lst.insert(8, ids[-1])
    ns = p.slides[8]
    def set_whole(needle, text, tag):
        for sh in ns.shapes:
            if needle in sh_text(sh):
                tf = sh.text_frame
                para = tf.paragraphs[0]
                if para.runs:
                    para.runs[0].text = text
                    for r in para.runs[1:]:
                        r.text = ''
                for extra in tf.paragraphs[1:]:
                    for r in extra.runs:
                        r.text = ''
                log.append('[OK] ' + tag)
                return
        log.append('[MISS] ' + tag)
    set_whole('AI 带来结构性变化', NEW_TITLE, '新页·标题')
    set_whole('界面在消失', '巨头的三根柱子同时被侵蚀', '新页·①题')
    set_whole('ChatGPT 周活已达约 10 亿', '定向靠追踪（ATT / PIPL 收紧，agent 决策不看画像）；创意靠产能（生成式创意已大宗商品化）；结算靠曝光（机器流量 57.5% 击穿真实性）——三板斧同时贬值。', '新页·①文')
    set_whole('决策被代理', '缝隙：巨头做不了的三件事', '新页·②题')
    set_whole('过去比价、挑选、下单由人完成', '卖打扰的巨头给不出「真人意愿凭证」；既当运动员不敢当裁判（中立结算）；更不会为第三方 agent 做供给层——中立基础设施是它们的结构盲区，不是能力问题。', '新页·②文')
    set_whole('创意在泛滥', '冷启动不走巨头的路', '新页·③题')
    set_whole('过去创意稀缺', '不买流量、不拼销售：双角色工具簇互换 + ¥299 验证包 + 1:1.2 额度，先在巨头看不上的 AI 工具簇做密度、跑通真实闭环，再接外部供需。', '新页·③文')
    set_whole('需求侧已经付费', '突破重围的判断依据', '新页·④题')
    set_whole('新广告位上线不到 200 天', 'AppLovin 冷启动同样是先自有流量跑真模型（AXON 同路）——打法已被验证；我们的差异化是在同一打法上叠了验真与对账：AI 时代买量最怕的不是贵，是假。', '新页·④文')

# ── ④ 删除"AI 增长四方向"页（大而全，信息并入四段演进页）───────────────
del_idx = None
for i, s in enumerate(p.slides):
    if 'AI 增长产品的四个方向' in ''.join(sh_text(sh) for sh in s.shapes):
        del_idx = i
        break
if del_idx is not None:
    lst = p.slides._sldIdLst
    sldId = list(lst)[del_idx]
    rId = sldId.get(qn('r:id'))
    p.part.drop_rel(rId)
    lst.remove(sldId)
    log.append(f'[OK] 删除四方向页 (原P{del_idx+1})')
else:
    log.append('[MISS] 四方向页未找到')
# 四段演进页并入四方向结论
repl_any('终点：AI-native 竞价市场',
         '人、算法与 agent 同场撮合',
         '人、算法与 agent 同场撮合（AI 增长四方向——生成式创意/预测分析/对话营销/实时优化——分水岭都只剩一条：从自动化到自主决策）',
         'P11·四方向结论并入')
# 目录页章节描述同步
repl_any('四段演进 · 四方向', '四段演进 · 四方向 · 闭环 · 数据飞轮',
         '四段演进 · 闭环 · 数据飞轮', 'P2·目录')

# ── ⑤ GEO 页补信源自营 ────────────────────────────────────────────────
repl_any('自有站群 12 条 prompt 基线',
         '自有站群 12 条 prompt 基线已开跑',
         '信源自营（站群内容按可引用规范改造，自证方法论）→ 自有站群 12 条 prompt 基线已开跑',
         'P-GEO·信源')

p.save(PATH)
print('\n'.join(log))
print('SAVED, slides =', len(p.slides.__iter__.__self__._sldIdLst))
