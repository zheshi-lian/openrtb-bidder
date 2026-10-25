# -*- coding: utf-8 -*-
"""
split_dsp_domain.py —— 把需求方（DSP）域 21 条路由从 server.js 拆到 routes_dsp.js。

用法：python scripts/split_dsp_domain.py           # dry-run
      python scripts/split_dsp_domain.py --apply   # 落盘

要点：
  · 按【内容标记】定位，不靠硬编码行号。
  · 四个块分布在 server.js 四处，逐个断言边界后删除。
  · 挂载点放在【最后一个块】的原位置 —— 这样 ksDSP/oeDSP/mintegralDSP/adcolonyDSP/
    TEST_AD_UNIT_IDS 等依赖都已声明完毕，不会出现"挂载时变量还是 undefined"。
    这些路由之间没有路径冲突，注册顺序的前移不影响匹配。
  · DEMAND_PARTNERS 的重赋值只能通过回调（removePartner）走 server.js + sspMod.syncDemand。
"""
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'server.js')
APPLY = '--apply' in sys.argv

BLOCKS = [
    ('A dsp-active', '// Fix-04：首页文案的实时真源', '// 竞价快照自检（admin，只读）'),
    ('B demand-adapters', '// ===== 快手磁力引擎 开放平台 · DSP/买量侧 接入（脚手架）=====', '// 媒体方曝光上报（由 pub_sdk.js 自动调用）'),
    ('C dsp-register', '// ===== 需求方(DSP)持久化注册（③ 真实需求方连接）=====', '// ===== 对账/结算/报表域'),
    ('D waterfall', '// ===== ② Waterfall：需求源排序 + 分国家底价 =====', '// ===== P2 媒体侧 Waterfall'),
]

MOUNT = [
    "// ===== 需求方（DSP）域：座席状态 / 三方买量适配器 / 需求方注册 / 需求源编排 =====",
    "// 2026-10-25 拆出 → routes_dsp.js（21 条路由）。挂载点刻意放在原最后一块的位",
    "// 置：ksDSP/oeDSP/mintegralDSP/adcolonyDSP 等依赖在此处才全部声明完毕。",
    "require('./routes_dsp').mount({ app, pool, security, publisherOrApiKey,",
    '  AUCTION, EXTERNAL_DSP_ON, EXTERNAL_DSP_SIM_ON, TEST_AD_UNIT_IDS, TEST_DEVICE_IDS,',
    '  ksDSP, oeDSP, genericDSP, mintegralDSP, adcolonyDSP,',
    '  // DEMAND_PARTNERS 是 server.js 的 let 数组：整体重赋值时 routes_ssp 那份引用',
    '  // 不会跟着变，必须经下面的回调重赋值 + sspMod.syncDemand，否则删掉的需求方仍在参拍。',
    '  listPartners: () => DEMAND_PARTNERS,',
    '  addPartner: (p) => { if (!DEMAND_PARTNERS.find(x => x.name === p.name)) DEMAND_PARTNERS.push(p); },',
    '  removePartner: (n) => { DEMAND_PARTNERS = DEMAND_PARTNERS.filter(p => p.name !== n); sspMod.syncDemand(DEMAND_PARTNERS); } });',
    '',
]


def main():
    with io.open(SRC, 'r', encoding='utf-8') as f:
        lines = f.read().split('\n')
    print('server.js 当前行数: %d' % len(lines))

    spans = []
    for label, start, end in BLOCKS:
        si = ei = None
        for i, l in enumerate(lines):
            if l.startswith(start):
                si = i
                break
        if si is None:
            raise SystemExit('[abort] %s: 找不到起始标记 %r' % (label, start))
        for j in range(si + 1, len(lines)):
            if lines[j].startswith(end):
                ei = j
                break
        if ei is None:
            raise SystemExit('[abort] %s: 找不到结束标记 %r' % (label, end))
        # 安全闸：块不能吞掉别的路由（块内出现 app.get/post 之外的顶层结构风险由行数上限兜底）
        if ei - si > 130:
            raise SystemExit('[abort] %s 跨度 %d 行，超出预期，疑似定位漂移' % (label, ei - si))
        spans.append((si, ei, label))
        print('  %-18s %d..%d (%d 行)' % (label, si + 1, ei, ei - si))

    # 从后往前删，避免前面的删除影响后面的索引
    out = list(lines)
    for si, ei, label in sorted(spans, reverse=True):
        del out[si:ei]

    # 挂载点放在最后一个块的原位置：最后一个块 = spans 里 si 最大的那个。
    # ⚠ 必须扣掉【排在它前面、已被删除的块】的行数，否则插入点会向后漂移，
    #   插进别的路由处理函数中间（第一次跑就踩了这个：插进了 reachFrequency 的 handler 里）。
    last_si = max(s[0] for s in spans)
    removed_before = sum(ei - si for si, ei, _ in spans if si < last_si)
    ins = last_si - removed_before
    # 安全闸：插入点必须不是缩进代码行（即该行不是以空白开头），否则就是插进了某个块内部
    probe = out[ins] if ins < len(out) else ''
    if probe[:1] in (' ', '\t'):
        raise SystemExit('[abort] 插入点落在缩进代码内部（第 %d 行：%r），疑似定位漂移' % (ins + 1, probe[:60]))
    print('  挂载点插入到第 %d 行前（原 %d，扣除前序删除 %d 行）' % (ins + 1, last_si + 1, removed_before))
    out[ins:ins] = MOUNT

    print('拆后行数: %d（-%d）' % (len(out), len(lines) - len(out)))
    if not APPLY:
        print('\n[dry-run] 未落盘。确认无误后加 --apply')
        return
    with io.open(SRC, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(out))
    print('[apply] 已落盘')


if __name__ == '__main__':
    main()
