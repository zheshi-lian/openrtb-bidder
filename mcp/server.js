#!/usr/bin/env node
/* mcp/server.js — AppLink 广告交易所 MCP Server v0.1（2026-11-04）
 *
 * 三工具包装现有 API，任何 AI agent 通过 MCP 协议接入即可投放。
 * 「Agent 给 agent 打广告」的最小可行实现——平台不下场当买方，做所有 agent 的交易所。
 *
 * 协议：MCP over stdio（JSON-RPC 2.0）——零外部依赖，Node ≥16。
 *
 * 配置（环境变量）：
 *   APPLINK_BASE   平台地址（默认 http://127.0.0.1:8080）
 *   APPLINK_TOKEN  广告主 API token（从 /api/account/login 获取）
 *
 * 用法（Claude Desktop / 任何 MCP 客户端）：
 *   { "mcpServers": { "applink": { "command": "node", "args": ["mcp/server.js"] } } }
 */
'use strict';

const BASE = (process.env.APPLINK_BASE || 'http://127.0.0.1:8080').replace(/\/$/, '');
const TOKEN = process.env.APPLINK_TOKEN || '';

/* ── G7a 护栏（2026-11-04 用户拍板）：零门槛 + 单 agent 日预算帽 + 仅 AI 原生位 ──
 * 开户门槛裁决=零门槛（任意广告主 token 即接），风险由预算帽+billing_chain 计费闭环兜底；
 * 两个护栏都有 env 旋钮，放量时改环境变量即可，无需改代码。 */
const AGENT_DAILY_CAP = Number(process.env.APPLINK_AGENT_DAILY_CAP) || 50;           // 单 agent 日预算上限（元/天）
const AI_FORMATS = ['ai_task', 'ai_result'];
const ALLOWED_FORMATS = (process.env.APPLINK_ALLOWED_FORMATS || AI_FORMATS.join(','))
  .split(',').map(s => s.trim()).filter(Boolean);                                     // 可投形态白名单
function guardFormats(raw) {
  const req = String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  const allowed = (req.length ? req : ALLOWED_FORMATS).filter(f => ALLOWED_FORMATS.includes(f));
  if (!allowed.length) {
    throw new Error('MCP 投放仅限 AI 原生位（' + ALLOWED_FORMATS.join('/') + '）——经典形态请走人工投放台面（APPLINK_ALLOWED_FORMATS 可调白名单）');
  }
  return allowed.join(',');
}

/* ── HTTP helper ── */
function api(method, path, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + path);
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (TOKEN) opts.headers['Authorization'] = 'Bearer ' + TOKEN;
    const req = (u.protocol === 'https:' ? require('https') : require('http')).request(u, opts, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(buf) }); }
        catch (e) { resolve({ status: res.statusCode, data: { raw: buf.slice(0, 500) } }); }
      });
    });
    req.on('error', (e) => reject(e));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/* ── 三工具：包装现有 API 面 ── */
const TOOLS = {
  /* ① 查库存：placement 目录 + 行业 eCPM 基准分位（公开端点） */
  search_inventory: {
    description: '查询 AppLink 平台的广告库存：可用形态（19 种，含 AI 原生 ai_task/ai_result）、各形态行业 eCPM 基准分位（近 90 天真实竞胜 P50/P75）、当前可投计划数。投放前先查，选形态和出价。',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', description: '广告形态筛选，如 ai_task / ai_result / rewarded / native。不传则返回全部。', enum: ['ai_task', 'ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward', 'rewarded', 'native', 'banner', 'mrec', 'interstitial', 'splash', 'app_open', 'playable', 'interactive', 'view', 'icon', 'push', 'float'] },
      },
    },
    async handler(args) {
      const formats = args.format ? [args.format] : ['ai_task', 'ai_result', 'rewarded', 'native', 'banner', 'interstitial', 'splash', 'app_open', 'playable'];
      const results = [];
      for (const fmt of formats) {
        const r = await api('GET', '/api/public/ecpm-benchmark?format=' + fmt);
        if (r.data && r.data.ok && !r.data.thin) {
          results.push({
            format: fmt,
            p50_cpm_cny: r.data.p50,
            p75_cpm_cny: r.data.p75,
            sample_n: r.data.n,
            window_days: r.data.window_days,
            unit: r.data.unit || 'CPM 元/千次',
          });
        }
      }
      const camp = await api('GET', '/api/public/case-study');
      const active = (camp.data && camp.data.overview) || {};
      return {
        inventory: results,
        platform: {
          active_campaigns: active.campaigns_running || '—',
          publishers: active.publishers || '—',
          formats_used: active.formats_used || '—',
          note: '以上为行业基准分位。实际结算=清盘价 min(出价, 次高价+¥0.01)，自营做市期即出价成交。',
        },
        next_step: '选好形态后调 create_campaign 工具开投。建议首投出价=P50，日预算 ¥10-50 试水。',
      };
    },
  },

  /* ② 建计划：带预算自动投放（花真钱；护栏=日预算帽 ¥50/天 + 仅 AI 原生位） */
  create_campaign: {
    description: '在 AppLink 平台创建广告计划并立即投放。需要先设置 APPLINK_TOKEN 环境变量（广告主 token，注册零门槛）。护栏：单 agent 日预算上限 ¥' + AGENT_DAILY_CAP + '/天（超出拒收，APPLINK_AGENT_DAILY_CAP 可调）；投放形态仅限 AI 原生位（' + ALLOWED_FORMATS.join('/') + '）。创建后自动进入竞价，任务奖励问答按 S2S 完成计费。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '计划名称（如「我的产品推广」）' },
        target_cpm_cny: { type: 'number', description: '目标 CPM（元/千次曝光）。建议从行业 P50 起步（search_inventory 可查）。' },
        daily_cap_cny: { type: 'number', description: '日预算上限（元），MCP 层强制 ≤' + AGENT_DAILY_CAP + '。建议 ¥10-50 试水。' },
        landing_url: { type: 'string', description: '落地页 URL（用户点击广告后跳转的页面，需 https）' },
        ad_formats: { type: 'string', description: '广告形态，逗号分隔，仅限 AI 原生位：' + ALLOWED_FORMATS.join('/') + '。', default: ALLOWED_FORMATS.join(',') },
        app_category: { type: 'string', description: '品类（astrology/tools/game/education…）。不填=all 全品类。' },
        intent_tags: { type: 'string', description: '意图标签，逗号分隔（love/career/wealth/study/health/decision/all）。用户提问分类后按此匹配。', default: 'all' },
        creative_html: { type: 'string', description: '广告创意 HTML（可选，不传则用平台示例素材）' },
      },
      required: ['name', 'target_cpm_cny', 'daily_cap_cny', 'landing_url'],
    },
    async handler(args) {
      // 护栏校验前置（参数问题先于凭据问题暴露，agent 可立即自纠）
      const cap = Number(args.daily_cap_cny);
      if (!Number.isFinite(cap) || cap <= 0) throw new Error('daily_cap_cny 必须为正数（当前: ' + args.daily_cap_cny + '）');
      if (cap > AGENT_DAILY_CAP) throw new Error('daily_cap_cny=' + cap + ' 超出单 agent 日预算上限 ' + AGENT_DAILY_CAP + ' 元/天（MCP 层强制；放量请调 APPLINK_AGENT_DAILY_CAP）');
      const formats = guardFormats(args.ad_formats);
      if (!TOKEN) throw new Error('APPLINK_TOKEN 环境变量未设置——请先在 AppLink 注册广告主（零门槛）、获取 API token');
      const body = {
        name: args.name || ('Agent 计划 ' + Date.now()),
        target_cpm_cny: args.target_cpm_cny,
        daily_cap_cny: cap,
        budget_cny: cap * 3,
        landing_url: args.landing_url,
        ad_formats: formats,
        app_category: args.app_category || 'all',
        intent_tags: args.intent_tags || 'all',
        creative_html: args.creative_html || '',
      };
      const r = await api('POST', '/api/campaign', body);
      if (r.status >= 400) throw new Error('创建失败: ' + JSON.stringify(r.data).slice(0, 200));
      return {
        ok: true,
        campaign_id: r.data.id,
        review_status: r.data.review_status,
        compliance: r.data.compliance,
        note: '计划已创建并自动进入竞价（start_date 默认=立即，探索保底 7 天生效；护栏：日预算 ≤' + AGENT_DAILY_CAP + ' 元，形态=' + formats + '）。查看效果调 get_report 工具。',
      };
    },
  },

  /* ③ 看报表：逐笔对账 + 分形态效果（透明即卖点） */
  get_report: {
    description: '查询广告投放效果：分形态成交/花费/CTR/CVR/eCPM/真人占比 + 内网/验证流量消耗（透明拆出）。逐笔可对账，不黑盒。',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: '回看天数（默认 7）', default: 7 },
        dims: { type: 'string', description: '维度：format/campaign/geo/creative…（默认 format）', default: 'format' },
      },
    },
    async handler(args) {
      if (!TOKEN) throw new Error('APPLINK_TOKEN 环境变量未设置');
      const days = args.days || 7;
      const dims = args.dims || 'format';
      const r = await api('GET', '/api/advertiser/performance?dims=' + dims + '&days=' + days);
      if (r.status >= 400) throw new Error('查询失败: ' + JSON.stringify(r.data).slice(0, 200));
      const d = r.data;
      return {
        summary: {
          impressions: (d.total || {}).impressions || 0,
          clicks: (d.total || {}).clicks || 0,
          conversions: (d.total || {}).conversions || 0,
          spend_cny: (d.total || {}).spend_cny || 0,
          ctr: (d.total || {}).ctr || 0,
          roas: (d.total || {}).roas || 0,
        },
        items: (d.items || []).slice(0, 20),
        internal_spend: d.internal_spend || {},
        note: '花多少、买了什么、效果怎样——逐笔可对账。internal 消耗已透明拆出，不混入主口径。',
      };
    },
  },
};

/* ── MCP over stdio（JSON-RPC 2.0）── */
const JSONRPC_VERSION = '2.0';

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function handleRequest(msg) {
  const { id, method, params } = msg;
  const reply = (result, error) => {
    send({ jsonrpc: JSONRPC_VERSION, id, result: error ? undefined : result, error });
  };
  switch (method) {
    case 'initialize':
      reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'applink-ad-exchange', version: '0.1.0', docs: BASE + '/openapi.yaml' },
      });
      break;
    case 'tools/list':
      reply({
        tools: Object.entries(TOOLS).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: t.inputSchema,
          // 单一事实源（REQ-G5）：工具描述的口径以平台机器契约为准
          spec: BASE + '/openapi.yaml',
        })),
      });
      break;
    case 'tools/call': {
      const tool = TOOLS[params && params.name];
      if (!tool) { reply(undefined, { code: -32602, message: 'Unknown tool: ' + (params && params.name) }); return; }
      _pending++;
      tool.handler(params && params.arguments)
        .then((result) => { reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }); _pending--; })
        .catch((e) => { reply({ content: [{ type: 'text', text: '错误: ' + e.message }], isError: true }); _pending--; });
      break;
    }
    default:
      if (id !== undefined) reply(undefined, { code: -32601, message: 'Method not found: ' + method });
  }
}

/* ── stdio 循环 ── */
let buffer = '';
let _pending = 0;
process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method) handleRequest(msg);
    } catch (e) { /* 非 JSON 行跳过 */ }
  }
});
process.stdin.on('end', () => {
  // 等 pending 异步操作完成再退出（tools/call 可能需要数秒）
  const check = () => { if (_pending <= 0) process.exit(0); else setTimeout(check, 500); };
  check();
});
process.stderr.write('[applink-mcp] 广告交易所 MCP Server 已启动（' + BASE + '）\n');
