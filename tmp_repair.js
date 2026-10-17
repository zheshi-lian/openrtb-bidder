// 一次性修复：① 恢复全部段落样式 ② 删除过程语言 ③ 按新思路重写冷启动
const fs = require('fs');
const F = 'bp_unpacked/word/document.xml';
let xml = fs.readFileSync(F, 'utf8');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ── 拆段（解包后 XML 已美化，段落跨多行）──
const PARTS = xml.split(/(<\/w:p>)/);
const paras = [];
for (let i = 0; i < PARTS.length; i += 2) {
  const body = PARTS[i] + (PARTS[i + 1] || '');
  if (!/<w:p[ >]/.test(body)) { paras.push({ raw: body, text: '', skip: true }); continue; }
  let text = '';
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g; let m;
  while ((m = re.exec(body))) text += m[1];
  paras.push({ raw: body, text: text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'), skip: false });
}
const total = paras.filter(p => !p.skip).length;
console.log('段落总数: ' + total);

// ── 段落构造器（用正确样式）──
function mk(text, style) {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '<w:pPr/>';
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
}
const H1 = (t) => mk(t, '3');      // 章节标题
const H2 = (t) => mk(t, '4');      // 小节标题
const BODY = (t) => mk(t, '30');   // 正文

// ══════════════ ① 删除过程语言 ══════════════
const DROP = [
  'v4.0 修订说明', '① 定位改为「自有游戏打底', '② 新增 §8A', '③ 收入线收敛为 2 条。审核意见指出',
  '④ 明确「LLM 绝不进竞价热路径」为不可逾越', '⑤ ¥299 验证包不推出（团队决定）',
  '审核意见核心提示', '采纳结果（v4.0 已落实）', '另有两项团队决定已落实',
  '仍未落实、需创始人决策', '为什么必须拆开', '（团队决定，不可逾越）',
  '原定位语"7 天内拿到真实市场数据',
];
let dropped = 0;
paras.forEach((p, i) => {
  if (p.skip) return;
  if (DROP.some(d => p.text.indexOf(d) >= 0)) { p.raw = ''; p.text = ''; dropped++; }
});
console.log('删除过程语言段落: ' + dropped);

// ══════════════ ② 按文本特征恢复样式 ══════════════
let fixed = 0;
paras.forEach((p) => {
  if (p.skip || !p.raw) return;
  const t = p.text.trim();
  if (!t) return;
  const hasStyle = /<w:pStyle w:val="/.test(p.raw);
  // 顶层章节： "1. xxx" / "8A. xxx" / "附录 A：xxx"
  if (/^(\d{1,2}[A-Z]?\.\s|附录\s?[A-C]：)/.test(t) && t.length < 32) {
    if (!hasStyle || !/w:val="3"/.test(p.raw)) { p.raw = mk(t, '3'); fixed++; }
    return;
  }
  // 小节： "2.1 xxx" / "8A.1 xxx"
  if (/^\d{1,2}[A-Z]?\.\d+\s/.test(t) && t.length < 44) {
    if (!hasStyle || !/w:val="4"/.test(p.raw)) { p.raw = mk(t, '4'); fixed++; }
    return;
  }
  // 完全无 pPr 的裸段落 → 正文样式
  if (!/<w:pPr/.test(p.raw)) { p.raw = mk(t, '30'); fixed++; }
});
console.log('修复样式段落: ' + fixed);

// ══════════════ ③ 重写冷启动（3-5 家验证 → 情报工具扩量 → 数据 finetune）══════════════
// 3a. 章节标题与导语
{
  const i = paras.findIndex(p => p.text.indexOf('5. 冷启动：我们如何度过') >= 0);
  if (i >= 0) {
    paras.splice(i, 1,
      { raw: H1('5. 冷启动：先验证，再扩量，后飞轮'), text: '', skip: false },
      { raw: BODY('冷启动分三段，每段只解决一个问题，且每段自己就能独立成立：'), text: '', skip: false },
      { raw: BODY('第一段只求"跑通"——3 到 5 家种子客户足够证明这份报告能改变决策，不需要等 100 家。第二段用情报工具扩量，把获客从人情变成渠道。第三段让数据回流给模型做微调，飞轮才开始转。'), text: '', skip: false },
    );
    console.log('✓ 冷启动导语已重写');
  } else console.log('✗ 未找到 §5 标题');
}
// 3b. 四问四答表：需求闸门 100 家 → 3-5 家
{
  const i = paras.findIndex(p => p.text.indexOf('100 家付费验证用户（按新定价口径）') >= 0);
  if (i >= 0) { paras.splice(i, 1, { raw: BODY('3–5 家种子客户跑通闭环'), text: '', skip: false }); console.log('✓ 需求闸门改为 3-5 家'); }
}
// 3c. 三阶段路线表整体替换
{
  const keys = ['0 → 1：验证场', '1 → 10：互推网络', '10 → 100：效果交付'];
  const idxs = keys.map(k => paras.findIndex(p => p.text.indexOf(k) >= 0)).filter(x => x >= 0);
  if (idxs.length) {
    const first = Math.min(...idxs);
    // 删掉旧三行（每行约 5 个单元格段落）
    let removed = 0;
    for (let k = 0; k < 3; k++) {
      const s = paras.findIndex(p => keys.some(x => p.text.indexOf(x) >= 0));
      if (s < 0) break;
      // 该行含 5 个单元格，向后删到下一个阶段行或表尾
      let end = s + 1;
      while (end < paras.length && !keys.some(x => paras[end].text.indexOf(x) >= 0) && removed < 15) { end++; removed++; }
      paras.splice(s, end - s); removed += 0;
    }
    console.log('✓ 移除旧三阶段行 (' + removed + ' 段)');
    // 在表头后插入新三行（每行 5 格）
    const hdr = paras.findIndex(p => p.text.indexOf('进入下一阶段的条件') >= 0);
    if (hdr >= 0) {
      const row = (a, b, c, d, e) => [a, b, c, d, e].map(x => ({ raw: mk(x, null), text: '', skip: false }));
      const rows = [
        ...row('第一段 · 验证', '0–3 个月', '外部交易所采买 + 3–5 家种子客户', '种子客户（免费包 + 创始人 1v1 复盘）', '3–5 家拿到报告并认可"改变了决策"'),
        ...row('第二段 · 扩量', '3–9 个月', '种子客户接入 SDK 成为媒体 + 外部采买', '情报工具带来的精准线索自动转化', '线索→注册转化可度量；自有流量占展示 ≥ 20%'),
        ...row('第三段 · 飞轮', '9–18 个月', '双角色网络 + 外部 DSP 规模参拍', '持续投放 + 互推交换 + 收益转额度', '模型经 finetune 后 AUC 提升；月消耗 ¥1,000 万'),
      ];
      paras.splice(hdr + 1, 0, ...rows);
      console.log('✓ 插入新三阶段表');
    }
  }
}
// 3d. 新增 5.3 情报工具即扩量渠道 + 数据 finetune
{
  const anchor = paras.findIndex(p => p.text.indexOf('6. 产品：一个账户') >= 0);
  if (anchor >= 0) {
    const add = [
      { raw: H2('5.3 情报工具不只是获客，是扩量渠道'), text: '', skip: false },
      { raw: BODY('为什么 3–5 家就够：种子阶段要验证的只有一件事——这份报告能不能改变客户的决策。3 到 5 家足够看出复购与口碑，不需要等规模。'), text: '', skip: false },
      { raw: BODY('验证通过之后，扩量不靠销售人海，靠情报工具：每一个来查询自己 App 授权关系的人，本身就是精准线索（他已经在关心自己的变现结构）。查询免费，转化自然发生。'), text: '', skip: false },
      { raw: H2('5.4 数据回流：情报数据与验证数据共同喂给模型'), text: '', skip: false },
      { raw: BODY('情报工具每次查询沉淀一条真实 App 的技术栈与授权关系；客户接入后，验证报告的分市场 CPI、留存、付费数据回流。两类数据一起用于模型微调（finetune），而不是只靠平台自己的竞价日志。'), text: '', skip: false },
      { raw: BODY('模型越准 → 预估越准 → 出价越省、eCPM 越高 → 越多媒体接入 → 越多数据回流。这是飞轮真正的起点，也是轻资产模式唯一需要积累的资产。'), text: '', skip: false },
    ];
    paras.splice(anchor, 0, ...add);
    console.log('✓ 新增 5.3 / 5.4');
  } else console.log('✗ 未找到 §6 锚点');
}
// 3e. §1 亮点2 的冷启动描述同步
{
  const i = paras.findIndex(p => p.text.indexOf('冷启动靠结构，也靠花钱') >= 0);
  if (i >= 0) {
    paras.splice(i, 1, { raw: BODY('冷启动分三段：先用 3–5 家种子客户验证"报告能改变决策"，再用情报工具把获客从人情变成渠道，最后让情报与验证数据回流给模型做微调。早期仍需约 $95K 获客补贴与约 ¥60 万外部采买——轻资产省的是资产购置，不省数据采买。'), text: '', skip: false });
    console.log('✓ 亮点2 已同步');
  }
}

xml = paras.map(p => p.raw).join('');
fs.writeFileSync(F, xml);
console.log('\n已写回 document.xml');
