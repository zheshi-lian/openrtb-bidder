/**
 * geo_quality_gate.js —— GEO 健康分进入真实排序的受控灰度闸门
 * ----------------------------------------------------------------
 * 为什么不全站直接开：ecpm_prime 签收门禁要求 5000 影子样本（当前 17/5000），
 * 直接 ECPM_PRIME_RANK=1 等于拿全站流量做无对照实验，违反 release_gate 纪律。
 *
 * 灰度只影响【显式列名】的媒体域名，不绕过全站签收：
 *   GEO_QUALITY_GRAY=1
 *   GEO_QUALITY_DOMAINS=dellai.xyz,aiwriter.demo.app
 *
 * 命中灰度的请求用 ecpmPrime 排序（page_quality 真实影响赢家）；
 * 未命中仍走 bidMicros，并继续攒影子样本。二价清算口径不变。
 */
'use strict';

function domainsOf(env) {
  return new Set(String((env && env.GEO_QUALITY_DOMAINS) || '')
    .split(',').map((s) => String(s || '').trim().toLowerCase()).filter(Boolean));
}

function enabled(env) {
  return String((env && env.GEO_QUALITY_GRAY) || '') === '1';
}

/** 纯函数：本次竞价是否让 page_quality 真实参与排序 */
function applies(env, publisher) {
  if (!enabled(env)) return false;
  const p = String(publisher || '').toLowerCase().replace(/^www\./, '');
  return !!p && domainsOf(env).has(p);
}

function describe(env) {
  return {
    enabled: enabled(env),
    domains: [...domainsOf(env)],
    note: '灰度只影响列名域名的排序键，不绕过全站 ecpm_prime 签收门禁；二价清算不变。',
  };
}

module.exports = { enabled, domainsOf, applies, describe };
