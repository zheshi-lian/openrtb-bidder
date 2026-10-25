/**
 * 大模型设置（管理后台「AI 模型」）
 * ---------------------------------------------------------------
 * 为什么要有这一页：此前 LLM 只认服务器 .env 的环境变量，运营看不见供应商/模型/是否熔断、
 * 也看不到用量与成本，换模型必须重启进程。这里把配置收敛到 system_config 并热生效。
 *
 * 安全边界（不留"看起来能配其实没生效"的假开关）：
 *   · 密钥 AES-256-GCM 加密落库，接口只回显后 4 位；保存时留空 = 保留原值
 *   · 测试连通是真的发一次 chat 请求，返回真实延迟与结果，不写死"连接成功"
 *   · 用量统计来自接口返回的 usage 字段，成本按内置单价估算并在 UI 标注"估算"
 */
const KEYS = {
  provider: 'llm.provider', model: 'llm.model', base_url: 'llm.base_url',
  api_key: 'llm.api_key', hot_path: 'llm.hot_path',
};

module.exports = function register(ctx) {
  const { app, pool, security, llm } = ctx || {};
  if (!app || !pool || !security || !llm) throw new Error('[routes_llm_admin] missing ctx');

  function mask(k) { k = String(k || ''); return k.length <= 4 ? (k ? '****' : '') : '****' + k.slice(-4); }

  app.get('/api/admin/llm/config', security.requireAuth('admin'), async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT k,v FROM system_config WHERE k LIKE ?', ['llm.%']).catch(() => [[]]);
      const m = {}; (rows || []).forEach(r => { m[r.k] = r.v; });
      const st = llm.status() || {};
      // 有效值 = 数据库覆盖优先，其次环境变量（真实生效值，不是界面上的摆设）
      const provider = m['llm.provider'] || process.env.LLM_PROVIDER || 'dashscope';
      const model = m['llm.model'] || process.env.LLM_MODEL || (llm.PROVIDERS[provider] || {}).model || '';
      let keyPlain = '';
      if (m['llm.api_key']) keyPlain = llm.decryptStr(m['llm.api_key']);
      const keyEnv = (llm.PROVIDERS[provider] || {}).keyEnv;
      const envKey = process.env[keyEnv] || '';
      res.json({
        ok: true, provider, model, base_url: m['llm.base_url'] || '',
        hot_path: (m['llm.hot_path'] != null ? m['llm.hot_path'] : (process.env.LLM_HOT_PATH || '0')) === '1',
        api_key_masked: mask(keyPlain || envKey),
        api_key_source: keyPlain ? 'db' : (envKey ? 'env' : 'none'),
        providers: Object.keys(llm.PROVIDERS).map(k => ({ key: k, name: k, model: llm.PROVIDERS[k].model, key_env: llm.PROVIDERS[k].keyEnv })),
        status: { enabled: st.enabled, healthy: st.healthy, broken: st.broken, liveMatch: !!st.liveMatch,
          provider: st.provider, model: st.model, egressIp: st.egressIp, lastProbe: st.lastProbe },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.put('/api/admin/llm/config', security.requireAuth('admin'), async (req, res) => {
    const b = req.body || {};
    try {
      const provider = String(b.provider || '');
      if (provider && !llm.PROVIDERS[provider]) return res.status(400).json({ error: '未知供应商：' + provider });
      const writes = [];
      if (provider) writes.push([KEYS.provider, provider]);
      if (b.model != null) writes.push([KEYS.model, String(b.model).trim()]);
      if (b.base_url != null) writes.push([KEYS.base_url, String(b.base_url).trim()]);
      if (b.hot_path != null) writes.push([KEYS.hot_path, b.hot_path ? '1' : '0']);
      if (b.api_key) writes.push([KEYS.api_key, llm.encryptStr(String(b.api_key).trim())]);
      if (!writes.length) return res.status(400).json({ error: '没有需要保存的字段' });
      for (const [k, v] of writes) {
        await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [k, v]);
      }
      // 热生效：新配置立即用于后续 LLM 调用，不重启进程
      let apiKeyPlain = null;
      if (b.api_key) apiKeyPlain = String(b.api_key).trim();
      else if (writes.some(w => w[0] === KEYS.api_key)) apiKeyPlain = llm.decryptStr(writes.find(w => w[0] === KEYS.api_key)[1]);
      else {
        const [[cur]] = await pool.query('SELECT v FROM system_config WHERE k=?', [KEYS.api_key]).catch(() => [[]]);
        apiKeyPlain = cur ? llm.decryptStr(cur.v) : null;
      }
      const applied = llm.applyRuntimeConfig({
        provider: provider || undefined, model: b.model != null ? String(b.model).trim() : undefined,
        base_url: b.base_url != null ? String(b.base_url).trim() : undefined,
        api_key: apiKeyPlain || undefined,
        hot_path: b.hot_path != null ? !!b.hot_path : undefined,
      });
      await security.logAudit(req, 'admin:llm_config', '*', 'provider=' + (provider || '-') + ' model=' + (b.model || '-') + ' hot_path=' + (b.hot_path ? 1 : 0) + (b.api_key ? ' key=updated' : ''));
      res.json({ ok: true, applied, saved: writes.map(w => w[0]) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/admin/llm/usage', security.requireAuth('admin'), async (req, res) => {
    try { res.json({ ok: true, summary: await llm.usageSummary(Math.min(90, Number(req.query.days) || 30)) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 真实连通性测试：发一次最小请求，把延迟、是否 JSON、返回摘要原样带回来
  app.post('/api/admin/llm/test', security.requireAuth('admin'), async (req, res) => {
    const t0 = Date.now();
    try {
      const out = await llm.chat('你是连通性测试。', '请只返回 JSON：{"ok":true}', true);
      const ms = Date.now() - t0;
      await security.logAudit(req, 'admin:llm_test', '*', 'ms=' + ms + ' ok=' + (out ? 1 : 0));
      res.json({ ok: !!out, ms, reply: out ? JSON.stringify(out).slice(0, 200) : null,
        note: out ? '已真实调用供应商并收到响应' : '调用失败（可能未配置 Key / 供应商熔断中 / 出网被拦截），调用会回落启发式' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message, ms: Date.now() - t0 }); }
  });
};
