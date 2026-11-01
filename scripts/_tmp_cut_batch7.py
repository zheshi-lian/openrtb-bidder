# -*- coding: utf-8 -*-
"""一次性脚本（批次 7）：server.js 里 eCPM' 域 6 条与品牌安全黑名单 3 条迁出。
锚点→锚点定位 + 唯一性/行数断言；从下往上删；不满足就放弃不写盘。
AD_SKU_CATALOG 保留在 server.js（启动播种要用），以 ctx 注入 routes_ecpm.js。
"""
import io, sys

SRC = 'server.js'

BLOCKS = [
    ('// ===== ⑤ 品牌安全黑名单（domain / keyword / bundle）=====',
     '// ── 短链接跳转：/s/ruankao → 落地页', 22,
     '// 品牌安全黑名单 GET|POST /api/bs/blacklist、DELETE /api/bs/blacklist/:id 已并入 routes_engine_ops.js',
     None),
    ('// ===== eCPM\' 引擎（对齐 BP_v7 §2.6 / §3.3 三层评测冷启动）=====',
     "app.get('/report'", 120,
     "require('./routes_ecpm')({ app, pool, ecpm, adSkuCatalog: AD_SKU_CATALOG });"
     " // eCPM′ 域 catalog/eval/evals/feedback/reset/rank（AD_SKU_CATALOG 留在 server.js：启动播种要用）",
     None),
    # catalog 单独一块（在文件靠前的位置），删掉后由 routes_ecpm 提供
    ('// 广告品类目录（供前端/文档对齐枚举', '// 管理员操作审计管道', 6,
     '// GET /api/ecpm/catalog 已随 eCPM′ 域外置至 routes_ecpm.js（AD_SKU_CATALOG 仍在本文件，启动播种要用）',
     None),
]

with io.open(SRC, 'r', encoding='utf-8') as f:
    lines = f.read().split('\n')

plan = []
for sa, ea, expect, note, sa2 in BLOCKS:
    s_list = [i for i, ln in enumerate(lines) if ln.startswith(sa)
              and (not sa2 or (lines[i + 1] or '').startswith(sa2))]
    e_list = [i for i, ln in enumerate(lines) if ln.startswith(ea)]
    if len(s_list) != 1 or len(e_list) != 1:
        print('ANCHOR NOT UNIQUE: start=%d end=%d (%s)' % (len(s_list), len(e_list), sa[:40])); sys.exit(1)
    s, e = s_list[0], e_list[0]
    if not (0 < e - s <= expect + 8):
        print('RANGE SUSPECT: %d..%d (%d lines) for %s' % (s + 1, e, e - s, sa[:40])); sys.exit(1)
    end = e
    while end - 1 > s and lines[end - 1].strip() == '':
        end -= 1
    print('block %d..%d (%d lines) | %s' % (s + 1, end, end - s, sa[:44]))
    plan.append((s, end, note))

for s, e, note in sorted(plan, key=lambda x: -x[0]):
    lines[s:e] = [note]

with io.open(SRC, 'w', encoding='utf-8') as f:
    f.write('\n'.join(lines))
print('written, lines=%d' % len(lines))
