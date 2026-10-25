/**
 * routes_campaign_dup.js —— 计划复制（Duplicate）
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_campaign_dup')({ app, pool, security });
 *
 * 为什么要有这个端点：
 *   "我要建多个计划"的实际动作，在 AppLovin / 汇量里是【复制一条跑通的计划再改差异】，
 *   不是从空白表单重填一遍（定向 / 出价 / 排期 / 频控 十几项，重填必错）。
 *   本平台此前只有「新建」一条路，所以每次建计划都要重填，且没有复制入口。
 *
 * 素材怎么处理（2026-10-23 起）：
 *   素材 ⇄ 计划已改为多对多（campaign_creative 关联表，见 routes_creative_lib.js），
 *   所以复制计划默认【引用原计划的同一批素材】—— 素材是可复用资产，不必复制副本。
 *   只有 body { copy_creatives: true } 时才复制素材副本（需要把副本改成不同素材的场景）。
 *   返回里同时带 creative_linked 与 creative_copies，前端如实告知发生了什么。
 *
 * POST /api/campaign/:id/duplicate  (admin / advertiser，广告主仅可复制自己的计划)
 *   body: { name?, start_paused?=1, copy_creatives?=1 }
 *   → { ok, id, name, creative_copies: n, from: srcId,
 *        note: '已复制定向/出价/排期与素材副本；默认暂停，确认无误后再启用' }
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_campaign_dup] missing ctx: app/pool/security');

  const AUTH = security.requireAuth('admin', 'advertiser');

  // 与 server.js 建计划 INSERT 同一列清单（顺序一致），保证所有列都存在
  const COLS = 'name,advertiser,budget_micros,country,app_category,creative_html,landing_url,'
    + 'target_cpm_micros,intent_tags,review_status,goal_type,target_cpa_micros,target_roas,'
    + 'daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,'
    + 'retarget_window_days,interest_target,lookalike,app_id,conversion_event,attribution_partner,'
    + 'attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,is_test,'
    + 'promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name';

  app.post('/api/campaign/:id/duplicate', AUTH, async (req, res) => {
    const srcId = Number(req.params.id) || 0;
    if (!srcId) return res.status(400).json({ error: 'campaign id 必填' });
    const b = req.body || {};
    try {
      const [[src]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [srcId]);
      if (!src) return res.status(404).json({ error: 'campaign not found' });
      if (req.account.t === 'advertiser' && src.advertiser !== req.account.s) {
        return res.status(403).json({ error: '无权复制他人计划' });
      }
      const newName = String(b.name || '').trim()
        || (String(src.name || ('计划#' + srcId)).slice(0, 110) + ' · 副本');

      // ① 复制计划本体：定向 / 出价 / 排期 / 频控 / 推广对象 全带走，只改名称与审核状态
      const isTest = Number(src.is_test) ? 1 : 0;
      const [ins] = await pool.query(
        'INSERT INTO adv_campaign (' + COLS + ') SELECT ?,advertiser,budget_micros,country,app_category,'
        + 'creative_html,landing_url,target_cpm_micros,intent_tags,?,goal_type,target_cpa_micros,target_roas,'
        + 'daily_cap_micros,geo_country,?,device_type,os,bid_floor_micros,retarget,retarget_window_days,'
        + 'interest_target,lookalike,app_id,conversion_event,attribution_partner,attribution_key,start_date,'
        + 'end_date,bid_strategy,bid_value,exclude_audience,?,promotion_type,platform,ios_app_store_id,'
        + 'ios_bundle_id,android_package_name FROM adv_campaign WHERE id=?',
        [newName, 'pending', 0, isTest, srcId]);
      const newId = Number(ins && ins.insertId) || 0;
      if (!newId) return res.status(500).json({ error: '复制失败：未生成新计划' });

      // 默认暂停：复制出来的计划不应该一建就花预算（用户还没改名称 / 预算 / 素材）
      if (b.start_paused !== false) {
        await pool.query('UPDATE adv_campaign SET status=0 WHERE id=?', [newId]).catch(() => {});
      }

      // ② 素材：多对多改造后默认【引用同一批素材】，不再复制副本 ——
      //    一支素材可被多条计划引用，这正是"素材是可复用资产"的意义。
      //    仍保留 copy_creatives=1 走副本（需要把副本改成不同素材时才用）。
      let copies = 0, linked = 0;
      const ids = new Set();
      {
        const [bound] = await pool.query('SELECT creative_id FROM campaign_creative WHERE campaign_id=?', [srcId]).catch(() => [[]]);
        (bound || []).forEach(r => ids.add(Number(r.creative_id)));
        const [legacy] = await pool.query('SELECT id FROM creatives WHERE campaign_id=?', [srcId]).catch(() => [[]]);
        (legacy || []).forEach(r => ids.add(Number(r.id)));
        if (Number(src.creative_id) > 0) ids.add(Number(src.creative_id));
      }
      if (b.copy_creatives === true) {
        for (const cid of ids) {
          try {
            const [r] = await pool.query(
              'INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,'
              + 'width,height,creative_status,file_size,vast_version,omid,duration_sec,landing_type,deep_link,'
              + 'app_id,skan_source_id) SELECT advertiser,?,format,type,?,content,media_url,landing_url,width,'
              + 'height,creative_status,file_size,vast_version,omid,duration_sec,landing_type,deep_link,app_id,'
              + 'skan_source_id FROM creatives WHERE id=?',
              [newId, (('副本·' + String(newName)).slice(0, 120)), cid]);
            if (r && r.insertId) {
              copies++;
              await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id,creative_id,advertiser) VALUES (?,?,?)',
                [newId, r.insertId, src.advertiser]).catch(() => {});
            }
          } catch (e) { /* 单支素材复制失败不阻断计划复制 */ }
        }
      } else {
        for (const cid of ids) {
          const [r] = await pool.query(
            'INSERT IGNORE INTO campaign_creative (campaign_id,creative_id,advertiser) VALUES (?,?,?)',
            [newId, cid, src.advertiser]).catch(() => [null]);
          if (r && r.affectedRows) linked++;
        }
      }
      if (copies === 0 && linked === 1) {
        const [[one]] = await pool.query('SELECT creative_id FROM campaign_creative WHERE campaign_id=? ORDER BY id DESC LIMIT 1', [newId]).catch(() => [[]]);
        if (one) await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [one.creative_id, newId]).catch(() => {});
      } else if (linked !== 1) {
        await pool.query('UPDATE adv_campaign SET creative_id=0 WHERE id=?', [newId]).catch(() => {});
      }
      await security.logAudit(req, 'campaign:duplicate', 'campaign#' + newId,
        'from=#' + srcId + ' linked=' + linked + ' copies=' + copies).catch(() => {});
      res.json({
        ok: true, id: newId, name: newName, from: srcId,
        creative_linked: linked, creative_copies: copies,
        note: (linked || copies)
          ? ('已复制定向 / 出价 / 排期，并' + (copies ? ('复制了 ' + copies + ' 支素材副本') : ('直接引用原计划的 ' + linked + ' 支素材（素材可跨计划复用）'))
             + '；新计划默认暂停，改好名称与预算后再启用。')
          : '已复制定向 / 出价 / 排期；原计划没有绑定素材，请到素材库挑选并绑定后再启用。'
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
