// _test_skan_verify.js —— REQ-G2 SKAN 验签启用回归（无 DB 依赖，纯函数路径）
// 覆盖验收标准：
//   ①有效签名通过 ②篡改签名被拒且 strict 下 rejected ③无钥=NO_PUBKEY 且不拒收（行为=现状）
//   ④SKAN_PUBKEY_FILE 路径配置可用（含 mtime 轮换）⑤SKAN_VERIFY=off 回退旧口径 ⑥skipVerify 联调通路
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const skan = require('./attribution/skan');
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  got=' + JSON.stringify(extra) : '')); }
}

(async function main() {
  // 自签 P-256 密钥对（仅测试用，等价于 Apple 提供的 spki PEM 形态）
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const sign = (s) => { const g = crypto.createSign('SHA256'); g.update(Buffer.from(s, 'utf8')); g.end(); return g.sign(privPem, 'base64'); };

  const payload = JSON.stringify({ version: '4.0', conversion_value: 12, source_id: 'abc', fidelity: 0 });

  console.log('[1] inline PEM（SKAN_PUBKEY_PEM）');
  process.env.SKAN_VERIFY = ''; process.env.SKAN_PUBKEY_FILE = '';
  process.env.SKAN_PUBKEY_PEM = pubPem;
  check('有效签名 verified=true', skan.verifyPostback(payload, sign(payload)).verified === true);
  const tampered = skan.verifyPostback(payload + ' ', sign(payload));
  check('篡改 payload → BAD_SIGNATURE', tampered.verified === false && tampered.reason === 'BAD_SIGNATURE', tampered);
  const badSig = skan.verifyPostback(payload, sign(payload + 'x'));
  check('错误签名 → BAD_SIGNATURE', badSig.verified === false && badSig.reason === 'BAD_SIGNATURE', badSig);

  console.log('[2] strict fail-closed（默认）：ingest 拒收无效签名');
  {
    const out = await skan.ingest({ payload, signature: sign(payload + 'x'), version: '4.0', conversion_value: 3 });
    check('rejected=true', out.rejected === true, out);
    check('verified=false', out.verified === false);
  }
  {
    const out = await skan.ingest({ payload, signature: sign(payload), version: '4.0', conversion_value: 3 });
    check('有效签名 rejected=false', out.rejected === false && out.verified === true, out);
  }

  console.log('[3] 无钥=现状（NO_PUBKEY，不拒收）');
  delete process.env.SKAN_PUBKEY_PEM;
  {
    const v = skan.verifyPostback(payload, sign(payload));
    check('reason=NO_PUBKEY', v.reason === 'NO_PUBKEY', v);
    const out = await skan.ingest({ payload, signature: sign(payload), version: '4.0' });
    check('无钥不拒收（行为=现状）', out.rejected === false && out.verified === false, out);
  }

  console.log('[4] SKAN_PUBKEY_FILE 路径配置 + mtime 轮换');
  {
    const f = path.join(__dirname, '_tmp_skan_test.pub.pem');
    fs.writeFileSync(f, pubPem);
    process.env.SKAN_PUBKEY_FILE = f;
    check('文件配置有效签名通过', skan.verifyPostback(payload, sign(payload)).verified === true);
    check('resolvePem 读到文件内容', String(skan.resolvePem()).includes('BEGIN PUBLIC KEY'));
    // 轮换：换一把新钥匙写同一文件（mtime 变化）→ 旧签名应失效、新签名应通过
    const { publicKey: pk2, privateKey: pr2 } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    fs.writeFileSync(f, pk2.export({ type: 'spki', format: 'pem' }));
    const priv2 = pr2.export({ type: 'pkcs8', format: 'pem' });
    const s2 = (s) => { const g = crypto.createSign('SHA256'); g.update(Buffer.from(s, 'utf8')); g.end(); return g.sign(priv2, 'base64'); };
    check('轮换后新签名通过', skan.verifyPostback(payload, s2(payload)).verified === true, skan.verifyPostback(payload, s2(payload)));
    fs.unlinkSync(f);
    process.env.SKAN_PUBKEY_FILE = '';
  }

  console.log('[5] SKAN_VERIFY=off 回退旧口径（无效签名不拒收，只标记）');
  {
    process.env.SKAN_PUBKEY_PEM = pubPem;
    process.env.SKAN_VERIFY = 'off';
    const out = await skan.ingest({ payload, signature: sign(payload + 'x'), version: '4.0' });
    check('off 模式 rejected=false', out.rejected === false && out.verified === false, out);
  }

  console.log('[6] skipVerify 联调通路');
  {
    process.env.SKAN_VERIFY = '';
    const out = await skan.ingest({ payload, signature: '', version: '4.0' }, { skipVerify: true });
    check('skipVerify rejected=false reason=SKIPPED', out.rejected === false && out.reason === 'SKIPPED', out);
  }

  console.log('[7] strictVerifyOn 开关语义');
  {
    process.env.SKAN_VERIFY = 'off'; check('off → false', skan.strictVerifyOn() === false);
    process.env.SKAN_VERIFY = ''; check('默认 → true', skan.strictVerifyOn() === true);
    process.env.SKAN_VERIFY = 'OFF'; check('大小写容忍 → false', skan.strictVerifyOn() === false);
    process.env.SKAN_VERIFY = '';
    delete process.env.SKAN_PUBKEY_PEM;
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('test crashed:', e); process.exit(1); });
