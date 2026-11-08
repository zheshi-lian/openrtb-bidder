'use strict';
/**
 * trusted_sample.js —— 可信样本谓词 SSOT（2026-11-08 数据复核修正）
 * ---------------------------------------------------------------------------
 * 为什么单独成文件：门槛计数点散在四处（ml_readiness 的 v5/focus_conv、
 * feature_store.neuralPairs、category_affinity.refresh），各写一份 SQL 条件
 * 必然漂移。上一轮只统一了「is_test / billable / campaign_id」三项，
 * 数据复核发现第四个漏洞：p1p3-* 压测域名的 17 个主体在 accounts 里
 * account_class='test'，却满足全部三项旧条件 → 7 天有 223 条压测流量
 * 被算成「可信样本」（占当时 1848 条的 12%）。
 *
 * 现在统一为：真实竞价胜出 + 计费 + 非测试 + 非压测/演示主体。
 * ⚠ NOT IN 子查询必须排除 NULL/空 scope：SQL 的 NOT IN 遇到 NULL 会返回 NULL，
 *   整行被静默丢弃，看起来像「没有数据」而不是「条件写错了」。
 */
const WIN_FILTER = `COALESCE(w.is_test,0)=0
  AND COALESCE(w.billable,1)=1 AND w.campaign_id>0
  AND COALESCE(w.publisher,'') NOT IN (
        SELECT scope FROM accounts
         WHERE account_class='test' AND scope IS NOT NULL AND scope <> '')
  AND COALESCE(w.publisher,'') NOT LIKE 'demo.%'
  AND COALESCE(w.publisher,'') <> '127.0.0.1:8080'`;

const EXCLUDES = Object.freeze([
  'is_test=1（测试链路）',
  'billable=0（零金额记账）',
  'campaign_id=0（外部/DSP/演示胜出）',
  "account_class='test' 的压测主体",
  'demo.* 演示域名与本地回环',
  '行为窗口未闭合 / 无胜出行的孤儿事件 / 合成样本',
]);

const NOTE = '可信 = 真实竞价胜出且计费、非测试、非压测/演示主体；同域名下的多产品由 product_key 区分，跨产品交叉投放是真实且有价值的（冷启动闭环证据），但 A_internal 主体之间的自营闭环互换不等于外部付费客户增量，也不自动满足聚焦簇门槛。';

// 2026-11-08 二次复核：只看 publisher 会把「多个产品」折叠成「一个媒体」，
// 进而误判成「平台自己投自己」。dellai.xyz 站群（含 Vercel 反代的星座互动版）
// 共用一个 publisher 域名，产品身份在 ad_units.product_key / bid_win_log.product_key。
const PRODUCT_NOTE = 'publisher 是域名级主体，product_key 才是产品级维度；判断是否跨产品交叉必须按 product_key × advertiser 拆开看，不能只看 publisher。自有产品间互换算真实交叉，但对外讲「外部客户增量」时还要按 accounts.account_class 区分主体归属。';

module.exports = { WIN_FILTER, EXCLUDES, NOTE, PRODUCT_NOTE };
