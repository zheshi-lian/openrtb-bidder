// 真片源批量接线脚本（不入库仓库密钥；凭据走 .env ADMIN_TOKEN）
// 用途：把本地短剧切片 mp4 批量上传 → 建 rewarded 素材 → 审批 → 绑定计划 #306（保留既有绑定）。
// 用法：
//   node _upload_drama_clips.js --dir ./_drama_clips [--dry] [--advertiser 星座] [--landing https://dellai.xyz/drama/]
//   片源命名约定：可选时长后缀 `_<秒>s.mp4`（如 ep01_18s.mp4）；缺省 --dur 18。
// 纪律：rewarded 规格 = mp4、≥15s（RW_MIN_AD_SEC）、≤60s、≤8MB（creative_spec）；上传去重（md5 内容寻址）。
'use strict';
const fs = require('fs');
const path = require('path');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = String(process.argv[i] || '').replace(/^--/, '');
  if (['dry', 'dry-run'].includes(k)) args.dry = true;
  else { args[k] = process.argv[i + 1]; i++; }
}
const DIR = path.resolve(args.dir || './_drama_clips');
const ADVERTISER = args.advertiser || '星座';
const LANDING = args.landing || 'https://dellai.xyz/drama/';
const CAMPAIGN = Number(args.campaign || 306);
const DUR_DEFAULT = Number(args.dur || 18);
const BASE = 'http://127.0.0.1:8080';

function durOf(file) {
  const m = path.basename(file).match(/_(\d{1,3})s\.mp4$/i);
  return m ? Number(m[1]) : DUR_DEFAULT;
}
function log(...a) { console.log(...a); }

async function main() {
  const env = fs.readFileSync('.env', 'utf8');
  const ADMIN = (env.match(/^ADMIN_TOKEN=(.*)$/m) || [])[1].trim();
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN };
  const j = r => r.json();

  if (!fs.existsSync(DIR)) {
    log('片源目录不存在：' + DIR);
    log('把短剧切片 mp4 放进该目录（可带 _<秒>s 时长后缀），再跑一次。');
    process.exit(1);
  }
  const files = fs.readdirSync(DIR).filter(f => /\.mp4$/i.test(f)).map(f => path.join(DIR, f));
  if (!files.length) { log('目录里没有 mp4：' + DIR); process.exit(1); }

  // 规格预检（creative_spec：8MB / 15-60s）
  const plan = [];
  for (const f of files) {
    const size = fs.statSync(f).size;
    const dur = durOf(f);
    const ok = size <= 8 * 1024 * 1024 && dur >= 15 && dur <= 60;
    plan.push({ file: path.basename(f), sizeMB: +(size / 1048576).toFixed(2), dur, ok });
  }
  log('计划：' + plan.length + ' 个文件 → 计划 #' + CAMPAIGN + '（advertiser=' + ADVERTISER + '）');
  plan.forEach(p => log((p.ok ? '  ✓ ' : '  ✗ ') + p.file + '  ' + p.sizeMB + 'MB  ' + p.dur + 's' + (p.ok ? '' : '  （超规格：>8MB 或时长不在 15-60s）')));
  if (args.dry) { log('dry-run 结束，未上传。'); return; }
  const bad = plan.filter(p => !p.ok);
  if (bad.length) { log('有 ' + bad.length + ' 个文件超规格，已中止（可用 ffmpeg 转码后再跑）。'); process.exit(1); }

  // 上传 + 建素材 + 审批
  const newIds = [];
  for (const p of plan) {
    const f = path.join(DIR, p.file);
    const data = fs.readFileSync(f).toString('base64');
    const up = await fetch(BASE + '/api/creatives/upload', { method: 'POST', headers: H,
      body: JSON.stringify({ data, name: p.file, mime: 'video/mp4' }) }).then(j);
    if (!up.ok) { log('✗ 上传失败[' + p.file + ']: ' + (up.error || '')); continue; }
    log('  ↑ 上传 ' + p.file + ' → ' + up.url + (up.existed ? '（内容寻址去重命中）' : ''));
    const title = path.basename(p.file, '.mp4').replace(/[_-]?\d+s$/i, '') + ' · 短剧切片';
    const cr = await fetch(BASE + '/api/creatives', { method: 'POST', headers: H,
      body: JSON.stringify({ advertiser: ADVERTISER, format: 'rewarded', type: 'video', title,
        media_url: up.url, landing_url: LANDING, duration_sec: p.dur }) }).then(j);
    if (cr.error) { log('  ✗ 建素材失败: ' + cr.error); continue; }
    const ap = await fetch(BASE + '/api/creative/' + cr.id + '/approve', { method: 'PUT', headers: H }).then(j);
    log('  ✓ 素材 #' + cr.id + '「' + title + '」已建并' + (ap.ok ? '审批通过' : '审批待处理'));
    newIds.push(cr.id);
  }
  if (!newIds.length) { log('没有新素材可绑定。'); return; }

  // 绑定计划（保留既有绑定：creative_ids 全量传——2642 必须带上）
  const cur = await fetch(BASE + '/api/campaign/' + CAMPAIGN + '/creatives', { headers: H }).then(j);
  const keep = ((cur.creatives || [])).map(c => c.id).filter(id => !newIds.includes(id));
  const all = Array.from(new Set(keep.concat(newIds)));
  const bind = await fetch(BASE + '/api/campaign/' + CAMPAIGN, { method: 'PUT', headers: H,
    body: JSON.stringify({ creative_ids: all }) }).then(j);
  log('绑定计划 #' + CAMPAIGN + '：creative_ids=[' + all.join(', ') + '] → ' + JSON.stringify(bind).slice(0, 120));
  log('完成。到广告主报表确认素材轮换；旧素材 #2642 保留兜底。');
}
main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
