#!/usr/bin/env node
/**
 * run_regression.js —— 一键回归入口
 * ---------------------------------------------------------------------------
 * 为什么要有这个文件（2026-11-01 回归网体检结论）：
 *   此前回归脚本散在仓库根目录，没有统一入口，也没有"谁必须绿"的定义。后果是：
 *   ① 脚本失效时表现为「跑不到」而不是「跑红」，没人发现（verify_media_lib 就是这样
 *      静默失效的：CR_SPEC 未注入 → ReferenceError → 27 项一项没跑）；
 *   ② 一堆依赖外网 / 管理员凭据 / 真实投放态的脚本与纯本地断言混在一起，
 *      失败时无法判断"是代码坏了"还是"环境今天没那个条件"。
 *
 * 分层纪律（改这个文件时必须遵守）：
 *   CORE     —— 纯本地 / 只读断言，不依赖外网、不依赖管理员凭据、不依赖"当前有真实
 *               主体在投"。任何一条 FAIL 都必须拦住发布。
 *   OPTIONAL —— 依赖外部条件（外网抓取、admin 登录、producing=1 主体在投、NODE_ENV 等）。
 *               失败只告警，不阻塞退出码；但连续失败要查是不是又漂移了。
 *
 * 运行：node scripts/run_regression.js            跑全部
 *       node scripts/run_regression.js --core     只跑 CORE（CI 用）
 *       node scripts/run_regression.js --list     只列清单不执行
 */
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const onlyCore = process.argv.includes('--core');
const listOnly = process.argv.includes('--list');

// ── CORE：本地只读断言，必须全绿 ────────────────────────────────────────────
const CORE = [
  // 打印型脚本：不输出 PASS 行，以「全部通过」结案，用 okPattern 判定
  { f: 'scripts/check_inline_js.js', note: '全站页面内联 JS 语法', okPattern: /全部通过/ },
  // 路由外置的护栏：丢端点 / 重复注册（改新文件不生效）都在这里拦住
  { f: 'scripts/verify_routes_parity.js', note: '路由清单与基线一致（无丢失/无重复）', okPattern: /结果: PASS/ },
  { f: 'scripts/verify_nav_ssot.js', note: '导航 SSOT 一致性' },
  { f: 'scripts/verify_dirnav_render.js', note: '三级目录真渲染' },
  { f: 'scripts/verify_media_lib.js', note: '素材库卡片/筛选/挑选' },
  { f: 'scripts/verify_campaign_list.js', note: '计划列表状态与操作' },
  { f: 'scripts/verify_supply_trust.js', note: '供给与信任闸门' },
  { f: 'scripts/verify_attrib.js', note: '归因基建（只读段）' },
  { f: 'scripts/verify_creative_report.js', note: '素材表现报表与互链' },
  // 2026-11-06「把实现做实」专项：no-bid 真实原因 / 转化信号前置 / 预算调优默认预览+确认闸 /
  // 计划诊断真 bug。纯本地真跑四个模块（mock pool/app），不依赖 8080 与 DB。
  { f: 'scripts/verify_growth_correctness.js', note: '增长口径正确性与确认闸' },
  // pLTV head：金额标签路由 / ZILN / 与 ctr-cvr 两塔物理隔离 / 门禁 / 端到端（纯本地）
  { f: 'scripts/verify_ltv_head.js', note: 'pLTV 独立 head 与金额标签' },
  // 收入回传接入自检：口径 SSOT 纯函数 + 四处接线 + 库内来源分布/开塔门槛（只读，DB 不可达时跳过查库段）
  { f: 'scripts/verify_revenue_ingest.js', note: '收入回传口径与可信标签守门' },
  // 价值塔冷启动先验：产物门禁 / 默认关闭零影响 / shadow 不改出价 / 来源闸 / 单位闸 / 界限（纯本地）
  { f: 'scripts/verify_ltv_prior.js', note: 'LTV 冷启动先验与来源/单位闸' },
  // 价值预估有效性：【能报数字的地方就报数字】
  //   ③ 价值头四种解码口径在分组留出集上的 MAE/偏差/Spearman（读离线产物，纯本地）
  //   ④ 生产模型 AUC/ECE/Lift 是否仍达门槛（读 production.eval.json）
  //   ①② 真实金额标签审计与 LOO 口径对比（查 DB；不可达时明示 SKIP，不伪造数字）
  { f: 'scripts/verify_ltv_value_effect.js', note: '价值预估口径与真实金额有效性' },
  { f: 'verify_creative_auto.js', note: '创意自动化端点', timeout: 300000,
    // ⚠ 300s 而非默认 150s：本套件含文生视频段（外网 LLM/阿里 wan3 中继），绿跑实测 124~150s——
    // 贴着默认超时，外网稍慢就假红（2026-11-02 一晚 6 跑 3 超时，单跑恒 24/24 绿）。
    // 断言本身仍阻塞发布（留在 CORE），只是给它配得上真实耗时的预算。
  },
  { f: 'verify_creative_loop.js', note: '创意闭环' },
  { f: 'verify_ltv.js', note: 'pLTV 估算（纯计算）' },
  { f: 'verify_v5_growth.js', note: '增长能力 v5' },
  // 2026-11-08 神经塔死锁根除：纯本地真跑模型 + 校准 + 禁用留痕 + NULL raw 不落 0
  { f: 'verify_neural_calibration.js', note: '神经校准与影子留痕' },
  // 胜出日志是神经 raw 分的唯一事实源，少列/串列会让整批 INSERT 丢行
  { f: 'scripts/verify_win_log_shape.js', note: 'bid_win_log 23 列形状' },
  // 2026-11-17 胜出行落库：列/参数必须严格成对、来源必须贴对行（纯函数真跑，不连库）
  { f: 'scripts/verify_win_log_insert.js', note: '胜出行 INSERT 构造器（列=值、来源贴对行）' },
  // 2026-11-08 架构收口：神经塔特征契约 / vendor 内核哈希 / 运行时零跨仓库 require /
  // 训练产物不得直写 production 权重。单仓库可跑，ml-pipeline 不在位时跨仓库段明确 SKIP。
  { f: 'scripts/verify_feature_contract.js', note: '神经塔特征契约与仓库边界' },
  // 2026-11-08：唯一模型基线 + 竞价核心去人工先验（防止把 v4/v5/v6 接成第二套权重、
  // 或把无依据的人工乘子重新塞回在线出价）
  { f: 'scripts/verify_model_baseline.js', note: '生产基线双通道与竞价核心去人工先验' },
  // 2026-11-08 放行前置需求 R1–R6：签收闸门 / 四项开关联锁 / 可信样本 / 候选权重门禁 /
  // 签收回滚（纯本地只读 + 真跑联锁 + mock pool 拦 SQL，不打 8080 不需要 DB）
  { f: 'scripts/verify_release_gates.js', note: '放行前置需求与基线治理验收' },
  // 2026-11-09 文档事实 SSOT：此前 CORE 全部盯代码、0 个盯文档，BP 里的
  // 页数/套件数/DB 行数/表名是手写快照，漂移不会让任何回归变红。
  { f: 'scripts/verify_doc_ssot.js', note: '文档事实 SSOT（BP 静态事实/状态词/指针与代码真源一致）' },
  // 2026-11-09 出价单位契约：bidFor 三目标统一返回 CPM micros，防 ROAS/CPA 分支 per-impression 量纲漂移
  { f: 'scripts/verify_bid_units.js', note: '出价单位契约（ROAS/CPA/CPM 均返回 CPM micros）' },
  // 2026-11-16 价格量纲：成交价是单次曝光 micros，底价是元 CPM——÷1e6 会静默差 1000 倍
  { f: 'scripts/verify_price_units.js', note: '价格量纲契约（成交价↔元 CPM、底价候选/胜率曲线）' },
  // 2026-11-19 素材图片确定性检查：此前 HEAD 可达即放行，格式/尺寸/动图/黑名单全漏。
  // 纯字节解析、零网络；接线护栏盯住「预检必须取字节 + HTML 内联 <img> 也要探测 + 黑名单可运营」。
  { f: 'scripts/verify_image_checks.js', note: '素材图片确定性检查（字节嗅探/尺寸/动图/哈希黑名单）' },
  // 2026-11-19 曝光信号与统计口径：render/viewable/not_viewable 三段语义、demo 单列、
  // 底价只升不降、低流量给方向——这些错都不会让既有回归变红，只能靠本套件盯住。
  { f: 'scripts/verify_impression_signals.js', note: '曝光信号与统计口径契约（render/vw=0/demo/only_raise）' },
  // 2026-11-11 数据链路心跳：JSON 列精确去重 / 快照口径标注 / 行数归零与下降守门 /
  // DB 故障可见 / SDK 写失败不谎报成功 / 前端确认落库后再出队（纯本地 + mock pool）
  { f: 'scripts/verify_data_heartbeat.js', note: '数据链路心跳与完整性守门' },
  // 2026-11-12 样本来源：规则合成回流（gen_reallog_rule）曾冒充 real-db-reallog 进训练，
  // reallog_v6 的 CTR 0.4505 就是生成器 sigmoid 截距的产物。写/导/门三层任何一层被改回去都要变红。
  { f: 'scripts/verify_data_provenance.js', note: '样本来源护栏（生成器标记 / 导出透传 / 闸门只收真实回流）' },
  // 2026-11-12 数据管道专项（标签可信 / 时间正确 / 反馈不停）：不是调模型结构，
  // 而是把「基线是不是真的」「样本成熟没成熟」「提升是否显著」「线上是否退化」变成可复验断言。
  { f: 'scripts/verify_label_lineage.js', note: 'reallog_v6 合成数据判定与基线血缘声明' },
  { f: 'scripts/verify_significance.js', note: 'bootstrap AUC CI 与候选显著性门 / canary 验收口径' },
  { f: 'scripts/verify_time_split.js', note: 'win_at 时间滚动切分与成熟样本过滤' },
  { f: 'scripts/verify_bid_range.js', note: 'bid 裁剪区间一致性 / 高价段可观测 / 归一纪律' },
  { f: 'scripts/verify_auto_rollback.js', note: '连续窗口退化与 PSI 漂移自动收紧规则' },
  { f: 'scripts/verify_retrain_pipeline.js', note: '每日重训编排器的积木与 fail-fast 门禁' },
  // 2026-11-17 泄漏负控制：来源护栏只回答「样本是谁产生的」，不回答「特征里有没有答案」。
  // 把 clicked 整列置换后真跑重训，留出 AUC 必须回到 0.5 附近；再把标签灌进特征证明控制抓得住。
  // 三次小规模训练（6000 行，留出 1500），实测 18s，给 4 倍预算。
  { f: 'scripts/verify_leak_control.js', note: '泄漏负控制（标签置换后 AUC 必须回到 0.5）', timeout: 240000 },
  // 2026-11-12：开机三条链路原本互相抢启动权 + start_stack 纯幂等 → 改了 .js 进程仍加载旧模块。
  { f: 'scripts/verify_boot_freshness.js', note: '开机启动链路唯一权威与源码指纹强制刷新' },
];

// ── OPTIONAL：依赖外部条件，失败只告警 ──────────────────────────────────────
const OPTIONAL = [
  { f: 'verify_neural_e2e.js', env: {}, timeout: 180000,
    note: '神经传动轴端到端（需 8080/DB/管理员凭据）' },
  { f: 'verify_modules_abcd.js', env: {}, timeout: 240000,
    note: '四大业务模块（需外网商店抓取，易超时）' },
  { f: 'verify_real_loop.js', env: {}, timeout: 180000,
    note: '真实闭环（需 producing=1 主体在投并扣到费）' },
  { f: 'verify_reward_loop.js', env: {}, timeout: 180000,
    note: '激励广告闭环（同上）' },
  { f: 'verify_dev_p1p3.js', env: {}, timeout: 180000,
    note: '开发者链路（需账户有真实余额与成交）' },
  { f: 'verify_p0_release.js', env: {}, timeout: 180000,
    note: 'P0 发布门禁（需管理员登录凭据）' },
  { f: 'verify_offline_recharge_auth.js', env: { NODE_ENV: 'production' }, timeout: 120000,
    note: '线下充值鉴权（脚本强制要求显式 NODE_ENV）' },
  { f: 'smoke_test.js', env: { NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' }, timeout: 120000,
    note: '服务冒烟（生产档位要求显式 TRUST_PROXY_HOPS）' },
  { f: 'scripts/verify_win_log_insert_live.js', env: {}, timeout: 60000,
    note: '真库 INSERT 验证（临时表，不写真实数据；DB 不可达时 SKIP）' },
  { f: 'verify_rule_learning.js', env: {}, timeout: 240000,
    note: '规则学习 vs 模型（慢，依赖 finetune 产物）' },
  { f: 'eval_harness.js', env: {}, timeout: 240000,
    note: '模型评估 harness（同上）' },
];

// 2026-11-18 摘除 verify_growth_p1.js / verify_p2.js：它们被注册进 CORE，但磁盘和 git 里都不存在，
// 每次 CORE 都是 Cannot find module（26 FAIL），真正的失败被这两条假注册埋掉了。
// 要恢复某个套件，先把文件真正落地再注册 —— 注册一条不存在的路径等于把 CORE 变成永远红的噪音。

// 明确不纳入：破坏性 / 产出型 / 外部付费 / 一次性迁移
// reset_accounting / migrate_* / accumulate_reallog / gen_reallog_rule / tag_creatives
// tag_legacy_wins（一次性补来源迁移，会写库；默认预演 + 确认串，见 verify_data_provenance 的断言）
// apply_calibration / run_chain / run_ecpm_demo / export_reallog / bayes_ceiling
// scaling_curve（会触发 finetune）/ build_bp* / walk_online_live / walkthrough_prod
// e2e_* / bench_bid / _*_videos / _check_upstream / intent_agent* / admin_close_loop
// 详见 scripts/REGRESSION.md

function runOne(item) {
  const started = Date.now();
  const abs = path.join(ROOT, item.f);
  let r;
  try {
    r = spawnSync(process.execPath, [item.f], {
      cwd: ROOT,
      env: Object.assign({}, process.env, item.env || {}),
      timeout: item.timeout || 150000,
      encoding: 'utf8',
      windowsHide: true,
    });
  } catch (e) {
    return { verdict: 'ERROR', p: 0, fl: 0, ms: Date.now() - started, tail: String(e.message) };
  }
  const out = String((r.stdout || '') + '\n' + (r.stderr || ''));
  const p = (out.match(/^\s*PASS\s/gm) || []).length;
  const fl = (out.match(/^\s*FAIL\s/gm) || []).length;
  // 单仓库（CI）模式：脚本显式声明「跨仓库训练器真跑段未执行」。
  // 必须同时满足退出码 0、零 FAIL、有显式标记，否则一律按 BROKEN/FAIL 处理，杜绝假绿。
  const standaloneSkip = r.status === 0 && fl === 0 && /STANDALONE_SKIP:/.test(out);
  const ms = Date.now() - started;
  let verdict;
  // ⚠ 崩溃必须算失败：脚本中途抛异常时前面的 PASS 已经打印了，只数 PASS/FAIL 会把它判成
  //   "跑了 33 条全过"——实际是后面 100 条根本没跑（2026-11-01 实测：verify_v5_growth
  //   在 case_study 改 API 后崩在第 132 行，runner 却报 OK，差点当成全绿放行）。
  //   所以：退出码非 0 且没有 okPattern 兜底时，一律 BROKEN。
  const crashed = r.status !== 0 || (r.error && !/ETIMEDOUT|timed out/i.test(String(r.error.message)));
  if (r.error && /ETIMEDOUT|timed out/i.test(String(r.error.message))) verdict = 'TIMEOUT';
  else if (crashed && !(item.okPattern && item.okPattern.test(out))) verdict = 'BROKEN';
  else if (fl > 0) verdict = 'FAIL';
  else if (standaloneSkip) verdict = 'SKIP';
  else if (p > 0) verdict = 'OK';
  else if (item.okPattern && item.okPattern.test(out) && r.status === 0) verdict = 'OK';
  else verdict = 'NO_ASSERT';       // 跑完了但没有断言输出，需人工确认是不是打印型脚本
  const lines = out.split('\n').filter(Boolean);
  const tail = lines.slice(-3).join(' | ').slice(0, 160);
  return { verdict, p, fl, ms, tail };
}

function runGroup(name, list, blocking) {
  console.log('\n================ ' + name + ' ================');
  const rows = [];
  for (const item of list) {
    if (listOnly) { console.log('  ' + item.f + '  — ' + item.note); continue; }
    const r = runOne(item);
    rows.push(Object.assign({ f: item.f }, r));
    const tag = r.verdict === 'OK' ? '✓' : (r.verdict === 'SKIP' ? '-' : (r.verdict === 'FAIL' ? '✗' : '!'));
    console.log('  ' + tag + ' ' + item.f.padEnd(34) + ' ' + r.verdict.padEnd(9)
      + ' P=' + String(r.p).padEnd(4) + ' F=' + String(r.fl).padEnd(4)
      + (r.ms / 1000).toFixed(1) + 's');
    if (r.verdict !== 'OK') console.log('      ↳ ' + r.tail);
  }
  if (listOnly) return { bad: 0, total: 0, skipped: 0 };
  const skipped = rows.filter(x => x.verdict === 'SKIP').length;
  const bad = rows.filter(x => x.verdict !== 'OK' && x.verdict !== 'SKIP').length;
  const tp = rows.reduce((s, x) => s + x.p, 0);
  const tf = rows.reduce((s, x) => s + x.fl, 0);
  console.log('  ---- ' + name + ': ' + (rows.length - bad) + '/' + rows.length + ' 套件通过, '
    + tp + ' PASS / ' + tf + ' FAIL'
    + (skipped ? '；' + skipped + ' 套件 STANDALONE_SKIP（跨仓库真跑段未执行）' : '')
    + (blocking ? '  (阻塞)' : '  (仅告警)') + ' ----');
  return { bad, total: rows.length, tp, tf, skipped };
}

const g1 = runGroup('CORE', CORE, true);
const g2 = onlyCore ? { bad: 0 } : runGroup('OPTIONAL', OPTIONAL, false);

if (listOnly) process.exit(0);

console.log('\n================================================');
if (g1.bad === 0) console.log('CORE 全绿 → 可以发布代码（仅工程回归口径；模型/数据能力能否投产以 /api/ml/snapshot 的 readiness.production_ready 为准，二者不是一回事）');
else console.log('CORE 有 ' + g1.bad + ' 个套件未通过 → 禁止发布');
if (g1.skipped) console.log('注意: CORE 有 ' + g1.skipped + ' 个套件在单仓库模式跳过跨仓库真跑段；'
  + '发布前请在完整布局（ml-pipeline 同级在位）下复跑 CORE，SKIP 不等于全绿认证');
if (!onlyCore && g2.bad) console.log('OPTIONAL ' + g2.bad + '/' + g2.total + ' 未通过（多为环境依赖，见 scripts/REGRESSION.md）');
console.log('================================================');
process.exit(g1.bad === 0 ? 0 : 1);
