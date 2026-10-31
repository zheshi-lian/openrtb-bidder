// backend/routes/admin-review.js
// P0 审核 API · 让 campaign 从 pending 进入竞价池
// 依赖：Express, pg (PostgreSQL), 项目已有的 adminGuard 中间件
// 作者：AppLink 修复工单，基于 2026-10-05 实测数据

const express = require('express');
const router = express.Router();
const { Pool } = require('pg');

// 复用项目已有的 DB 池
// 如果项目把 pool 挂在 app.locals 上，就改成：
//   const db = app.locals.db;
// 或者从共享 module 引入：
//   const { db } = require('../db');
// 下面用独立 Pool 作为示例，开发者按自己项目改造
const db = new Pool({ connectionString: process.env.DATABASE_URL });

// adminGuard 中间件：从项目里复用
// 路径按项目实际情况调整，常见位置：
//   require('../middleware/adminGuard')
//   require('../middleware/auth').adminGuard
//   require('../middleware/permission').adminOnly
const adminGuard = require('../middleware/adminGuard');

// ─────────────────────────────────────────────
// GET /api/admin/review/pending
// 列出所有待审 campaigns（admin 视角）
// 返回：{ campaigns: [...], summary: { pending, approved, rejected, approved_today } }
// ─────────────────────────────────────────────
router.get('/pending', adminGuard, async (req, res) => {
  try {
    // 1. 拉 pending campaigns
    const campaigns = await db.query(`
      SELECT c.id, c.name, c.advertiser, c.budget_cny, c.app_category,
             c.goal_type, c.target_cpm_cny, c.intent_tags, c.has_creative,
             c.created_at, c.review_note, c.status
      FROM campaigns c
      WHERE c.review_status = 'pending'
      ORDER BY c.created_at DESC
    `);

    // 2. 汇总统计
    const summary = await db.query(`
      SELECT
        COUNT(*) FILTER (WHERE review_status='pending')  AS pending,
        COUNT(*) FILTER (WHERE review_status='approved') AS approved,
        COUNT(*) FILTER (WHERE review_status='rejected') AS rejected,
        COUNT(*) FILTER (WHERE review_status='approved' AND reviewed_at::date = CURRENT_DATE) AS approved_today
      FROM campaigns
    `);

    // 3. 拉 pending campaigns 对应的素材（用于审核时预览）
    const pendingIds = campaigns.rows.map(r => r.id);
    let creativesByCampaign = {};
    if (pendingIds.length > 0) {
      const cQuery = await db.query(`
        SELECT id, campaign_id, advertiser, format, type, title,
               SUBSTRING(content FROM 1 FOR 500) AS preview,
               landing_url, creative_status
        FROM creatives
        WHERE campaign_id = ANY($1)
        ORDER BY campaign_id, id
      `, [pendingIds]);

      for (const c of cQuery.rows) {
        if (!creativesByCampaign[c.campaign_id]) {
          creativesByCampaign[c.campaign_id] = [];
        }
        creativesByCampaign[c.campaign_id].push(c);
      }
    }

    res.json({
      campaigns: campaigns.rows.map(c => ({
        ...c,
        creatives: creativesByCampaign[c.id] || []
      })),
      summary: summary.rows[0]
    });
  } catch (err) {
    console.error('[admin-review] GET /pending failed:', err);
    res.status(500).json({ error: 'internal error', detail: err.message });
  }
});

// ─────────────────────────────────────────────
// POST /api/admin/review
// 审核单个 campaign
// 请求体：{ kind:'campaign', id:123, action:'approve'|'reject', note:'...' }
// 返回：{ ok:true, id, action, review_status, before, after, creative_updates }
// ─────────────────────────────────────────────
router.post('/', adminGuard, async (req, res) => {
  const { kind, id, action, note } = req.body || {};

  // 参数校验
  if (!['campaign'].includes(kind)) {
    return res.status(400).json({
      error: 'kind must be "campaign"',
      hint: 'creatives 默认自动 approved，不需要审核'
    });
  }
  if (!id || !Number.isInteger(id)) {
    return res.status(400).json({ error: 'id required (integer)' });
  }
  if (!['approve', 'reject'].includes(action)) {
    return res.status(400).json({ error: 'action must be "approve" or "reject"' });
  }

  try {
    // 1. 读当前状态
    const beforeQ = await db.query(
      'SELECT id, review_status, status, review_note FROM campaigns WHERE id = $1',
      [id]
    );
    if (beforeQ.rows.length === 0) {
      return res.status(404).json({ error: 'campaign not found', id });
    }
    const before = beforeQ.rows[0];

    // 2. 幂等：已 approved 再 approve → 直接返回 ok（不重复改）
    const newStatus = action === 'approve' ? 'approved' : 'rejected';
    const newStatusInt = action === 'approve' ? 1 : 0;

    if (before.review_status === newStatus) {
      return res.json({
        ok: true,
        id,
        action,
        review_status: newStatus,
        already: true,
        note: 'already in target state'
      });
    }

    // 3. 执行更新
    const updateQ = await db.query(`
      UPDATE campaigns
      SET review_status = $1,
          status = $2,
          review_note = COALESCE(NULLIF($3, ''), review_note),
          reviewed_by = $4,
          reviewed_at = NOW()
      WHERE id = $5
    `, [newStatus, newStatusInt, note || null, req.user.username, id]);

    if (updateQ.rowCount === 0) {
      return res.status(409).json({ error: 'update failed (concurrent)', id });
    }

    // 4. 审核通过时，同步把该 campaign 下所有素材标记为 approved
    //    （因为创意的 creative_status 是控制素材是否展示的开关）
    let creativeUpdates = 0;
    if (action === 'approve') {
      const cUpd = await db.query(`
        UPDATE creatives
        SET creative_status = 'approved'
        WHERE campaign_id = $1
          AND creative_status != 'approved'
      `, [id]);
      creativeUpdates = cUpd.rowCount || 0;
    }

    // 5. 审计日志（合规必备）
    await db.query(`
      INSERT INTO review_audit (campaign_id, action, actor, note, ip, created_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
    `, [id, action, req.user.username, note || '', req.ip || 'unknown']);

    res.json({
      ok: true,
      id,
      kind,
      action,
      review_status: newStatus,
      before,
      after: { review_status: newStatus, status: newStatusInt },
      creative_updates: creativeUpdates
    });
  } catch (err) {
    console.error('[admin-review] POST / failed:', err);
    res.status(500).json({ error: 'internal error', detail: err.message });
  }
});

// ─────────────────────────────────────────────
// POST /api/admin/review/batch
// 批量审核（处理历史积压）
// 请求体：{ ids:[1,2,3], action:'approve' }
// 返回：{ ok:true, action, requested, updated, skipped }
// ─────────────────────────────────────────────
router.post('/batch', adminGuard, async (req, res) => {
  const { ids, action } = req.body || {};

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }
  if (ids.length > 100) {
    return res.status(400).json({ error: 'max 100 per batch' });
  }
  if (!['approve', 'reject'].includes(action)) {
    return res.status(400).json({ error: 'action must be "approve" or "reject"' });
  }

  try {
    const newStatus = action === 'approve' ? 'approved' : 'rejected';
    const newStatusInt = action === 'approve' ? 1 : 0;

    // 1. 批量更新 campaigns（只更新 pending 状态的）
    const updateQ = await db.query(`
      UPDATE campaigns
      SET review_status = $1,
          status = $2,
          reviewed_by = $3,
          reviewed_at = NOW()
      WHERE id = ANY($4)
        AND review_status = 'pending'
    `, [newStatus, newStatusInt, req.user.username, ids]);

    const updated = updateQ.rowCount || 0;

    // 2. 批量同步 creatives（只在 approve 时）
    let creativeUpdates = 0;
    if (action === 'approve' && updated > 0) {
      const cUpd = await db.query(`
        UPDATE creatives
        SET creative_status = 'approved'
        WHERE campaign_id = ANY($1)
          AND creative_status != 'approved'
      `, [ids]);
      creativeUpdates = cUpd.rowCount || 0;
    }

    // 3. 批量写审计日志
    for (const id of ids) {
      await db.query(`
        INSERT INTO review_audit (campaign_id, action, actor, note, ip, created_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
      `, [id, action, req.user.username, 'batch', req.ip || 'unknown']);
    }

    res.json({
      ok: true,
      action,
      requested: ids.length,
      updated,
      skipped: ids.length - updated,
      creative_updates: creativeUpdates
    });
  } catch (err) {
    console.error('[admin-review] POST /batch failed:', err);
    res.status(500).json({ error: 'internal error', detail: err.message });
  }
});

module.exports = router;