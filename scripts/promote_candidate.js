#!/usr/bin/env node
'use strict';
/**
 * promote_candidate.js —— 候选权重入栏 producer（需求 R4 缺的最后一环）
 * ---------------------------------------------------------------------------
 * 门禁规则（scripts/baseline_signoff.js:checkCandidate）早已实现，但仓库里没有
 * `models/candidates/`，也没有任何脚本往里写产物 → `--check neural_bidding` 的
 * candidate_ok 永远 false，签收链路缺一段。这个脚本只负责【把真实训练产物搬进候选目录】。
 *
 * 纪律：
 *  · 不训练、不生成权重、不补造 eval 指标：两个输入文件必须已由训练/评测流程产出；
 *  · 入栏前先跑完整门禁（形状 / provenance=real-db-reallog / eval.pass / AUC / ECE），
 *    REJECT 一律不写；落盘后再复跑一次，防止复制过程损坏；
 *  · 绝不改 production.esmm.json / production.eval.json，绝不写签收审计、绝不改 gate：
 *    入栏只是「备好候选」，签收仍须走 baseline_signoff.js --record；
 *  · 默认只读预览，--apply 才写文件。
 *
 * 用法: node scripts/promote_candidate.js --weights <weights.json> --eval <eval.json> [--name <id>]
 *       node scripts/promote_candidate.js ... --apply
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const signoff = require('./baseline_signoff');

const argv = process.argv.slice(2);
function opt(k, d) { const i = argv.indexOf(k); return (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : d; }
const apply = argv.includes('--apply');
function refuse(msg) { console.error('REFUSED ' + msg); process.exitCode = 1; return false; }
function usage() {
  console.log('用法: node scripts/promote_candidate.js --weights <weights.json> --eval <eval.json> [--name <id>] [--apply]');
  console.log('说明: 只搬运真实训练/评测产物，不生成任何权重或指标；--apply 才写入 models/candidates/。');
}

(async () => {
  const weights = opt('--weights', ''), evalFile = opt('--eval', ''), nameArg = opt('--name', '');
  if (!weights || !evalFile) { usage(); return refuse('缺少 --weights / --eval'); }
  const wp = path.resolve(weights), ep = path.resolve(evalFile);
  if (!fs.existsSync(wp)) return refuse('NO_WEIGHT_FILE: ' + wp);
  if (!fs.existsSync(ep)) return refuse('NO_EVAL: ' + ep);
  const prodWeight = path.join(ROOT, 'models', 'production.esmm.json');
  if (wp === prodWeight) return refuse('候选不得指向当前 production 权重（入栏不是替换）');
  const name = nameArg || path.basename(wp, '.json');
  if (!/^[A-Za-z0-9_-]{1,48}$/.test(name)) return refuse('候选名只允许 [A-Za-z0-9_-]，收到: ' + name);

  let verdict;
  try { verdict = signoff.checkCandidate(wp, ep); }
  catch (e) { return refuse('门禁不可执行（production 基线文件缺失或损坏）: ' + e.message); }
  console.log('候选门禁 = ' + verdict.verdict + ' / ' + verdict.reason);
  if (verdict.verdict !== 'ACCEPT') {
    console.log('未入栏：门禁不通过。请用真实 reallog 训练 + 离线评测产出合规的权重与 eval 文件，不要手工改指标。');
    return refuse(verdict.reason);
  }

  const dir = path.join(ROOT, 'models', 'candidates');
  const dstW = path.join(dir, name + '.json');
  const dstE = path.join(dir, name + '.eval.json');
  console.log('将写入 ' + path.relative(ROOT, dstW) + ' + ' + path.relative(ROOT, dstE));
  if (!apply) { console.log('DRY RUN（--apply 才写入）'); return; }

  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(wp, dstW);
  fs.copyFileSync(ep, dstE);
  const again = signoff.checkCandidate(dstW, dstE);
  console.log('落盘复检 = ' + again.verdict + ' / ' + again.reason);
  if (again.verdict !== 'ACCEPT') return refuse('落盘副本门禁未通过: ' + again.reason);
  console.log('已入栏。未改 production 权重 / eval，未写签收审计，未改任何 gate。');
  console.log('当前候选清单: ' + JSON.stringify(signoff.listCandidates(), null, 2));
  console.log('下一步（人工签收，不在本脚本内）: node scripts/baseline_signoff.js --plan neural_bidding');
})().catch(e => { console.error('FATAL ' + e.message); process.exitCode = 1; });
