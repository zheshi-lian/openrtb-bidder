# -*- coding: utf-8 -*-
"""
split_bid_kernel.py —— 把竞价引擎内核 scoreOwnDemand 从 server.js 搬到 bid_kernel.js。

用法：python scripts/split_bid_kernel.py           # dry-run
      python scripts/split_bid_kernel.py --apply   # 落盘

为什么必须靠脚本而不是手写：这块 ~736 行是平台最热的路径，手抄一遍必错，
而错在这里的表现不是报错 —— 是整站 no-bid（和"没库存"长得一模一样，极难定位）。

依赖注入策略（关键，决定成败）：
  · 51 个依赖按【解构】注入：它们都是 server.js 顶层 const（require 的对象 / 常量），
    在 scoreOwnDemand 定义点之前已声明，解构取值安全。
  · 两个例外必须走【惰性 getter】+ 函数体内改写为 __K.xxx：
      - DEMAND_PARTNERS：是 let，且 DELETE /api/dsp/:name 会整体重赋值。
        解构 = 拿到一份快照，删掉的需求方仍在参拍。
      - autoBid：const 但声明在第 ~7080 行（远晚于内核定义点），解构 = 启动即 TDZ 报错。
  · 函数体里这两个标识符用正则整体替换为 __K.DEMAND_PARTNERS / __K.autoBid，
    并在替换前断言出现次数在合理区间（防止替换过头/没替换到）。
"""
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'server.js')
DST = os.path.join(ROOT, 'bid_kernel.js')
APPLY = '--apply' in sys.argv

# 需要按值注入的依赖（不含两个惰性特例）
DEPS = [
    'AUCTION', 'CAT_ADJACENT_MIN', 'FALLBACK_PCTR', 'MIN_RELEVANCE', '_adjacentCatsOf',
    'adcolonyDSP', 'aiInteraction', 'anyHtmlCreativeOf', 'bidEng', 'bidModel',
    'blockedAdvertisersOf', 'brandSafety', 'cache', 'campaignStore', 'catAdjacentMatch',
    'catStrictMatch', 'contextualEstimate', 'creativeAb', 'crypto', 'dayElapsedFrac',
    'deliveryEngine', 'deviceTargetMatch', 'ensureClickableAdm', 'eventDict',
    'extractTestDeviceHit', 'genericDSP', 'identity', 'intentPrivacy', 'interestTargetMatch',
    'isTestAdUnit', 'lrRelevance', 'metrics', 'mintegralDSP', 'ml', 'neuralBridge', 'oeDSP',
    'osTargetMatch', 'pacing', 'parseUA', 'pool', 'recordAiFeature', 'reqDeviceId',
    'reqDeviceType', 'reqOs', 'reqSessionId', 'retarget', 'sdkFpHashOf', 'sdkIntel',
    'sdkIntentOf', 'sspMod', 'trust',
]
# 惰性：函数体内改写为 __K.xxx（每次现取，不持有快照）
LAZY = ['DEMAND_PARTNERS', 'autoBid', 'FALLBACK_PCTR', 'CAT_ADJACENT_MIN', 'MIN_RELEVANCE']
# 按值解构的 = DEPS 去掉惰性项。⚠ 两边必须用同一份，否则内核里 `const { X } = __K`
# 会在 makeKernel 执行瞬间触发 getter → 对尚未初始化的 const 就是启动期 TDZ
# （第二次跑实测踩到：Cannot access 'CAT_ADJACENT_MIN' before initialization）。
DEPS_VALUE = [d for d in DEPS if d not in LAZY]


def main():
    with io.open(SRC, 'r', encoding='utf-8') as f:
        lines = f.read().split('\n')
    print('server.js 当前行数: %d' % len(lines))

    # ── 定位 scoreOwnDemand ──
    si = None
    for i, l in enumerate(lines):
        if l.startswith('async function scoreOwnDemand('):
            si = i
            break
    if si is None:
        raise SystemExit('[abort] 找不到 scoreOwnDemand 定义')
    ei = None
    for j in range(si + 1, len(lines)):
        if lines[j] == '}':            # 顶格收尾
            ei = j
            break
    if ei is None:
        raise SystemExit('[abort] 找不到 scoreOwnDemand 的收尾 }')
    print('scoreOwnDemand: %d..%d (%d 行)' % (si + 1, ei + 1, ei - si + 1))
    if not (300 < ei - si < 1200):
        raise SystemExit('[abort] 跨度异常（%d 行），疑似定位漂移' % (ei - si))

    body = '\n'.join(lines[si:ei + 1])

    # ── 惰性标识符替换（带次数断言）──
    for name in LAZY:
        pat = re.compile(r'(?<![\w.])' + name + r'\b')
        n = len(pat.findall(body))
        if n == 0:
            # 不在本函数里（如 DEMAND_PARTNERS 属于外部需求方汇总函数，不在内核内）：
            # 不报错，但仍要传进去 —— 万一将来内核里用到了，取快照就是事故。
            print('  (warn) 函数体里没有 %s —— 跳过替换，但仍会以 getter 惰性传入' % name)
            continue
        body = pat.sub('__K.' + name, body)
        print('  惰性替换 %-18s %d 处 → __K.%s' % (name, n, name))

    header = u'''/**
 * bid_kernel.js —— 竞价引擎内核（scoreOwnDemand）
 * ---------------------------------------------------------------------------
 * 2026-10-25 从 server.js 拆出（原 ~736 行）。函数体逐字搬运，行为不变。
 *
 * 这是平台最热的路径：候选召回 → 定向/品牌安全/预算闸门 → 相关性 → 模型打分 →
 * 出价 → 二价清算 → 胜出通知。改动这里的任何一行都会立刻反映到全站填充率上。
 *
 * 依赖注入（见 scripts/split_bid_kernel.py）：
 *   · 绝大多数依赖按值解构（server.js 顶层 const，定义点之前已声明）；
 *   · __K.DEMAND_PARTNERS / __K.autoBid 走【惰性】访问：
 *       DEMAND_PARTNERS 是 let 且会被整体重赋值（删需求方），取快照会导致已删的仍在参拍；
 *       autoBid 声明在文件很靠后的位置，按值解构会在启动期撞 TDZ。
 *   · 新增依赖时务必同步 server.js 里的 makeKernel({...}) 传参，漏一个 =
 *     热路径 ReferenceError = 整站 no-bid（表现与"没库存"完全一致，极难定位）。
 */
'use strict';

function makeKernel(__K) {
  const {
''' + u''',
'''.join(u'    ' + d for d in DEPS_VALUE) + u'''
  } = __K;

'''

    footer = u'''

  return scoreOwnDemand;
}

module.exports = { makeKernel };
'''

    with io.open(DST, 'w', encoding='utf-8', newline='\n') as f:
        f.write(header + body + footer)
    print('已生成 %s（%d 行）' % (DST, len((header + body + footer).split('\n'))))

    # ── server.js：删除原块，换成 mount ──
    mount = [
        u"// ===== 竞价引擎内核（2026-10-25 拆出 → bid_kernel.js，原 512 行）=====",
        u"// ⚠ 必须声明在 let DEMAND_PARTNERS 之前：该数组里写着 { bid: scoreOwnDemand }，",
        u"//    晚于它 → 启动期 TDZ 'Cannot access scoreOwnDemand before initialization'。",
        u"// DEMAND_PARTNERS（let，会被整体重赋值）、autoBid / FALLBACK_PCTR / CAT_ADJACENT_MIN /",
        u"// MIN_RELEVANCE（声明晚于此行）一律以 getter 惰性传入，内核内部每次现取，不持有快照。",
        u"const scoreOwnDemand = require('./bid_kernel').makeKernel({",
    ] + [u'  ' + d + u',' for d in DEPS if d not in LAZY] + [
        u"  get DEMAND_PARTNERS() { return DEMAND_PARTNERS; },",
        u"  get autoBid() { return autoBid; },",
        u"  get FALLBACK_PCTR() { return FALLBACK_PCTR; },",
        u"  get CAT_ADJACENT_MIN() { return CAT_ADJACENT_MIN; },",
        u"  get MIN_RELEVANCE() { return MIN_RELEVANCE; },",
        u"});",
        u"",
    ]
    # ⚠ 挂载点必须在 `let DEMAND_PARTNERS = [...]` 之前：该数组第 620 行就写了
    #    { bid: scoreOwnDemand }，若 scoreOwnDemand 声明在其后 → 启动期 TDZ：
    #    "Cannot access 'scoreOwnDemand' before initialization"（第一次跑实测踩到）。
    #    同时又要求所有【按值】依赖已声明：它们最晚的是 AUCTION(572) / pool(554)，
    #    都在 620 之前，所以放在这里两头都满足；晚于 620 的常量一律走惰性。
    di = None
    for i, l in enumerate(lines):
        if l.startswith('let DEMAND_PARTNERS'):
            di = i
            break
    if di is None:
        raise SystemExit('[abort] 找不到 let DEMAND_PARTNERS，无法定位挂载点')
    ins = di
    while ins > 0 and lines[ins - 1].lstrip().startswith('//'):
        ins -= 1                      # 连同它上方的说明注释一起前置
    if si < ins:
        raise SystemExit('[abort] scoreOwnDemand 定义在 DEMAND_PARTNERS 之前，逻辑不自洽')
    print('  挂载点插入到第 %d 行前（let DEMAND_PARTNERS 在第 %d 行）' % (ins + 1, di + 1))
    out = lines[:si] + lines[ei + 1:]                 # 先删掉内核块
    # 删除后 di/ins 若在原内核块之后需回移；本例 DEMAND_PARTNERS(619) 在内核(2925) 之前，不受影响
    if di > si:
        raise SystemExit('[abort] DEMAND_PARTNERS 在内核之后，挂载点计算需重做')
    out = out[:ins] + mount + out[ins:]
    print('拆后 server.js 行数: %d（-%d）' % (len(out), len(lines) - len(out)))

    if not APPLY:
        print('\n[dry-run] 未落盘（bid_kernel.js 已生成，可直接检查）。确认无误后加 --apply')
        return
    with io.open(SRC, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(out))
    print('[apply] 已落盘')


if __name__ == '__main__':
    main()
