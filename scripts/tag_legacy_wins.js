#!/usr/bin/env node
// scripts/tag_legacy_wins.js —— 【已作废 · 2026-11-18】不做任何写库动作
// ─────────────────────────────────────────────────────────────────────────────
// 原用途：给 label_source 列上线（2026-11-15）之前由 /ssp/bid 写入的胜出行补 real-db-reallog，
//         让历史真实数据不至于因为"空标记 = unknown"一刀切而整批不可信。
//
// 为什么作废 —— 口径经只读审计后不成立（zhuque.bid_win_log，2026-11-18，表 4781 行）：
//   原 WHERE（label_source='' AND is_test=0 AND publisher NOT LIKE 'rule-pub%'）命中 4321 行，拆开看：
//     · req_id LIKE 'v3\_%'（/ssp/bid 正式生成）        仅 40 行，且全挤在 2026-10-28 03:50:14–03:50:18 的 4 秒内
//                                                      —— 4 秒 40 行是压测的形状，不是人看完广告的行为
//     · publisher='dellai.xyz' 3907 行里 99% 是自测前缀：verify 157 / probe 116 / exp 60 / rw 46 /
//                                                      nne2e 36 / vloop 30 / adv 27 / mx2 27 / chk 19 / fmt 11 …
//     · demo.dellai.xyz 256 行（演示媒体页 demo_banner_* / pdemo-*，价格是固定填充 15000 / 6000）
//     · 其余探针：smoke.test 5、ops1102.dellai.xyz 6（probe-ops-*）、127.0.0.1:8080 3、
//                 aiwriter.demo.app 2（atk / atk2）、p1p3-*.com 9 个域 ≈126（req-apr-* / req-lat-*）、
//                 ai-zodiac-app.vercel.app 17
//     · 命中可识别探针前缀合计 1524 行；剩下 2757 行的 req_id 是随机串（req-mw2hkhyz-…），来源无法证明
//   结论：这 4321 行不是"历史真实回流"，而是历次验证脚本 / 探针 / 演示页写进生产表的数据。
//         按原口径补标 = 把它们批量洗成 real-db-reallog，正是 2026-11-12「合成数据冒充真实回流」的同一形状，
//         只是这一次由迁移脚本执行 —— 那比手工改数据更坏，因为它带着"审计过"的外观。
//   处置：不补。这些行保持空标记 = unknown（训练/评估侧本来就该拒），unknown 在这里是【准确】的，不是损失。
//
// 根因另行处置：is_test 没有被测试/探针置位。现在所有验证脚本打 /ssp/bid 都带 x-test-write: 1
// （见各 verify_*.js 与 scripts/verify_data_provenance.js 的断言），新写入的测试行不会再落到 is_test=0。
//
// 本文件是墓碑，不是工具：没有任何可执行路径、不 require mysql、不读环境变量。
// 若将来确需处置这批历史行，先把证据（真实流量的独立判据）补上，再另写脚本 —— 不要在这里恢复 --apply。
console.error('tag_legacy_wins 已作废：口径不成立（4321 行里可证实的正式链路只有 40 行，详见本文件头审计结论）。');
console.error('不写库、不补标。历史行保持 label_source 为空（= unknown），由训练/评估侧拒用。');
process.exit(2);
