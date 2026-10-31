# -*- coding: utf-8 -*-
# _ppt_ai_era_v3.py —— 第三轮：把 product-spec #ai-engine 十节中最有说服力的证据精选进 PPT
# 原则：不开新页（BP 刚减过大而全），只做 3 处点睛；全量架构以指针形式给（product-spec.html#ai-engine）
import io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from pptx import Presentation

PATH = r'D:\训练数据\AppLink—下一代广告基础设施（商业计划书）4_ai_era.pptx'
p = Presentation(PATH)
log = []

def find(needle):
    for i, s in enumerate(p.slides):
        for sh in s.shapes:
            if sh.has_text_frame and needle in sh.text_frame.text:
                return i, sh
    return None, None

def repl(needle, old, new, tag):
    i, sh = find(needle)
    if sh is None:
        log.append('[MISS] ' + tag)
        return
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

# ① P4 现场验证清单：SDK 行补 SKAN/归因，追加引擎全量文档指针
repl('iOS / Android / Unity / Flutter / Web SDK 全栈',
     'iOS / Android / Unity / Flutter / Web SDK 全栈',
     'iOS / Android / Unity / Flutter / Web SDK 全栈 · SKAN 4.0 完整实现 · 6 种多触点归因（含 Shapley）\nAI 引擎十节全量架构 → product-spec.html#ai-engine（意图匹配→三塔→校准→Bid Shading→生命周期→闭环，逐一对应真实代码）',
     'P4·引擎指针')

# ② P17 数据飞轮：把"越跑越值钱"从口号换成时刻表
repl('飞轮闭环　接入 → 转化回传',
     '每一圈都在加厚护城河。',
     '每一圈都在加厚护城河（不是口号，是时刻表：行为回流 30s → 模型 SGD 更新 → 校准 refit 30min → 特征基线刷新 6h）。',
     'P17·飞轮时刻表')

# ③ P20 对标表 需求获取行：意图引擎补"怎么发现"
repl('意图引擎主动发现需求',
     '意图引擎主动发现需求',
     '意图引擎主动发现需求：LLM 爬 Reddit/HN/AppStore，命中上浮出价、未命中自动建 campaign',
     'P20表·需求获取')

p.save(PATH)
print('\n'.join(log))
print('SAVED')
