/**
 * 垂直增长模板 v1（BP §4.10.1）
 * ================================================================
 * 定义：把「广告位组合 + 任务阶段映射 + 默认出价/频控/UX 参数 + 归因目标」
 *      预置成一套可一键启用的套件。客户不需要理解竞价，只回答"我是哪类 App"。
 *
 * 为什么工程量不大：模板是【配置】，不是新引擎 —— 形态（ai_native）、阶段判定
 * （ai_interaction）、打断成本（UX_cost）、频控、归因目标都已上线。
 *
 * 纪律：
 *   - 只做 AI 簇内的模板，不铺全品类（BP §6.3「先一个簇，后全品类」）；
 *   - apply 幂等：同一 publisher + 同一模板重复应用不会重复建广告位；
 *   - deep_work / frustrated 明确「不下发」，写进模板而不是留给客户猜。
 */

const crypto = require('crypto');

const TEMPLATES = {
  ai_dialog: {
    key: 'ai_dialog',
    name: 'AI 对话 / 创作类',
    applies_to: 'Chatbot、AI 写作、AI 翻译、AI 笔记、编程助手',
    category: 'ai_writing',
    stages: [
      { stage: 'cold_start', format: 'ai_inline', floor_cny: 2, freq_cap: '1 次/会话', note: '用户还没进入任务，只给低打扰的信息位' },
      { stage: 'exploring', format: 'ai_followup', floor_cny: 2, freq_cap: '1 次/会话', note: '仍在探索，给可跳过的补充位' },
      { stage: 'generating', format: 'ai_hint', floor_cny: 3, freq_cap: '1 次/会话', note: '生成中只给赞助提示，不打断（打断成本 ×1.3）' },
      { stage: 'deep_work', format: 'none', floor_cny: 0, freq_cap: '—', note: '深度工作中任何形态都是打扰，不下发' },
      { stage: 'task_completed', format: 'ai_result', alt: 'ai_reward', floor_cny: 2, freq_cap: '1 次/任务', note: '任务刚完成是最自然的推荐时刻（打断成本最低档）' },
      { stage: 'frustrated', format: 'none', floor_cny: 0, freq_cap: '—', note: '负面情绪下投广告是品牌安全事件，不下发' },
    ],
    defaults: {
      attribution_event: 'task_completed',
      ux_cost_note: 'UX_cost 已按垂类放大：ai_app / utility ×1.3',
      session_cap: 1,
    },
    acceptance: '接入后 7 天内产出第一份分市场报告；默认参数下的填充率与 eCPM 不低于人工配置基线',
  },
  ai_image: {
    key: 'ai_image',
    name: 'AI 图像 / 视频生成类',
    applies_to: 'AI 绘图、AI 视频、设计工具',
    category: 'ai_image',
    stages: [
      { stage: 'cold_start', format: 'ai_inline', floor_cny: 2, freq_cap: '1 次/会话', note: '给低打扰的信息位' },
      { stage: 'generating', format: 'ai_hint', floor_cny: 3, freq_cap: '1 次/会话', note: '生成队列等待位，只给赞助提示' },
      { stage: 'task_completed', format: 'ai_result', alt: 'ai_reward', floor_cny: 2, freq_cap: '1 次/任务', note: '出图完成后推荐相关工具/素材' },
      { stage: 'deep_work', format: 'none', floor_cny: 0, freq_cap: '—', note: '不下发' },
    ],
    defaults: { attribution_event: 'first_export', session_cap: 1 },
    acceptance: '同上',
  },
  ai_education: {
    key: 'ai_education',
    name: 'AI 教育 / 学习类',
    applies_to: 'AI 答疑、语言学习、题库讲解',
    category: 'education',
    stages: [
      { stage: 'cold_start', format: 'ai_inline', floor_cny: 2, freq_cap: '1 次/会话', note: '低打扰信息位' },
      { stage: 'task_completed', format: 'ai_result', alt: 'ai_reward', floor_cny: 2, freq_cap: '1 次/答题', note: '答题/讲解完成后推荐（激励位可换课程权益）' },
      { stage: 'frustrated', format: 'none', floor_cny: 0, freq_cap: '—', note: '答错/卡顿时不下发' },
    ],
    defaults: { attribution_event: 'lesson_complete', session_cap: 1 },
    acceptance: '同上',
  },
};

function newId() {
  return 'au_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

class GrowthTemplate {
  constructor(pool) {
    this.pool = pool;
  }

  async initTables() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS growth_template_apply (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      publisher VARCHAR(128) DEFAULT '',
      template_key VARCHAR(32) DEFAULT '',
      ad_units TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_apply (publisher, template_key))`);
  }

  list() {
    return Object.values(TEMPLATES).map(t => ({
      key: t.key, name: t.name, applies_to: t.applies_to, category: t.category,
      units: t.stages.filter(s => s.format !== 'none').length,
      stages: t.stages.length, acceptance: t.acceptance,
    }));
  }

  get(key) {
    return TEMPLATES[key] || null;
  }

  // 一键应用：为每个「非 none」阶段创建广告位（幂等）
  async apply(opts) {
    const publisher = String(opts.publisher || '').trim();
    const key = String(opts.template_key || opts.template || '').trim();
    const t = TEMPLATES[key];
    if (!publisher) return { ok: false, error: 'publisher required' };
    if (!t) return { ok: false, error: 'unknown template', available: Object.keys(TEMPLATES) };

    const [exist] = await this.pool.query(
      'SELECT name, format FROM ad_units WHERE publisher = ?', [publisher]);
    const have = new Set((exist || []).map(r => String(r.name)));

    const created = [], skipped = [];
    for (const s of t.stages) {
      if (s.format === 'none') continue;
      const name = `${t.name} · ${s.stage}`;
      if (have.has(name)) { skipped.push({ stage: s.stage, format: s.format, reason: '已存在同名广告位（幂等跳过）' }); continue; }
      const id = newId();
      await this.pool.query(
        'INSERT INTO ad_units (ad_unit_id, publisher, name, format, floor_cny, status) VALUES (?,?,?,?,?,1)',
        [id, publisher, name, s.format, Number(s.floor_cny) || 0]);
      created.push({ ad_unit_id: id, stage: s.stage, format: s.format, floor_cny: Number(s.floor_cny) || 0, freq_cap: s.freq_cap, note: s.note });
    }
    await this.pool.query(
      'INSERT INTO growth_template_apply (publisher, template_key, ad_units) VALUES (?,?,?) ' +
      'ON DUPLICATE KEY UPDATE ad_units = VALUES(ad_units)',
      [publisher, key, JSON.stringify(created.map(c => c.ad_unit_id))]);

    return {
      ok: true, publisher, template: { key: t.key, name: t.name, category: t.category },
      created, skipped, defaults: t.defaults, acceptance: t.acceptance,
      message: created.length ? `已创建 ${created.length} 个广告位` : '没有新广告位需要创建（已应用过）',
    };
  }
}

module.exports = GrowthTemplate;
module.exports.TEMPLATES = TEMPLATES;
