/**
 * 端到端链路走查：真实注册广告主 + 开发者两个账号，按真实业务需求走完整链路。
 * 每一步打印 PASS / FAIL，失败时打印响应以便定位。
 */
'use strict';
const BASE = 'http://127.0.0.1:8080';
const stamp = Date.now();

let pass = 0, fail = 0;
const fails = [];
function ok(step, detail) { pass++; console.log(`  ✅ ${step}${detail ? ' — ' + detail : ''}`); }
function bad(step, detail) { fail++; fails.push(step); console.log(`  ❌ ${step} — ${detail}`); }

async function call(method, path, body, token, apiKey) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (token) opt.headers.Authorization = 'Bearer ' + token;
  // 媒体侧自服务接口用 X-Api-Key（SDK 用 api_key 标识本媒体），不是 Bearer
  if (apiKey) opt.headers['X-Api-Key'] = apiKey;
  // 走查打 /ssp/bid 时声明测试写入：脚本造出来的胜出不是真实样本
  if (path === '/ssp/bid') opt.headers['x-test-write'] = '1';
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(BASE + path, opt);
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, json: j, ok: r.ok };
}
const J = (x) => JSON.stringify(x || {}).slice(0, 260);

(async () => {
  // ══════════ 广告主链路（对标 AppLovin ADVERTISE / AppDiscovery）══════════
  console.log('\n════ 广告主链路：开户 → 充值 → 建计划 → 素材 → 审核 → 参拍 → 看数 ════');

  const advUser = `e2e_adv_${stamp}@test.com`;
  const advScope = `E2E广告主${stamp}`;
  let s = await call('POST', '/api/signup/advertiser', {
    username: advUser, password: 'Test@123456', advertiser: advScope,
    company: 'E2E 测试科技有限公司', app_category: 'game',
    target_cpm_cny: 6, landing_url: 'https://dellai.xyz/', goal: 'install'
  });
  const advToken = s.json && s.json.token;
  if (s.ok && advToken) ok('① 广告主自助开户', `账号=${advUser} 作用域=${advScope}`);
  else { bad('① 广告主自助开户', `HTTP ${s.status} ${J(s.json)}`); }

  // ② 邮箱验证（演示模式验证码随注册返回）
  const vcode = s.json && (s.json.verify_code || (s.json.verify && s.json.verify.code));
  if (vcode) {
    let v = await call('POST', '/api/signup/verify-email', { username: advUser, code: vcode, type: 'advertiser' });
    v.ok ? ok('② 邮箱验证', `code=${vcode}`) : bad('② 邮箱验证', J(v.json));
  } else {
    console.log('  ⚪ ② 邮箱验证 — 注册响应未返回验证码（可能已验证或 SMTP 模式），跳过');
  }

  // ③ 查余额（开户应为 0）
  let b = await call('GET', '/api/advertiser/balance', null, advToken);
  const bal = b.json && b.json.balance_cny;
  b.ok && bal === 0 ? ok('③ 开户余额为 0（未充值不参拍，符合资金安全设计）')
                     : bad('③ 查余额', `HTTP ${b.status} ${J(b.json)}`);

  // ④ 建计划
  let c = await call('POST', '/api/campaign', {
    name: 'E2E·游戏买量-CPM', budget_cny: 5000, target_cpm_cny: 6,
    goal_type: 'CPM', app_category: 'game', country: 'CN',
    landing_url: 'https://dellai.xyz/', creative_html: '<div>E2E 创意</div>'
  }, advToken);
  const cid = c.json && c.json.id;
  c.ok && cid ? ok('④ 创建广告计划', `计划 #${cid}`) : bad('④ 创建广告计划', `HTTP ${c.status} ${J(c.json)}`);

  // ⑤ 建素材
  let cr = await call('POST', '/api/creatives', {
    title: 'E2E·横幅素材', format: 'banner', type: 'html',
    content: '<div style="padding:12px;background:#3b82f6;color:#fff">E2E 广告</div>',
    width: 320, height: 50, landing_url: 'https://dellai.xyz/', creative_status: 'approved'
  }, advToken);
  const crid = cr.json && cr.json.id;
  cr.ok && crid ? ok('⑤ 创建素材', `素材 #${crid}`) : bad('⑤ 创建素材', `HTTP ${cr.status} ${J(cr.json)}`);

  // ⑥ 绑定素材到计划（此前报"绑定 0 个"的环节）
  if (cid && crid) {
    let bd = await call('POST', `/api/campaign/${cid}/creatives`, { creative_ids: [crid] }, advToken);
    const attached = bd.json && bd.json.attached;
    (bd.ok && Array.isArray(attached) && attached.length > 0)
      ? ok('⑥ 绑定素材到计划', `已绑定 ${attached.length} 个（attached=${JSON.stringify(attached)}）`)
      : bad('⑥ 绑定素材到计划', `HTTP ${bd.status} ${J(bd.json)}`);
  }

  // ⑦ 计划审核状态
  let cl = await call('GET', '/api/campaigns', null, advToken);
  const mine = (cl.json && (cl.json.campaigns || cl.json) || []).find
    ? (cl.json.campaigns || cl.json).find(x => x.id === cid) : null;
  const rv = mine && mine.review_status;
  console.log(`  ⚪ ⑦ 计划审核状态 = ${rv || '(未取到)'} ${rv === 'pending' ? '（新计划默认待审，符合审核门禁设计）' : ''}`);

  // ⑧ 真实竞价（未充值/未审核时应由自有 DSP 或模拟 seat 响应）
  let bid = await call('POST', '/openrtb2/bid', {
    id: 'e2e_adv', imp: [{ id: 'i1', bidfloor: 2, ext: { cat: 'game', ad_type: 'banner' } }],
    site: { domain: 'dellai.xyz' }, device: { ua: 'Mozilla/5.0', ip: '1.2.3.4', os: 'web' }
  });
  const wf = bid.json && bid.json.ext && bid.json.ext.waterfall;
  bid.ok && wf ? ok('⑧ 发起真实竞价', `参拍 ${wf.participant_count} 家，胜出=${wf.winner}，成交价 ¥${(wf.second_price_micros / 1e6).toFixed(2)}`)
               : bad('⑧ 发起真实竞价', `HTTP ${bid.status} ${J(bid.json)}`);

  // ══════════ 开发者链路（对标 AppLovin MAX）══════════
  console.log('\n════ 开发者链路：入驻 → 密钥 → 建应用 → 建广告单元 → 自检 → 收益 ════');

  const pubDomain = `e2e-pub-${stamp}.example.com`;
  const pubEmail = `e2e_pub_${stamp}@test.com`;
  let p = await call('POST', '/api/publisher', {
    domain: pubDomain, name: 'E2E 开发者', email: pubEmail,
    site_url: `https://${pubDomain}`, cat: 'game', geo: 'CN', keywords: '休闲游戏', payout_rate: 0.7
  });
  const pubKey = p.json && (p.json.api_key || (p.json.publisher && p.json.publisher.api_key) || p.json.key);
  p.ok ? ok('① 开发者入驻（域名）', `域名=${pubDomain}｜响应字段=${Object.keys(p.json || {}).join(',')}`)
       : bad('① 开发者入驻', `HTTP ${p.status} ${J(p.json)}`);
  if (!pubKey) console.log('  ⚠ 入驻响应未见 api_key：' + J(p.json));

  // ② 取接入密钥（媒体侧用 X-Api-Key）
  let k = await call('GET', '/api/publisher/key', null, null, pubKey);
  k.ok ? ok('② 获取接入密钥（api_key）', `key=${String((k.json || {}).api_key || pubKey).slice(0, 12)}…`)
       : bad('② 获取接入密钥', `HTTP ${k.status} ${J(k.json)}`);

  // ③ 建应用（广告单元必须归属应用）—— 端点为 /api/apps，鉴权用 X-Api-Key
  let app = await call('POST', '/api/apps', {
    name: 'E2E 应用', platform: 'android', bundle: `com.e2e.${stamp}`, publisher: pubDomain
  }, null, pubKey);
  const appId = app.json && (app.json.id || app.json.app_id);
  app.ok && appId ? ok('③ 创建应用', `app_id=${appId}`) : bad('③ 创建应用', `HTTP ${app.status} ${J(app.json)}`);

  // ④ 建广告单元
  if (appId && pubKey) {
    let au = await call('POST', '/api/ad-units', {
      publisher: pubDomain, app_id: appId, name: 'E2E 激励视频位',
      format: 'rewarded', size: '320x480', floor_cny: 2, network: 'bidding'
    }, null, pubKey);
    au.ok ? ok('④ 创建广告单元', J(au.json).slice(0, 120)) : bad('④ 创建广告单元', `HTTP ${au.status} ${J(au.json)}`);
    var auId = au.json && (au.json.ad_unit_id || au.json.id);
  }

  // ⑤ 集成自检
  let ig = await call('POST', '/api/publisher/integrity', { domain: pubDomain }, null, pubKey);
  ig.ok ? ok('⑤ 集成自检', J(ig.json).slice(0, 150)) : bad('⑤ 集成自检', `HTTP ${ig.status} ${J(ig.json)}`);

  // ⑥ 用该媒体域名发起竞价，验证其流量能被买。
  //    注意：必须带真实设备信息（UA / ip / device_fp / 机型），否则反作弊判定 bot signals 直接拒答（nbr=3）。
  let pbid = await call('POST', '/ssp/bid', {
    id: 'e2e_pub', site: { domain: pubDomain, page: `https://${pubDomain}/` },
    imp: [{
      id: 'i1', bidfloor: 2, tagid: auId || 'au_1',
      ext: { cat: 'game', ad_type: 'rewarded', device_fp: 'e2efp_' + stamp, ad_unit_id: auId || '' }
    }],
    device: {
      ua: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
      ip: '223.104.3.10', os: 'Android', osv: '13', model: 'SM-S918B',
      devicetype: 1, w: 1080, h: 1920, geo: { country: 'CN' }
    },
    user: { id: 'e2euser_' + stamp }
  });
  const pseat = pbid.json && pbid.json.seatbid && pbid.json.seatbid[0];
  pbid.ok && pseat ? ok('⑥ 该媒体流量参与竞价', `seat=${pseat.seat} 价 ¥${(pseat.bid[0].price / 1e6).toFixed(2)}`)
                   : bad('⑥ 该媒体流量参与竞价', `HTTP ${pbid.status} ${J(pbid.json)}`);

  console.log(`\n════ 走查汇总：PASS ${pass} / FAIL ${fail} ════`);
  if (fails.length) console.log('失败环节：\n  - ' + fails.join('\n  - '));
})().catch(e => { console.error('走查脚本异常:', e.message); process.exit(1); });
