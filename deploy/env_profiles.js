'use strict';
/* deploy/env_profiles.js —— 三档环境的唯一事实源（本地开发 / 预发真实闭环 / 生产对外）
 *
 * 为什么要有这个东西：
 *   同一份代码在不同档位下必须是不同的行为，否则"真实数据闭环"永远验不了 ——
 *   sim 座席（本地造价的假需求方）只要还在参拍，成交里就混着假需求，
 *   媒体分成、大盘 eCPM/CTR 基准、对账都会被污染（历史对账差异约 -¥1100 即由此而来）。
 *   但一刀切关掉又会让本地联调没有对手方、演示页空掉 —— 所以必须按档位管理，而不是全局开关。
 *
 * 三档定义：
 *   local    本地开发/联调  —— sim 可开（有对手方）、演示账号可开、不切生产、自测可自助充值
 *   staging  预发/真实闭环  —— sim 必须关、只留自有 DSP + 真实充值账户、平台生产模式、因子日志开（为切正赛攒对照）
 *   prod     生产对外      —— sim 必须关、外部需求方只允许 type='http' 真实询价、演示账号关、禁止自助充值
 *
 * 用法：
 *   node deploy/env_profiles.js                 # 打印三档对照表
 *   node deploy/env_profiles.js staging         # 打印该档位的 KEY=VALUE（供 shell 注入）
 *   node deploy/env_profiles.js staging --json  # JSON 输出
 */
const PROFILES = {
  local: {
    label: '本地开发 / 联调',
    desc: 'sim 座席可开（有对手方，便于压测与联调）；演示账号可开；平台保持 test；自助充值开放',
    env: {
      NODE_ENV: 'development',
      ENABLE_EXTERNAL_DSP: '1',      // 允许外部需求方参拍（含 sim）
      ENABLE_EXTERNAL_DSP_SIM: '1',  // 本地联调需要对手方
      ENABLE_DEMO_ACCOUNTS: '1',
      ALLOW_SELF_RECHARGE: '1',      // 自己给自己充值，方便跑通漏斗
      ECPM_PRIME_RANK: '0',          // 双跑
      ECPM_FACTOR_LOG: '0',
      SHADOW_DRIFT: '0',
      NEURAL_ENGINE: '1',
      platform_mode: 'test',
      sim_allowed: true,
    },
  },
  staging: {
    label: '预发 / 真实闭环验证',
    desc: 'sim 座席强制关闭，只留自有 DSP + 真实充值账户；平台 production；因子日志开，为 eCPM′ 切正赛攒对照',
    env: {
      NODE_ENV: 'production',
      ENABLE_EXTERNAL_DSP: '1',
      ENABLE_EXTERNAL_DSP_SIM: '0',  // ★ 关键：sim 一律不参拍
      ENABLE_DEMO_ACCOUNTS: '0',
      ALLOW_SELF_RECHARGE: '1',      // 预发仍允许自助入账（否则自己都没法充值验证闭环）
      ECPM_PRIME_RANK: '0',          // 仍双跑，等因子日志攒够再按垂类切 1
      ECPM_FACTOR_LOG: '1',
      SHADOW_DRIFT: '1',
      NEURAL_ENGINE: '1',
      platform_mode: 'production',
      sim_allowed: false,
    },
  },
  prod: {
    label: '生产对外',
    desc: 'sim 强制关闭；外部需求方只允许 type=http 真实询价（EXTERNAL_DSP_HTTP）；演示账号关；禁止自助充值',
    env: {
      NODE_ENV: 'production',
      ENABLE_EXTERNAL_DSP: '1',
      ENABLE_EXTERNAL_DSP_SIM: '0',  // ★ 生产绝不允许 sim 参拍
      ENABLE_DEMO_ACCOUNTS: '0',
      ALLOW_SELF_RECHARGE: '0',      // 必须走「申请充值 → 运营核验 → 批准入账」
      ECPM_PRIME_RANK: '0',          // 默认双跑；按垂类验证通过后再逐类置 1
      ECPM_FACTOR_LOG: '1',
      SHADOW_DRIFT: '1',
      NEURAL_ENGINE: '1',
      platform_mode: 'production',
      sim_allowed: false,
      // 真实外部需求方：name=url 逗号分隔；不配则只有自有 DSP（冷启动期的正常状态）
      EXTERNAL_DSP_HTTP: '',
    },
  },
};

// 不注入进程环境、只作为文档/校验用的元字段
const META_KEYS = ['platform_mode', 'sim_allowed', 'label', 'desc'];

module.exports = { PROFILES, META_KEYS };

if (require.main === module) {
  const which = process.argv[2];
  if (!which) {
    console.log('可用档位：local / staging / prod\n');
    const keys = ['NODE_ENV', 'ENABLE_EXTERNAL_DSP_SIM', 'ENABLE_DEMO_ACCOUNTS', 'ALLOW_SELF_RECHARGE', 'ECPM_PRIME_RANK', 'ECPM_FACTOR_LOG', 'platform_mode'];
    console.log(['档位'.padEnd(10), ...keys.map(k => k.padEnd(24))].join(''));
    for (const [k, p] of Object.entries(PROFILES)) {
      console.log([k.padEnd(10), ...keys.map(key => String(p.env[key]).padEnd(24))].join(''));
    }
    console.log('\n用法：node deploy/env_profiles.js <档位> [--json]');
    process.exit(0);
  }
  const p = PROFILES[which];
  if (!p) { console.error('未知档位：' + which); process.exit(1); }
  if (process.argv.includes('--json')) { console.log(JSON.stringify(p, null, 2)); process.exit(0); }
  for (const [k, v] of Object.entries(p.env)) {
    if (META_KEYS.indexOf(k) >= 0) continue;
    console.log(k + '=' + v);
  }
}
