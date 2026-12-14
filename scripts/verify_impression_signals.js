// scripts/verify_impression_signals.js —— 曝光信号与统计口径契约（纯本地、零网络、零 DB）
// ---------------------------------------------------------------------------
// 2026-11-19 这轮修的三类问题都属于"代码看起来对、口径实际错"，而且都不会让任何
// 现有回归变红：覆盖率被误读、演示流量混进生产口径、SDK 漏报"不可见"。本脚本把
// 修复后的语义固化成断言，防止下次重构时静默退回：
//   ① 曝光三段语义：render（曝光成立）→ viewable(vw=1) / not_viewable(vw=0)，
//      纯 render 信标不得写 viewable（否则「未测量」被永久记成「不可见」）；
//   ② 演示流量必须单列（demo），且生产口径剔除 demo/internal/bot；
//   ③ 底价建议只升不降（候选 ≥ 现底价 / hold_current_floor）；
//   ④ 创意闭环样本不足时给方向（advisory），但不出结论。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
function must(src, needle, label) {
  if (String(src).indexOf(needle) < 0) throw new Error('缺少 ' + (label || JSON.stringify(needle)));
}

const sdk = read('public/pub_sdk.js');
const auction = read('routes_auction.js');
const reports = read('routes_reports.js');
const ssp = read('routes_ssp.js');
const loop = read('creative_loop.js');
const hist = read('ml/hist_stats.js');
const floorAdv = read('routes_floor_advisor.js');
const adUnits = read('public/ad_units.html');
const pubReport = read('public/publisher_report.html');
const backfill = read('scripts/backfill_demo_traffic.js');

// ── ① SDK：渲染即确认 + 不可见必须显式回 vw=0 ──────────────────────
check('SDK 渲染即发 st=render（曝光不依赖可见性测量）', () => {
  must(sdk, "beacon(base + '&st=render')", 'render 信标');
  must(sdk, "beacon(base + '&st=viewable&vw=1')", 'viewable 信标');
});
check('SDK 观察窗结束必须回 st=render&vw=0（渲染但不可见）', () => {
  must(sdk, "beacon(base + '&st=render&vw=0')", 'not-viewable 信标');
  must(sdk, 'else sendNotViewable();', 'finish(0) 走不可见分支');
});
check('SDK 不会把 finish(0) 退化成重复的 render（no-op 导致 viewable 永远 NULL）', () => {
  // finish 里若写 `else sendRender();` 就是本轮修复前的 bug：renderSent 已 true → 什么都不发
  const fn = sdk.slice(sdk.indexOf('var finish = function (vw)'), sdk.indexOf('var finish = function (vw)') + 400);
  if (/else\s+sendRender\(\)/.test(fn)) throw new Error('finish(0) 仍复用 sendRender（会静默丢可见性结论）');
});
check('媒体关闭可见性测量时不得虚报可见（只保留渲染确认）', () => {
  // 不测量就只能缺席：viewable 保持 NULL。把"没测"报成"可见"会污染可见率，
  // 而这个数字同时被媒体与广告主用来判断版位质量。
  const seg = sdk.slice(sdk.indexOf('if (cfg.viewable === false)'), sdk.indexOf('if (cfg.viewable === false)') + 200);
  if (/sendViewable\s*\(/.test(seg)) throw new Error('viewable:false 仍在发 vw=1');
  must(seg, 'return', '关闭测量后直接返回');
});
check('SDK 先发 render 再做可见性观察（覆盖率不被 below-fold 拖死）', () => {
  const iRender = sdk.indexOf('sendRender();   // 渲染确认不受可见性测量影响');
  const iObs = sdk.indexOf("typeof global.IntersectionObserver === 'undefined'");
  if (iRender < 0 || iObs < 0 || iRender > iObs) throw new Error('sendRender 不在 IntersectionObserver 之前');
});

// ── ② 服务端：render-only 不写 viewable；有结论才 GREATEST ─────────
check('服务端区分 hasVw：纯 render 不写 viewable 列', () => {
  must(auction, 'const hasVw = (st === \'viewable\') || vwRaw != null;', 'hasVw 判定');
  must(auction, "SET imp_seen_at=COALESCE(imp_seen_at,NOW()) WHERE imp_id=?", 'render-only 单列更新');
  // render-only 分支的 SQL 里不得出现 viewable
  const seg = auction.slice(auction.indexOf('} else {', auction.indexOf('if (hasVw)')), auction.indexOf('const first = _impFirst(imp)'));
  if (/viewable\s*=/.test(seg)) throw new Error('render-only 分支仍在写 viewable');
});
check('服务端可见性只升不降（GREATEST）且曝光时刻只写一次（COALESCE）', () => {
  must(auction, 'viewable=GREATEST(COALESCE(viewable,0), ?)', 'GREATEST 单调');
  must(auction, 'imp_seen_at=COALESCE(imp_seen_at,NOW())', 'COALESCE 首次时刻');
});
check('服务端计数器按曝光去重（render 不因后续 viewable 重复计数）', () => {
  must(auction, 'if (first) cache.incr(\'imp_render\')', 'imp_render 仅首次');
  must(auction, "else if (vwRaw != null) cache.incr('imp_not_viewable')", '不可见计数');
});

// ── ③ 覆盖率端点：confirmed 兼容旧数据 / 生产口径剔除非投放流量 ──────
check('coverage confirmed 兼容旧 SDK（viewable 非空也算确认）', () => {
  must(reports, 'SUM(imp_seen_at IS NOT NULL OR viewable IS NOT NULL) confirmed', 'confirmed 口径');
});
check('coverage 的 is_test 口径与对账一致（NULL 不算测试行）', () => {
  must(reports, "billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL ? DAY", 'coverage is_test 口径');
});
check('coverage production 剔除 demo/internal/bot', () => {
  must(reports, "['demo', 'internal', 'bot'].indexOf(String(x.k)) < 0", 'production 过滤');
  must(reports, '/api/ops/impression-coverage', '端点注册');
});

// ── ④ 演示流量单列 + 全链路排除 ────────────────────────────────────
check('落库即判 demo（demo.* 域名 或 pdemo-* 请求 id）', () => {
  must(ssp, "acVerdict = 'demo'", 'demo 判定赋值');
  must(ssp, '/^demo\\./i', '域名规则');
  must(ssp, '/^pdemo-/i', '请求 id 规则');
});
check('floor-suggest 的填充率分子分母同口径（请求侧也剔演示）', () => {
  must(reports, "req_id NOT LIKE 'pdemo-%'", '请求侧演示剔除');
});
check('成交价分布 / 底价 / 学习统计都排除 demo', () => {
  must(reports, "IFNULL(w.traffic_class,'') <> 'demo'", 'bid-landscape 排除');
  must(reports, "IFNULL(traffic_class,'') <> 'demo'", 'floor-suggest 排除');
  must(floorAdv, "IFNULL(traffic_class,'') <> 'demo'", 'floor-advisor 排除');
  must(hist, "'unknown','internal','bot','demo'", 'hist_stats 排除');
});
check('历史回填脚本幂等且默认只读', () => {
  must(backfill, "COALESCE(traffic_class,'') <> 'demo'", '回填条件');
  must(backfill, "process.env.APPLY === '1'", 'APPLY 开关');
  must(backfill, '幂等复核', '幂等自证');
});

// ── ⑤ 底价只升不降（截断分布纪律）────────────────────────────────
check('floor-suggest 候选只取 ≥ 现底价，并显式声明 only_raise', () => {
  must(reports, 'filter(f => f >= floorNow - 1e-9)', '候选过滤');
  must(reports, 'only_raise: true', 'only_raise 标记');
  must(reports, "source: best ? 'constrained_ecpm_search' : (hold ? 'hold_current_floor' : 'domain_fallback')", 'hold 分支');
});
check('样本不足的按位建议也不低于现底价', () => {
  must(reports, 'const sugIns = Math.max(floorNow', 'insufficient 保底');
});
check('前端按 window_* / floor_now_cny 展示，且区分"维持/上调"', () => {
  must(adUnits, 'floor_now_cny', 'ad_units 现底价');
  must(adUnits, 'window_wins', 'ad_units 窗口字段');
  must(adUnits, "'，建议维持' : '，建议上调'", '维持/上调文案');
  must(pubReport, 'window_avg_cny', 'publisher_report 窗口均值');
});

// ── ⑥ 创意闭环：样本不足给方向、不出结论 ─────────────────────────
check('creative_loop insufficient 返回 advisory 预览（含缺口与 ETA）', () => {
  must(loop, 'advisory_only: true', 'advisory_only');
  must(loop, 'need_impressions:', 'need_impressions');
  must(loop, 'eta_days: etaDays', 'eta_days');
  must(loop, "status: 'insufficient'", '状态');
});
check('advisory 分支不暂停、不建稿（仍走 record insufficient 后 return）', () => {
  const seg = loop.slice(loop.indexOf('if (enough.length < 2) {'), loop.indexOf('// 需求③「识别高转化素材」'));
  if (/UPDATE creatives SET creative_status/.test(seg)) throw new Error('insufficient 分支里出现了暂停素材');
  if (/insertVariant\(/.test(seg)) throw new Error('insufficient 分支里出现了建稿');
});

// ── ⑦ 下游报表/健康页不能把"胜出"当"曝光"（2026-11-19 补） ─────────
const pipeline = read('data_pipeline.js');
const recon = read('routes_reconciliation.js');
const advConsole = read('routes_advertiser_console.js');

check('管线健康第 4 环节用「确认曝光」，不再把胜出数当曝光', () => {
  must(pipeline, "stage: '曝光'", '曝光环节');
  // 旧写法：{ n: 4, stage: '曝光', ok: wins > 0, value: wins, ... }
  if (/stage: '曝光'[^\n]*value: wins/.test(pipeline)) throw new Error('曝光环节仍在用 wins 作曝光数');
  must(pipeline, 'value: confirmed', '确认曝光为值');
  must(pipeline, "unit: 'confirmed'", '单位标注');
});
check('管线健康给出覆盖率并可按生产口径报警（demo/internal/bot 不进分母）', () => {
  must(pipeline, "IFNULL(traffic_class,'') NOT IN ('demo','internal','bot')", '生产口径');
  must(pipeline, 'impression_coverage:', '覆盖率字段');
  must(pipeline, "'EXPOSURE_UNCONFIRMED'", '低覆盖报警');
  must(pipeline, 'exposure_unconfirmed:', 'health_flags');
});
check('媒体对账同时给 view_rate 与 coverage，且口径注释在位', () => {
  must(recon, 'impression_coverage: impCov.coverage', '对账覆盖率字段');
  must(recon, "SUM(imp_seen_at IS NOT NULL OR viewable IS NOT NULL) confirmed", '对账 confirmed 口径');
  must(recon, "IFNULL(traffic_class,'') NOT IN ('demo','internal','bot')", '对账生产口径');
  must(recon, 'view_rate   = 可见 / 已度量', '两条口径的区别写清楚');
});
// 媒体自助/实时面板/日报邮件此前各自 COUNT(*)+SUM(price_micros)，
// 同一媒体在自检页看到"收入 ¥48.59"、报表页 ¥47.12，差的是重放行（billable=0）。
check('媒体自检与实时面板按拍卖去重且只认 billable=1（与报表同口径）', () => {
  const extra = read('routes_publisher_extra.js');
  const sse = extra.slice(extra.indexOf('const snap = async ()'), extra.indexOf("send('snapshot'"));
  must(sse, 'GROUP BY req_id', '实时面板胜出按拍卖去重');
  must(sse, 'billable=1', '实时面板只认计费');
  must(sse, 'COUNT(DISTINCT req_id) c', '实时面板请求按 req_id 去重');
  const integ = extra.slice(extra.indexOf('const [wn] = await pool.query('), extra.indexOf('const winN ='));
  must(integ, 'GROUP BY req_id', '自检页胜出按拍卖去重');
  must(integ, 'billable=1', '自检页只认计费');
});
check('日报邮件与报表同口径（去重 + billable）', () => {
  const mail = read('routes_report_mail.js');
  const seg = mail.slice(mail.indexOf('const [[sum]] = await pool.query('), mail.indexOf('const gross ='));
  must(seg, 'GROUP BY req_id', '邮件按拍卖去重');
  must(seg, 'MAX(billable=1)', '邮件只把计费行计入流水');
});
check('管线健康"胜出/结算"也按拍卖去重（避免结算金额虚高）', () => {
  const seg = pipeline.slice(pipeline.indexOf('SELECT COUNT(*) n, COALESCE(SUM(p),0) p'), pipeline.indexOf('const requests ='));
  must(seg, 'GROUP BY req_id', '健康页按拍卖去重');
});
check('管线健康的请求数按 req_id 去重（压测重复打分不进填充率分母）', () => {
  const seg = pipeline.slice(pipeline.indexOf('COALESCE(SUM(t),0) t'), pipeline.indexOf('const requests ='));
  must(seg, 'GROUP BY req_id', '请求按 req_id 去重');
});
check('SDK 行为变更已升版本号（?v=stable 以 VERSION 作缓存键）', () => {
  // ?v=stable 302 到 ?v=<VERSION>，而带版本号的 URL 被浏览器/CDN 按 immutable 缓存一年。
  // 改了信标协议却不升 VERSION = 已接入的媒体一年都在跑旧 SDK。
  const m = sdk.match(/var\s+VERSION\s*=\s*'([0-9]+)\.([0-9]+)\.([0-9]+)'/);
  if (!m) throw new Error('读不到 VERSION');
  const v = [+m[1], +m[2], +m[3]];
  if (v[0] < 2 || (v[0] === 2 && v[1] < 4)) throw new Error('曝光协议变更需要 >= 2.4.0，当前 ' + m[1] + '.' + m[2] + '.' + m[3]);
  must(read('routes_static.js'), 'sdkVersion.VERSION', 'stable 指针真源');
});
check('页面里的 pub_sdk ?v= 与文件内容哈希一致（防部署旧 SDK）', () => {
  const crypto = require('crypto');
  const md5 = crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, 'public/pub_sdk.js'))).digest('hex').slice(0, 10);
  const htmls = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir)) {
      const fp = path.join(dir, f);
      if (fs.statSync(fp).isDirectory()) { if (f !== 'node_modules') walk(fp); }
      else if (f.endsWith('.html')) htmls.push(fp);
    }
  };
  walk(path.join(ROOT, 'public'));
  const bad = [];
  for (const fp of htmls) {
    const h = fs.readFileSync(fp, 'utf8');
    const re = /(?:src|href)="\/pub_sdk\.js\?v=([\w.-]+)"/g;
    let m;
    while ((m = re.exec(h))) {
      if (m[1] === 'stable') continue;   // 稳定版指针不需要哈希
      if (m[1] !== md5) bad.push(path.relative(ROOT, fp) + ' → ' + m[1]);
    }
  }
  if (bad.length) throw new Error('未跑 public/_bump_versions.js：' + bad.slice(0, 5).join(' , ') + (bad.length > 5 ? ' …共 ' + bad.length : ''));
});
check('图片黑名单表在 mount 时建表（运维查询不再依赖"先有人投稿"）', () => {
  const i = advConsole.indexOf('function mount(c)');
  const seg = advConsole.slice(i, i + 2000);
  must(seg, 'CREATE TABLE IF NOT EXISTS image_blocklist', 'mount 内建表');
});

// ── ⑧ 金额口径：所有"我花了/我赚了"的数字同一套规则 ─────────────────
// 规则：bid_win_log 只认 billable=1（重放行以 billable=0 留痕，不是钱），
// 拍卖级指标按 req_id 去重，is_test 兼容 NULL。以下断言盯的是 2026-11-19 修掉的
// 实际错账点——它们都不会让任何既有回归变红，但会让用户看到错误的钱。
check('出价反馈 goalMultiplier 不做跨表扇出（转化金额不被胜出行数放大）', () => {
  const cs = read('campaign_store.js');
  const seg = cs.slice(cs.indexOf('async function goalMultiplier'), cs.indexOf('// ── 国家码归一'));
  if (/SUM\(\s*cv\.amount\s*\)/.test(seg) && /FROM bid_win_log b[\s\S]*LEFT JOIN \([\s\S]*conv_log/.test(seg)) {
    throw new Error('goalMultiplier 仍把 conv 聚合与胜出行同层 JOIN：ROAS 会被胜出行数放大');
  }
  must(seg, 'billable=1', '花费只认计费行');
  must(seg, 'FROM conv_log WHERE campaign_id=?', '转化独立聚合');
});
check('结算单 publisherLines 与报表同口径（billable + 拍卖去重）', () => {
  const seg = read('billing.js').slice(read('billing.js').indexOf('async function publisherLines'), read('billing.js').indexOf('function nextInvoiceNo'));
  must(seg, 'billable=1', '结算只算计费行');
  must(seg, 'GROUP BY req_id', '按拍卖去重（一场拍卖只付一次）');
  must(seg, "is_test=0 OR is_test IS NULL", 'is_test 兼容 NULL');
});
check('预算调优的消耗只认计费行（否则 ROAS 分母虚高、提前缩量）', () => {
  const bt = read('budget_tuner.js');
  const n = (bt.match(/SUM\(price_micros\)/g) || []).length;
  const ok = (bt.match(/SUM\(price_micros\)[\s\S]{0,220}?billable=1/g) || []).length;
  if (n === 0 || ok < 2) throw new Error('budget_tuner 仍有未过滤 billable 的消耗聚合（' + ok + '/' + n + '）');
});
check('媒体变现情报的请求分母不是"胜出数兜底"（bid_req_log 表名正确）', () => {
  const mi = read('monetization_intel.js');
  must(mi, 'FROM bid_req_log', '请求留痕表');
  if (/FROM\s+bid_request_log/i.test(mi)) throw new Error('仍在查询不存在的 bid_request_log（异常被 catch 吞掉 → 填充率恒 100%）');
  must(mi, 'COUNT(DISTINCT req_id) n FROM bid_req_log', '请求按 req_id 去重');
});
check('真频次 reach/frequency 排除重放/测试/演示（不能拿"机器看的次数"调频控）', () => {
  const rp = read('routes_reports.js');
  const seg = rp.slice(rp.indexOf('async function reachFrequency'), rp.indexOf('app.get(\'/api/analytics/reach\''));
  must(seg, "where.push('billable=1'", '只算计费行');
  must(seg, "NOT IN ('demo','internal','bot')", '剔除演示/内部/机器流量');
});
check('控制台/平台概览与广告主报表的金额同样只认 billable=1', () => {
  const cr = read('routes_console_reports.js');
  const crBare = (cr.match(/bid_win_log WHERE is_test=0 AND billable=1/g) || []).length;
  if (crBare > 0) throw new Error('routes_console_reports 仍有未兼容 NULL 的 is_test 过滤（' + crBare + '）');
  must(cr, 'WHERE bwl.billable=1 AND (bwl.is_test=0 OR bwl.is_test IS NULL)', '素材/计划报表口径');
  must(cr, 'GROUP BY bwl.creative_id', '素材报表');
  must(cr, 'GROUP BY bwl.campaign_id', '计划报表');
  const po = read('routes_platform_ops.js');
  must(po, 'COALESCE(SUM(p),0) g FROM (SELECT req_id, MAX(price_micros) p', '24h 胜出按拍卖去重');
  must(po, 'billable=1 AND (is_test=0 OR is_test IS NULL)', '24h 胜出只算计费行');
  const ac = read('routes_advertiser_console.js');
  must(ac, 'WHERE billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY campaign_id', '计划列表花费口径');
  must(ac, 'SUM(price_micros) spent FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1', '生命周期花费口径');
  const acBare = (ac.match(/bid_win_log WHERE is_test=0 AND billable=1(?! AND \(w\.is_test)/g) || []).length;
  if (acBare > 0) throw new Error('routes_advertiser_console 仍有未兼容 NULL 的 is_test 过滤（' + acBare + '）');
  must(ac, 'JOIN bid_win_log w ON w.device_id=co.device_id AND w.billable=1', '留存 Cohort 花费口径');
});
check('媒体收入明细（imp_ids 查询）不返回未计费/测试曝光', () => {
  const py = read('routes_payout.js');
  must(py, 'WHERE publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND imp_id IN', 'ad-revenue 明细口径');
});
check('告警规则用去重后的请求/胜出（填充率误报会直接误伤媒体）', () => {
  const sv = read('server.js');
  const seg = sv.slice(sv.indexOf('async function evalPublisherRules'), sv.indexOf('async function evalPublisherRules') + 2200);
  must(seg, 'COUNT(DISTINCT req_id) c FROM bid_req_log', '请求按 req_id 去重');
  must(seg, 'SUM(mp),0) gross FROM (SELECT req_id, MAX(price_micros) mp', '胜出按拍卖去重');
});
check('广告主频次分布按设备聚合（按 imp_id 分组恒为 1 次 → 指标等于没做）', () => {
  const ac = read('routes_advertiser_console.js');
  const i = ac.indexOf('频次分析');
  const j = ac.indexOf('CSV 导出', i);
  if (i < 0 || j < 0) throw new Error('定位不到频次分析代码段');
  const seg = ac.slice(i, j);
  if (/GROUP BY w\.imp_id/.test(seg)) throw new Error('频次仍按 imp_id 分组：imp_id 全表唯一 → 分布恒为「1 次: 全部」');
  must(seg, 'GROUP BY w.device_id', '按设备聚合曝光次数');
  must(seg, "w.device_id<>''", '空设备不能聚成一个"超级用户"');
  must(seg, 'w.billable=1', '只认计费曝光');
});
check('转化漏斗 / 留存 Cohort 的曝光侧只认计费行且排除空设备', () => {
  const ga = read('growth_attrib.js');
  must(ga, 'DAY AND x.billable=1 AND (x.is_test=0 OR x.is_test IS NULL)', '漏斗曝光口径');
  const ac = read('routes_advertiser_console.js');
  const i = ac.indexOf("app.get('/api/advertiser/cohort'");
  const cohort = ac.slice(i, i + 7000);
  must(cohort, 'GROUP BY w.device_id, DATE(w.created_at)', '活跃日按设备聚合');
  const n = (cohort.match(/device_id<>''/g) || []).length;
  if (n < 3) throw new Error('Cohort 曝光/活跃/转化三条路径都要排除空 device_id（当前 ' + n + '/3）');
  must(cohort, 'AND bw.billable=1 AND (bw.is_test=0 OR bw.is_test IS NULL)', '转化 Cohort 只认计费曝光');
});
check('建表语句不会被保留字/Miss 静默吞掉（运维记录必须真能落库）', () => {
  const sv = read('server.js');
  must(sv, 'CREATE TABLE IF NOT EXISTS reconciliation_runs', '对账运行记录建表');
  if (/run_date DATE,\s*rows\s+INT/.test(sv)) {
    throw new Error('reconciliation_runs.rows 未加反引号：rows 是 MySQL 8 保留字 → CREATE 语法错误被 catch 吞掉，表永远建不出来');
  }
  const rr = read('routes_reconciliation.js');
  must(rr, 'INSERT INTO reconciliation_runs (run_date,`rows`', 'INSERT 列名同样转义');
  const ca = read('routes_creative_auto.js');
  must(ca, 'CREATE TABLE IF NOT EXISTS creative_ab_audit', 'A/B 审计表必须有人建');
  const hits = (ca.match(/await ensureAbAuditTable\(\)/g) || []).length;
  if (hits < 2) throw new Error('两处 A/B 审计写入前都要确保建表（当前 ' + hits + '/2）');
});
check('广告主洞察与报表同口径（单一事实源 adv_kpi）', () => {
  // 2026-12-04 P0：insights.agg 已不再手写 SQL，改为委托 adv_kpi.kpiOf。
  // 断言必须跟着事实源走，否则把 SQL 收敛到一处后旧断言会永远误报。
  const ins = read('insights.js');
  const kpi = read('adv_kpi.js');
  must(ins, "require('./adv_kpi')", '洞察 KPI 必须走单一事实源');
  must(ins, 'advKpi.kpiOf(this.pool', 'insights.agg 必须委托 kpiOf');
  // 过滤片段在 winWhere 里用 ${w}/${a} 别名内插，断言只看条件本身。
  must(kpi, 'billable = 1', '事实源只认计费行');
  must(kpi, 'is_test = 0', '事实源排除测试行');
  must(kpi, "traffic_class NOT IN ('unknown','internal')", '事实源排除内部/未分类流量');
  must(kpi, 'COUNT(DISTINCT w.imp_id)', '事实源按曝光去重');
});

check('身份视图 / 数据合作社 / 媒体对账的设备数排除空 device_id', () => {
  const ac = read('routes_attribution_console.js');
  must(ac, "COUNT(DISTINCT CASE WHEN device_id<>'' THEN device_id END) devices", '身份视图独立设备');
  const dc = read('data_coop.js');
  must(dc, "COUNT(DISTINCT CASE WHEN w.device_id<>'' THEN w.device_id END) devices", '数据合作社设备数');
  const dp = read('data_pipeline.js');
  must(dp, 'COUNT(DISTINCT CASE WHEN w.device_id<>', '媒体对账独立设备（排除空设备）');
  must(dp, 'THEN w.device_id END) devs', '媒体对账独立设备别名');
  if (/COUNT\(DISTINCT (w\.)?device_id\)/.test(ac + dc + dp)) {
    throw new Error('仍存在把空串当一台设备去重的 COUNT(DISTINCT device_id)（会把 reach 多算 1、频次压低）');
  }
});
check('对账两端同为生产口径：胜出侧排除 is_test，账本侧只认 billable=1 且非不可偿付', () => {
  const dp = read('data_pipeline.js');
  must(dp, 'WHERE a.advertiser=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND ', '广告主对账营收侧');
  must(dp, 'WHERE w.publisher=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND ', '媒体对账营收侧');
  const rr = read('routes_reconciliation.js');
  must(rr, 'FROM adv_ledger WHERE DATE(created_at)=? AND billable=1 AND insufficient=0', '日对账账本侧');
  must(rr, 'FROM bid_win_log WHERE DATE(created_at)=? AND billable=1 AND (is_test=0 OR is_test IS NULL)', '日对账营收侧');
});
check('IMPRESSIONS 目标进度与 pacing 同口径（测试链路不消耗展示目标）', () => {
  const pc = read('pacing.js');
  must(pc, 'COALESCE(billable,1)=1 AND (is_test=0 OR is_test IS NULL) AND created_at >= CURDATE()', 'pacing 今日展示数');
  const ac = read('routes_advertiser_console.js');
  must(ac, 'COALESCE(billable,1)=1 AND (is_test=0 OR is_test IS NULL) AND created_at >= CURDATE()', '进度展示同口径');
});
check('增长 Agent / 案例 / 漏斗 / 收入明细的胜出侧都排除 is_test', () => {
  const ag = read('routes_agent.js');
  const n = (ag.match(/billable\s*=\s*1 AND \(w\.is_test=0 OR w\.is_test IS NULL\)/g) || []).length
    + (ag.match(/billable=1 AND \(is_test=0 OR is_test IS NULL\)/g) || []).length;
  if (n < 6) throw new Error('routes_agent 仍有未排除 is_test 的胜出聚合（' + n + '/6）');
  must(read('case_study.js'), 'WHERE billable=1 AND (is_test=0 OR is_test IS NULL)', '案例概览');
  must(read('routes_growth_sop.js'), 'billable=1 AND (is_test=0 OR is_test IS NULL) THEN price_micros', 'SOP 漏斗消耗');
  must(read('routes_product_events.js'), 'billable=1 AND (is_test=0 OR is_test IS NULL) AND product_key', '产品收入');
  must(read('routes_console_reports.js'), 'billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY DATE(created_at)', '归因日序列');
});

check('模型负样本 / 创意闭环节奏 / 受众分布只取生产链路', () => {
  must(read('bid_model.js'), 'billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at < NOW()-INTERVAL 30 MINUTE', '负样本扫描');
  const cl = read('creative_loop.js');
  const n = (cl.match(/is_test=0 OR (b\.)?is_test IS NULL/g) || []).length;
  if (n < 2) throw new Error('创意闭环的近 3 天曝光速度仍含测试流量（' + n + '/2）');
  must(read('routes_advertiser_extra.js'), 'w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL)', '受众分布');
});

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
