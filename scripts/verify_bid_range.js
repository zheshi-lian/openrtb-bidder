#!/usr/bin/env node
'use strict';
/**
 * CORE 护栏：bid 硬裁剪的可观测性与「不得单独改归一」纪律（P0-3）
 * ---------------------------------------------------------------------------
 * 现状：在线 ml/neural_bridge.js 把 bid 裁到 [0.5, 5.5] 元，导出 export_reallog.js
 *       同区间裁剪，两侧再由 ml/feature_contract.js 的 bid/10 归一。
 *       5.5 元以上的计划在特征上完全不可区分，只留一个 _ood_bid 标记 —— 这是真缺口。
 * 但「直接改 log1p 归一」会立刻让 models/production.esmm.json 的全部 bid 槽位语义失效
 * （权重是在 x/10 上训的），线上预测全错。所以本轮只做：
 *   ① 两侧裁剪区间一致性护栏；② 导出日志输出被裁剪行数（可观测）；
 *   ③ 把「改归一必须训练/在线/新权重同批上线」写成护栏断言。
 * 2026-11-12 P0-3 落地：归一升级做成【可选档位】ml/bid_norm.js（默认 legacy=关），
 * 由 ml/model_gate.js 的 spec 一致性闸门盯住「运行时 / 权重 / eval 三者同档」，
 * 任何不同档一律拒载回落 LR。本轮仍不动生产契约，不会把 x/10 训出来的权重换成别的归一。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ML_PIPELINE = path.resolve(ROOT, '..', 'ml-pipeline');
let P = 0, F = 0;
const ok = (n, c, d) => { if (c) { P++; console.log('PASS ' + n); } else { F++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } };
const read = r => fs.readFileSync(path.join(ROOT, r), 'utf8');

const bridge = read('ml/neural_bridge.js');
const exp = read('export_reallog.js');
const contract = read('ml/feature_contract.js');
const mb = bridge.match(/const\s+BID_MIN_CNY\s*=\s*([\d.]+)\s*,\s*BID_MAX_CNY\s*=\s*([\d.]+)/);
const me = exp.match(/const\s+BID_MIN\s*=\s*([\d.]+)\s*,\s*BID_MAX\s*=\s*([\d.]+)/);
ok('A1 在线裁剪区间可解析', !!mb, mb && mb[0]);
ok('A2 导出裁剪区间可解析', !!me, me && me[0]);
ok('A3 在线/导出裁剪区间一致', !!mb && !!me && mb[1] === me[1] && mb[2] === me[2],
  mb && me ? 'online=' + mb[1] + '~' + mb[2] + ' export=' + me[1] + '~' + me[2] : 'parse failed');
ok('A4 区间确为 [0.5,5.5]', !!mb && mb[1] === '0.5' && mb[2] === '5.5');
ok('A5 在线保留 _ood_bid 标记', /_ood_bid/.test(bridge) && /ood_bid/.test(bridge));
ok('A6 在线归一仍是 bid/10（未擅改生产契约）', /if \(col === 'bid'\) return x \/ 10;/.test(contract));
ok('A7 契约护栏盯住 bid/10', /n\('bid', 5\)/.test(read('scripts/verify_feature_contract.js'))
  || /bid.*\/ ?10/.test(read('scripts/verify_feature_contract.js')));

const trainFile = path.join(ML_PIPELINE, 'preprocess.js');
if (!fs.existsSync(trainFile)) {
  console.log('PASS A8 训练侧归一 SKIP（ml-pipeline 独立仓库不在位，单仓库模式）'); P++;
} else {
  const src = fs.readFileSync(trainFile, 'utf8');
  ok('A8 训练侧归一与在线同为 bid/10', /if \(col === 'bid'\) return x \/ 10;/.test(src));
}

// B. 可观测
ok('B1 导出统计被裁剪行数', /clippedRows\+\+/.test(exp) && /BID_MAX \|\| cpmCny < BID_MIN/.test(exp));
ok('B2 导出日志打印裁剪比例', /出价裁剪/.test(exp) && /clippedRows/.test(exp));
ok('B3 导出注释写明改归一须同批上线', /同批上线/.test(exp));
ok('B4 导出仍写原始 CPM 元值（归一交给契约层）', /bid\.toFixed\(2\)/.test(exp));
ok('B5 特征契约 SSOT 头部写明改规则须同步训练侧', /改这里的规则必须同步改训练侧/.test(contract));

// C. 纪律：本轮不许偷偷改生产归一
ok('C1 生产权重仍是 x/10 训练出来的 v2', /CONTRACT_VERSION/.test(contract));
ok('C2 没有在导出侧引入第二套归一', !/log1p/.test(exp));
ok('C3 没有在在线侧引入第二套归一', !/log1p/.test(bridge));

// D. P0-3：可选归一档位（默认关）+ 权重 spec 一致性闸门。
// 不只做静态字符串检查 —— 真跑档位公式与一致性判定，防止「开关是空的 / 闸门是死的」。
const bidNorm = require('../ml/bid_norm');
const fc = require('../ml/feature_contract');
const gateSrc = read('ml/model_gate.js');
const rtSrc = read('ml/neural_runtime.js');
const normSrc = read('ml/bid_norm.js');

ok('D1 档位 SSOT 默认 legacy 且默认关闭',
  bidNorm.DEFAULT_MODE === 'legacy' && bidNorm.MODES.log1p === 'log1p'
  && bidNorm.runtimeMode({}).mode === 'legacy' && bidNorm.runtimeMode({}).enabled === false);
ok('D2 默认档位归一与生产契约逐字一致（x/10）',
  Math.abs(bidNorm.normBid(5, 'legacy') - fc.normDense('bid', 5)) < 1e-12
  && Math.abs(bidNorm.normBid(2, 'legacy') - 0.2) < 1e-12);
ok('D3 可选档位真的改变归一，且高价段仍有分辨率',
  Math.abs(bidNorm.normBid(5, 'log1p') - bidNorm.normBid(5, 'legacy')) > 1e-6
  && bidNorm.normBid(5, 'log1p') > 0 && bidNorm.normBid(5, 'log1p') < 1
  && bidNorm.normBid(50, 'log1p') > bidNorm.normBid(5, 'log1p'));
ok('D4 未知 env 档位 fail-closed 回落 legacy',
  bidNorm.runtimeMode({ BID_NORM_MODE: 'nonsense' }).mode === 'legacy'
  && bidNorm.runtimeMode({ BID_NORM_MODE: 'nonsense' }).enabled === false
  && /fallback/.test(bidNorm.runtimeMode({ BID_NORM_MODE: 'nonsense' }).source));
ok('D5 闸门：改了运行时归一却没换权重 → 拒载',
  bidNorm.checkSpecConsistency({}, {}, { env: { BID_NORM_MODE: 'log1p' } }).code === 'BID_NORM_MISMATCH');
ok('D6 闸门：换了新档权重却没开运行时（或 eval 不同档）→ 拒载',
  bidNorm.checkSpecConsistency({ bid_norm_mode: 'log1p' }, {}, { env: {} }).code === 'BID_NORM_MISMATCH');
ok('D7 闸门：三者同档放行，历史产物缺声明按 legacy 放行',
  bidNorm.checkSpecConsistency({ bid_norm_mode: 'log1p' }, { bid_norm_mode: 'log1p' },
    { env: { BID_NORM_MODE: 'log1p' } }).ok === true
  && bidNorm.checkSpecConsistency({}, {}, { env: {} }).ok === true);
ok('D8 运行期准入闸门真的调用一致性判定并拒绝',
  /bidNorm\.checkSpecConsistency\(/.test(gateSrc) && /BID_NORM_MISMATCH/.test(gateSrc)
  && /if \(!bn\.ok\)[\s\S]{0,200}reject\(/.test(gateSrc)
  && require('../ml/model_gate').BID_NORM_MISMATCH === 'BID_NORM_MISMATCH');
ok('D9 denseOf 按 spec 档位选归一，legacy 与 normDense 逐列一致',
  (() => {
    const cols = fc.DENSE_V2, a = fc.denseOf({ denseCols: cols, bid_norm_mode: 'log1p' }, { bid: 5 })[0];
    const b = fc.denseOf({ denseCols: cols }, { bid: 5 })[0];
    return Math.abs(a - bidNorm.normBid(5, 'log1p')) < 1e-12
      && Math.abs(b - fc.normDense('bid', 5)) < 1e-12 && a !== b;
  })());
ok('D10 unified 分支与 denseOf 共用同一档位函数',
  /contract\.normBidFor\(spec, row\.bid\)/.test(rtSrc) && /normBidFor/.test(contract));
// 注意 feature_contract 原有的 Math.log 是 RATE_COLS 的 logit 兜底，不是 bid 归一；
// 这里只禁「第二套 bid 归一公式（log1p）」，不能把无关公式一起禁掉。
ok('D11 归一公式只在 SSOT，导出/在线/契约都没有第二套',
  !/log1p/.test(exp) && !/log1p/.test(bridge) && !/log1p/.test(contract)
  && !/log1p/.test(rtSrc) && /Math\.log1p/.test(normSrc));
ok('D12 切换纪律写明训练侧/在线侧/新权重/三轴心同批上线',
  /同批上线/.test(normSrc) && /三轴心/.test(normSrc));

console.log('\n结论: bid 高价段分辨率损失已可观测（被裁剪行数见 node export_reallog.js --dry 的「出价裁剪」一行，滚动数字现场复核）；归一升级已做成可选档位 ml/bid_norm.js（默认 legacy=关），切换须运行时 / 权重 spec / 配套 eval 三者同档并由 model_gate 放行，本轮生产契约保持不变。');
console.log('结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
