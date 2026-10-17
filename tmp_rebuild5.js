// 整段重建 §5 冷启动章节（结构已坏，文本完好）
const fs = require('fs');
const F = 'bp_unpacked/word/document.xml';
let s = fs.readFileSync(F, 'utf8');
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const A = s.indexOf('5. 冷启动');
const B = s.indexOf('6. 产品：一个账户');
if (A < 0 || B < 0 || B <= A) { console.log('✗ 定位失败 ' + A + '/' + B); process.exit(1); }
console.log('替换区域长度: ' + (B - A));

const H1 = (t) => `<w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
const H2 = (t) => `<w:p><w:pPr><w:pStyle w:val="4"/></w:pPr><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
const BD = (t) => `<w:p><w:pPr><w:pStyle w:val="30"/></w:pPr><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
const CW = [1400, 1300, 2300, 2200, 2212];        // 三阶段表 5 列，合计 9412
const CW4 = [1300, 1700, 3300, 1500, 1612];       // 四问四答 5 列
const CW3 = [1600, 3600, 4212];                   // 数据账 3 列
function cell(w, t, bold) {
  const rPr = bold ? '<w:rPr><w:b/><w:sz w:val="18"/></w:rPr>' : '<w:rPr><w:sz w:val="18"/></w:rPr>';
  return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>`
    + `<w:p><w:pPr><w:spacing w:after="20" w:line="276" w:lineRule="auto"/></w:pPr>`
    + `<w:r>${rPr}<w:t>${esc(t)}</w:t></w:r></w:p></w:tc>`;
}
function table(widths, rows) {
  let body = '';
  rows.forEach((r, ri) => {
    body += '<w:tr>' + r.map((c, ci) => cell(widths[ci], c, ri === 0)).join('') + '</w:tr>';
  });
  return `<w:tbl><w:tblPr><w:tblStyle w:val="33"/><w:tblW w:w="0" w:type="auto"/>`
    + `<w:jc w:val="center"/><w:tblBorders>`
    + `<w:top w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:left w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:right w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
    + `</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>`
    + `<w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/>`
    + `<w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/>`
    + `</w:tblCellMar></w:tblPr>`
    + `<w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
    + body + '</w:tbl>';
}

const sec =
  H1('5. 冷启动：先验证，再扩量，后飞轮') +
  BD('冷启动分三段，每段只解决一个问题，且每段自己就能独立成立：') +
  BD('第一段只求"跑通"——3 到 5 家种子客户足够证明这份报告能改变决策，不需要等 100 家。第二段用情报工具扩量，把获客从人情变成渠道。第三段让数据回流给模型做微调，飞轮才开始转。') +
  H2('5.0 冷启动四问四答') +
  BD('广告平台的冷启动不是一个问题，而是四个同时发生的问题。AppLink 对每一个都有对应的产品机制，而不是只靠补贴。') +
  table(CW4, [
    ['冷启动', '表现', 'AppLink 解法', '对应模块', '闸门'],
    ['需求冷启动', '没有广告主，媒体没收益',
      '① 验证包（¥2,000–5,000，多数转为投放额度）：开发者为"数据和结论"付费，而非为流量付费。原 ¥299 定价按测算仅得约 20 个安装，撑不起分市场结论，已不推出\n② 意图引擎主动发现正在找用户的应用，生成计划草稿 + 预估报告去触达',
      'Launchpad、intent_agent_llm', '3–5 家种子客户跑通闭环'],
    ['供给冷启动', '没有流量，广告主跑不出量',
      '① 外部交易所采买保底：一价 shading + 胜率模型，7 天内必出数据\n② 验证场用户默认接入 SDK，成为媒体；收益 1:1.2 兑换投放额度\n③ 自有 DSP 保底填充',
      'bid/shading、bid/winrate、双角色账户', '自有流量占展示 ≥ 20%'],
    ['模型冷启动', '没有历史数据，预估不准、出价乱',
      '① neural_bridge 离线预训练权重 + LLM 画像先验，第 0 天可用\n② 全局模型 + 个体模型融合，shading 内置探索\n③ 校准每 30 分钟 refit，ECE 门禁兜底\n④ shadow → canary → active，新模型不拿客户的钱试错',
      'neural_bridge、calibration、registry、eval_harness', 'AUC ≥ 0.65 且 ECE ≤ 0.02'],
    ['信任冷启动', '新平台报表没人信',
      '① 每份验证报告附 holdout 增量结论\n② S2S HMAC 双端账本逐笔对账\n③ 对接 AppsFlyer / Adjust 第三方归因 + SKAN',
      'incrementality、skan、结算账本', '结算差异率 ≤ 1%'],
  ]) +
  H2('5.1 三阶段路线（带量化闸门）') +
  table(CW, [
    ['阶段', '时间', '供给来源', '需求来源', '进入下一阶段的条件'],
    ['第一段 · 验证', '0–3 个月', '外部交易所采买 + 3–5 家种子客户', '种子客户（免费包 + 创始人 1v1 复盘）', '3–5 家拿到报告并认可"改变了决策"'],
    ['第二段 · 扩量', '3–9 个月', '种子客户接入 SDK 成为媒体 + 外部采买', '情报工具带来的精准线索自动转化', '线索→注册转化可度量；自有流量占展示 ≥ 20%'],
    ['第三段 · 飞轮', '9–18 个月', '双角色网络 + 外部 DSP 规模参拍', '持续投放 + 互推交换 + 收益转额度', '模型经 finetune 后 AUC 提升；月消耗 ¥1,000 万'],
  ]) +
  H2('5.2 冷启动数据账（回答"钱够不够买到数据"）') +
  BD('以第一阶段外部采买预算 ¥60 万为例（属于本轮"流量与补贴"预算 ¥375 万的一部分）：') +
  table(CW3, [
    ['环节', '假设', '结果'],
    ['外部采买展示', '平均 CPM ¥15（东南亚 / 拉美为主）', '约 4,000 万次展示'],
    ['点击', 'CTR 1.0%', '约 40 万次点击 → 足够训练 pCTR 塔'],
    ['安装 / 转化', '点击到安装 10%', '约 4 万次转化 → pCVR 塔达到可用样本量'],
    ['付费回传', '安装到付费 2–3%（经 MMP 回传）', '约 800–1,200 个付费样本 → pLTV 先用 LLM 先验 + 品类基准，逐步替换'],
    ['shading 节省', '一价拍卖少付 10–20%（目标，需 A/B 验证）', '同样预算多买 10–20% 的数据'],
  ]) +
  BD('结论：不到 ¥100 万的外部采买，就能让三塔模型在首批 3–5 个市场跨过准入线。以上为测算假设，需用内测真实数据替换。') +
  H2('5.3 情报工具不只是获客，是扩量渠道') +
  BD('为什么 3–5 家就够：种子阶段要验证的只有一件事——这份报告能不能改变客户的决策。3 到 5 家足够看出复购与口碑，不需要等规模。') +
  BD('验证通过之后，扩量不靠销售人海，靠情报工具：每一个来查询自己 App 授权关系的人，本身就是精准线索（他已经在关心自己的变现结构）。查询免费，转化自然发生。') +
  H2('5.4 数据回流：情报数据与验证数据共同喂给模型') +
  BD('情报工具每次查询沉淀一条真实 App 的技术栈与授权关系；客户接入后，验证报告的分市场 CPI、留存、付费数据回流。两类数据一起用于模型微调（finetune），而不是只靠平台自己的竞价日志。') +
  BD('模型越准 → 预估越准 → 出价越省、eCPM 越高 → 越多媒体接入 → 越多数据回流。这是飞轮真正的起点，也是轻资产模式唯一需要积累的资产。') +
  '\n';

s = s.slice(0, A) + sec + s.slice(B);
fs.writeFileSync(F, s);
const s2 = fs.readFileSync(F, 'utf8');
console.log('\n校验:');
console.log('  <w:tbl> ' + (s2.match(/<w:tbl>/g) || []).length + ' / ' + (s2.match(/<\/w:tbl>/g) || []).length);
console.log('  <w:tr>  ' + (s2.match(/<w:tr[ >]/g) || []).length + ' / ' + (s2.match(/<\/w:tr>/g) || []).length);
console.log('  <w:tc>  ' + (s2.match(/<w:tc[ >]/g) || []).length + ' / ' + (s2.match(/<\/w:tc>/g) || []).length);
console.log('  新长度: ' + s2.length);
