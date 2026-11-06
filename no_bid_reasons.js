/**
 * no_bid_reasons.js —— 「为什么没广告」原因码的单一真源（SSOT）
 * ===========================================================================
 * 2026-11-06 按「不改口径、把实现做实」落地。此前有三份互相漂移的口径：
 *   ① bid_kernel.js 内的 NO_BID_REASON_CODE（热路径 by_campaign 用）；
 *   ② data_pipeline.js 内的 REASON_DICT / COUNTER_TO_REASON（运营报表 / 指标字典用）；
 *   ③ /ssp/bid 与 /openrtb2/bid 空拍时各写一句 note（"检查底价/品类/地域与预算"）。
 * 后果：同一个 no-bid，竞价响应里叫 CAT_MISMATCH、报表里叫"品类不匹配"、note 却在暗示底价，
 * 且 candidates=0（冷快照 / 未自报品类 / 桶里没库存）时所有计数器都是 0 —— 一句原因都说不出。
 *
 * 本模块只做三件事，绝不改竞价决策：
 *   1. 固定枚举 + 中文文案 + 「怎么解决」hint，一份常量三处共用；
 *   2. summarize(state) 纯函数：把【本次真实状态】折成稳定、可断言、带计数的原因清单；
 *   3. fallback()：内核异常 / 自有 DSP 没回时，也给出真实原因而不是编一句"检查配置"。
 *
 * 纪律（改这里前先读）：
 *   · 每一条 reason 必须有真实依据：要么来自 _skip 的真实计数，要么来自可观测状态
 *     （快照 ready、候选数、请求侧品类集合、请求底价、池级统计）。没有依据时明确返回
 *     UNEXPLAINED_NO_BID「未归类」，绝不猜一个看起来合理的原因。
 *   · reasons / primary / summary 是【新增字段】，原有 no_bid_reasons 的
 *     candidates / by_campaign / 各计数器键 / pool / pool_hint 全部保留，消费方不受影响。
 */
'use strict';

// 热路径计数器 → 原因码。必须与 bid_kernel.js 里每一处 _skip(k) 的 k 一一对应。
const COUNTER_TO_REASON = {
  cat_mismatch_skip: 'CAT_MISMATCH',
  promo_web_vs_app: 'SURFACE_MISMATCH',
  promo_app_vs_web: 'SURFACE_MISMATCH',
  promo_platform_mismatch: 'OS_MISMATCH',
  geo_mismatch: 'GEO_MISMATCH',
  device_target_skip: 'DEVICE_MISMATCH',
  os_target_skip: 'OS_MISMATCH',
  format_target_skip: 'FORMAT_MISMATCH',
  no_creative_format: 'CREATIVE_FORMAT_GAP',
  exclude_audience_skip: 'AUDIENCE_EXCLUDED',
  audience_mismatch: 'AUDIENCE_MISMATCH',
  retarget_skip: 'RETARGET_NOT_IN_POOL',
  interest_mismatch: 'INTEREST_MISMATCH',
  lookalike_skip: 'LOOKALIKE_MISS',
  creative_empty_precheck: 'CREATIVE_EMPTY',
  creative_format_mismatch: 'CREATIVE_FORMAT_GAP',
  below_floor_precheck: 'BELOW_FLOOR',
  bid_below_floor: 'BELOW_FLOOR',
  bid_floor_skip: 'BELOW_FLOOR',
  bid_shading_skip: 'BID_SHADING',
  brand_safety_skip: 'BRAND_SAFETY',
  freq_cap_skip: 'FREQ_CAP',
  freq_cap_session_skip: 'FREQ_CAP_SESSION',
  daypart_skip: 'OUT_OF_DAYPART',
  pacing_skip: 'PACING_HOLD',
};

// 固定枚举词表（前端 / 指标字典直接渲染中文）
const REASON_DICT = {
  NO_CAMPAIGN: '没有任何在投计划',
  ACCOUNT_NOT_AUTHORIZED: '广告主未完成生产扣费授权（计划只能是沙箱）',
  PAUSED: '计划已暂停',
  REVIEW_PENDING: '计划/素材审核未通过',
  BUDGET_EXHAUSTED: '账户余额或计划预算耗尽',
  DAILY_CAP: '触达日预算上限',
  FREQ_CAP: '触达频次上限',
  FREQ_CAP_SESSION: '同会话频次上限',
  OUT_OF_DAYPART: '不在投放时段',
  PACING_HOLD: '预算节奏控制（pacing）暂缓',
  CAT_MISMATCH: '品类不匹配',
  GEO_MISMATCH: '地域不匹配',
  DEVICE_MISMATCH: '设备类型不匹配',
  OS_MISMATCH: '操作系统不匹配',
  FORMAT_MISMATCH: '广告主未投放该广告形态',
  INTEREST_MISMATCH: '兴趣定向不匹配',
  SURFACE_MISMATCH: '推广对象与库存类型不匹配（Web/App）',
  AUDIENCE_EXCLUDED: '命中排除受众（已安装/已转化）',
  AUDIENCE_MISMATCH: '未命中事件受众',
  RETARGET_NOT_IN_POOL: '再营销：设备不在受众池',
  LOOKALIKE_MISS: '相似人群不匹配',
  BELOW_FLOOR: '出价低于底价',
  BID_SHADING: '出价经 shading 后归零',
  BRAND_SAFETY: '品牌安全拦截',
  CREATIVE_EMPTY: '创意内容为空（不允许成交）',
  CREATIVE_FORMAT_GAP: '计划缺少该形态的可渲染素材',
  NO_CREATIVE: '计划没有可用素材',
  // 2026-11-06 新增：池级 / 请求级结构性原因（此前 candidates=0 时完全无解释）
  SNAPSHOT_COLD: '投放快照尚未预热',
  NO_CATEGORY_DECLARED: '请求未自报品类',
  NO_INVENTORY_FOR_CATEGORY: '该品类当前没有在投库存',
  NO_ELIGIBLE_CAMPAIGN: '在投计划都没进入本次候选池',
  BID_KERNEL_ERROR: '竞价内核异常，已降级为空响应',
  NO_OWN_RESPONSE: '自有需求方未返回可诊断结果',
  UNEXPLAINED_NO_BID: '本次无买方出价，原因未归类',
};

// 每条原因必须给「下一步做什么」，不能只给一个名词
const REASON_HINT = {
  NO_CAMPAIGN: '先建计划并启用；没有任何 status=1 的计划时不会有广告',
  ACCOUNT_NOT_AUTHORIZED: '完成生产投放授权（账号与结算 → 生产投放授权）',
  PAUSED: '在计划列表「投放状态」格点「启用」',
  REVIEW_PENDING: '绑定已过审素材会自动放行，或联系运营审核；驳回的按原因修改后重提',
  BUDGET_EXHAUSTED: '先充值到账（账户与结算 → 充值），计划预算也要大于 0',
  DAILY_CAP: '提高日预算或等次日重置',
  FREQ_CAP: '放宽计划频次上限',
  FREQ_CAP_SESSION: '放宽同会话频次上限',
  OUT_OF_DAYPART: '放宽投放时段',
  PACING_HOLD: '这是预算节奏的主动暂缓，属正常行为；想加速可提高日预算',
  CAT_MISMATCH: '让页面/SDK 自报与计划一致的品类（spec.cat / imp.ext.cat），或把计划品类改为不限（all）',
  GEO_MISMATCH: '放宽计划地域定向，或让请求带 device.geo.country',
  DEVICE_MISMATCH: '放宽设备类型定向（PC 也是真实用户）',
  OS_MISMATCH: '放宽系统定向（网页流量常见 windows/macos）',
  FORMAT_MISMATCH: '把该形态加进计划 ad_formats，或改为不限',
  INTEREST_MISMATCH: '清空 interest_target（AI 按落地页自动写入的标签会静默收窄流量）',
  SURFACE_MISMATCH: '把推广对象改成与库存一致（Web / App）',
  AUDIENCE_EXCLUDED: '检查排除受众配置与媒体屏蔽名单',
  AUDIENCE_MISMATCH: '放宽事件受众；未接 SDK 的设备无信号时平台一律放行',
  RETARGET_NOT_IN_POOL: '关闭再营销，或先跑一轮曝光把设备放进池子',
  LOOKALIKE_MISS: '关闭相似人群定向或补充种子曝光',
  BELOW_FLOOR: '把请求底价降到计划目标 CPM 以下，或提高计划目标 CPM（两者取小值须 ≥ 底价）',
  BID_SHADING: '检查一价 shading 配置与出价上限',
  BRAND_SAFETY: '检查品牌安全策略（bcat / badv / GARM 分级）与供给侧内容分类',
  CREATIVE_EMPTY: '给素材补 content / media_url，或给计划补兜底 creative_html',
  CREATIVE_FORMAT_GAP: '在素材库上传该形态的素材并绑定计划（视频位要有视频，任务位要有任务 JSON）',
  NO_CREATIVE: '在列表「素材」格绑定已过审素材',
  SNAPSHOT_COLD: '服务刚重启时投放快照 1–3 秒内预热完成，稍后重试即可；持续出现要查 campaign_store.refresh 的 SQL',
  NO_CATEGORY_DECLARED: 'SDK 传 spec.cat / 请求传 imp.ext.cat 声明这一屏的品类；平台不会替媒体猜页面内容',
  NO_INVENTORY_FOR_CATEGORY: '把计划品类改为不限（all）先跑通，或接入该品类的媒体库存',
  NO_ELIGIBLE_CAMPAIGN: '核对审核状态、账户余额、计划启停与地域定向；详见 /api/ops/no-bid-explain',
  BID_KERNEL_ERROR: '查服务日志 [bid] scoreOwnDemand 异常堆栈；该响应不代表没有库存',
  NO_OWN_RESPONSE: '查 bid_trace.partners / responded 与自有 DSP 熔断状态；链路超时不等于没有库存',
  UNEXPLAINED_NO_BID: '带上本次 req id 查 /api/ops/trace 与 ext.no_bid_reasons，不要据此改配置',
};

// primary 的因果优先级：前提类 > 真实规则计数 > 结构性提示 > 未归类。
// 数值越大越靠前。同优先级按真实计数降序、再按 code 字典序，保证输出稳定可断言。
const PRIORITY = {
  BID_KERNEL_ERROR: 100,
  SNAPSHOT_COLD: 95,
  NO_CAMPAIGN: 90,
  NO_OWN_RESPONSE: 85,
  REVIEW_PENDING: 70,
  BUDGET_EXHAUSTED: 70,
  NO_INVENTORY_FOR_CATEGORY: 60,
  NO_ELIGIBLE_CAMPAIGN: 55,
  NO_CATEGORY_DECLARED: 45,
  UNEXPLAINED_NO_BID: 1,
};
const priorityOf = (code, count) => (PRIORITY[code] != null ? PRIORITY[code] : 50 + Math.min(30, Number(count) || 0));

function codeOf(counter) {
  return COUNTER_TO_REASON[String(counter)] || String(counter || '').toUpperCase();
}

// 从 no_bid_reasons（或任意计数器对象）里挑出【真实数字计数】，排除结构字段
function countersOf(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const k of Object.keys(src)) {
    if (k === 'candidates') continue;
    const v = src[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
  }
  return out;
}

function entry(code, count, extra) {
  const c = Number(count) || 0;
  return Object.assign({
    code, text: REASON_DICT[code] || code,
    hint: REASON_HINT[code] || '', count: c,
    priority: priorityOf(code, c),
  }, extra || {});
}

/**
 * 把本次竞价的真实状态折成稳定原因清单。纯函数，无 I/O、无副作用，可在 Node 里直接回归。
 * @param {object} s
 *   candidates          本场进入循环的计划数（_nbr.candidates）
 *   counters            _skip 计数对象（可直接传整个 _nbr）
 *   ctxCats             请求侧品类集合（数组）
 *   snapshotReady       campaignStore.ready()
 *   snapshotCampaigns   快照内在投计划总数（byId.size，-1 表示未知）
 *   snapshotCats        快照品类桶的键（数组）
 *   floorCny            本次请求底价（元/千次）
 *   maxTargetCpmCny     候选计划中最高的目标 CPM（元/千次）
 *   pool                SSP 侧查到的库级统计（可选）
 *   degraded            竞价内核是否异常降级
 *   noOwnResponse       自有需求方是否未返回可诊断结果
 * @returns {{primary:object, reasons:object[], summary:string, by_code:object}}
 */
function summarize(s) {
  const st = s || {};
  const candidates = Math.max(0, Number(st.candidates) || 0);
  const rawCounters = countersOf(st.counters || st);
  const ctxCats = Array.isArray(st.ctxCats) ? st.ctxCats.filter(Boolean).map(x => String(x).toLowerCase()) : [];
  const byCode = {};
  for (const k of Object.keys(rawCounters)) {
    const code = codeOf(k);
    byCode[code] = (byCode[code] || 0) + rawCounters[k];
    (byCode.__counters || (byCode.__counters = {}))[code] = (byCode.__counters[code] || []).concat(k);
  }
  const reasons = [];
  const push = (code, count, extra) => {
    if (reasons.some(r => r.code === code)) return;
    reasons.push(entry(code, count, extra));
  };

  // ① 前提类：这些状态下任何"配置建议"都是误导
  if (st.degraded) push('BID_KERNEL_ERROR', 1);
  if (st.snapshotReady === false) push('SNAPSHOT_COLD', 1);
  if (Number(st.snapshotCampaigns) === 0) push('NO_CAMPAIGN', 1);
  if (st.noOwnResponse && !st.degraded) push('NO_OWN_RESPONSE', 1);

  // ② 池级统计（SSP 在空拍分支查库得到，非热路径猜测）
  const pool = st.pool || null;
  if (pool && Number(pool.campaigns_on) === 0) push('NO_CAMPAIGN', 1);
  if (pool && Number(pool.review_pending) > 0) push('REVIEW_PENDING', pool.review_pending);
  if (pool && Number(pool.advertisers_zero_balance) > 0) push('BUDGET_EXHAUSTED', pool.advertisers_zero_balance);

  // ③ 候选池为 0：区分「没品类」/「该品类没库存」/「计划被静态条件挡下」。
  //   自有 DSP 没返回可诊断结果时根本不知道候选池里有什么，此时不许推断池级原因。
  if (!st.degraded && !st.noOwnResponse && candidates === 0 && Number(st.snapshotCampaigns) !== 0) {
    const snapCats = Array.isArray(st.snapshotCats) ? st.snapshotCats.map(x => String(x).toLowerCase()) : [];
    if (ctxCats.length && snapCats.length) {
      const hasBucket = ctxCats.some(c => snapCats.indexOf(c) >= 0 || snapCats.indexOf('all') >= 0);
      if (!hasBucket) push('NO_INVENTORY_FOR_CATEGORY', 1, {
        detail: '请求品类 ' + ctxCats.join('/') + '；快照品类桶 ' + snapCats.slice(0, 12).join('/'),
      });
    }
    if (!reasons.some(r => r.code === 'NO_INVENTORY_FOR_CATEGORY' || r.code === 'NO_CAMPAIGN'
      || r.code === 'REVIEW_PENDING' || r.code === 'BUDGET_EXHAUSTED')) {
      push('NO_ELIGIBLE_CAMPAIGN', 1);
    }
  }

  // ④ 请求侧品类缺失：候选池直接为空时它是根因（优先级高），
  //    已经有候选时只作补充提示，绝不盖过 _skip 的具体规则计数。
  if (!ctxCats.length && !st.degraded && !st.noOwnResponse) {
    push('NO_CATEGORY_DECLARED', 1, candidates === 0 ? { priority: 65 } : { priority: 35 });
  }

  // ⑤ 规则计数：真实 _skip 次数，按原因码合并
  const skipCounters = byCode.__counters || {};
  delete byCode.__counters;
  for (const code of Object.keys(byCode)) {
    push(code, byCode[code], { counters: skipCounters[code] || [] });
  }
  // 底价过高：把「谁高谁低」写成真实数字，而不是一句"检查底价"
  if (byCode.BELOW_FLOOR) {
    const e = reasons.find(r => r.code === 'BELOW_FLOOR');
    const f = Number(st.floorCny) || 0, m = Number(st.maxTargetCpmCny) || 0;
    if (e && f > 0) e.detail = '本次请求底价 ¥' + f.toFixed(2) + '/千次；候选计划最高目标 CPM ¥' + m.toFixed(2) + '/千次';
  }

  if (!reasons.length) push('UNEXPLAINED_NO_BID', 1);
  reasons.sort((a, b) => (b.priority - a.priority) || (b.count - a.count) || a.code.localeCompare(b.code));
  const primary = reasons[0];
  const summary = primary.text + '：' + (primary.hint || '暂无可执行建议')
    + (reasons.length > 1 ? '（另有 ' + (reasons.length - 1) + ' 项原因，见 ext.no_bid_reasons.reasons）' : '');
  return { primary, reasons, summary, by_code: byCode };
}

// 内核异常 / 自有 DSP 未回时的兜底：给真实原因，不编配置建议
function fallback(state) {
  const s = state || {};
  return summarize(Object.assign({ candidates: 0, snapshotReady: null, snapshotCampaigns: -1 }, s));
}

module.exports = {
  COUNTER_TO_REASON, REASON_DICT, REASON_HINT,
  codeOf, countersOf, summarize, fallback,
};
