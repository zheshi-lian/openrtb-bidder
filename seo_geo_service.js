// seo_geo_service.js —— 平台化 SEO/GEO 监测服务（可交付给广告主/开发者）
// 链路位置：广告主创建 Campaign -> [落地页体检] -> 返回评分与建议
// 对标竞品：超越 AppLovin/Pangle 的常规 CTR 预估，提供 AI 引擎（GEO）兼容性评估

const https = require('https');
# seo_geo_service.js —— 平台化 SEO/GEO 监测服务（可交付给广告主/开发者）
// 链路位置：增长看板 -> SEO/GEO 分析引擎 -> 输入 URL -> 返回评分与建议
// 对标竞品：超越 AppLovin/Pangle 的常规 CTR 预估，提供 AI 引擎（GEO）兼容性评估

const https = require('https');
const http = require('http');

function fetchHtml(url) {
    return new Promise((resolve, reject) => {
        const lib = url.startsWith('https') ? https : http;
        const req = lib.get(url, { timeout: 5000, headers: { 'User-Agent': 'AppLink-Growth-Service/1.0' } }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve({ status: res.statusCode, body: data }));
        });
        req.on('error', reject);
        req.end();
    });
}

function analyzeSeoGeo(html, url) {
    const result = { score: 0, seo: {}, geo: {}, suggestions: [] };
    if (!html) return result;

    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    const descMatch = html.match(/<meta name="description" content="(.*?)"\s*\/?>/i);
    const canonicalMatch = html.match(/<link rel="canonical" href="(.*?)"\s*\/?>/i);
    result.seo.title = titleMatch ? titleMatch[1].slice(0, 60) : '缺失';
    result.seo.description = descMatch ? descMatch[1].slice(0, 100) : '缺失';
    result.seo.canonical = canonicalMatch ? true : false;

    if (titleMatch) result.score += 20;
    if (descMatch) result.score += 20;
    if (canonicalMatch) result.score += 10;

    const hasJsonLd = html.includes('application/ld+json');
    const hasSchema = html.includes('schema.org') || html.includes('"@type"');
    result.geo.hasJsonLd = hasJsonLd;
    result.geo.hasSchema = hasSchema;
    result.geo.llmsFriendly = html.includes('<h1>') || html.includes('<article');

    if (hasJsonLd) result.score += 20;
    if (hasSchema) result.score += 10;
    if (result.geo.llmsFriendly) result.score += 10;

    if (!titleMatch) result.suggestions.push('SEO: 请为页面添加 <title> 标签，字数 15-30 字为佳');
    if (!descMatch) result.suggestions.push('SEO: 请添加 Meta Description，增强搜索结果吸引力');
    if (!hasJsonLd) result.suggestions.push('GEO: 建议添加 FAQ 或 Product 的 JSON-LD 标记，提升在 AI 概览中被引用的概率');
    if (!hasSchema) result.suggestions.push('GEO: 检查是否使用了 Schema.org 标准词汇，帮助 LLM 理解业务实体');

    return result;
}

module.exports = {
    checkUrl: async (url) => {
        try {
            const { status, body } = await fetchHtml(url);
            if (status !== 200) return { score: 0, error: `HTTP ${status}`, suggestions: ['落地页无法访问，请检查 URL 有效性'] };
            const analysis = analyzeSeoGeo(body, url);
            return {
                url,
                status,
                ...analysis,
                finalScore: analysis.score + (analysis.geo.hasJsonLd ? 5 : 0)
            };
        } catch (e) {
            return { score: 0, error: e.message, suggestions: ['体检服务繁忙，请稍后重试'] };
        }
    }
};
const http = require('http');

function fetchHtml(url) {
    return new Promise((resolve, reject) => {
        const lib = url.startsWith('https') ? https : http;
        const req = lib.get(url, { timeout: 5000, headers: { 'User-Agent': 'AppLink-Growth-Service/1.0' } }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve({ status: res.statusCode, body: data }));
        });
        req.on('error', reject);
        req.end();
    });
}

// 简单的评分逻辑
function analyzeSeoGeo(html, url) {
    const result = { score: 0, seo: {}, geo: {}, suggestions: [] };
    if (!html) return result;

    // SEO 检查
    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    const descMatch = html.match(/<meta name="description" content="(.*?)"\s*\/?>/i);
    const canonicalMatch = html.match(/<link rel="canonical" href="(.*?)"\s*\/?>/i);
    result.seo.title = titleMatch ? titleMatch[1].slice(0, 60) : '缺失';
    result.seo.description = descMatch ? descMatch[1].slice(0, 100) : '缺失';
    result.seo.canonical = canonicalMatch ? true : false;

    if (titleMatch) result.score += 20;
    if (descMatch) result.score += 20;
    if (canonicalMatch) result.score += 10;

    // GEO (生成式引擎优化) 检查
    const hasJsonLd = html.includes('application/ld+json');
    const hasSchema = html.includes('schema.org') || html.includes('"@type"');
    result.geo.hasJsonLd = hasJsonLd;
    result.geo.hasSchema = hasSchema;
    result.geo.llmsFriendly = html.includes('<h1>') || html.includes('<article'); // 粗略判断

    if (hasJsonLd) result.score += 20; // GEO 核心价值：结构化数据
    if (hasSchema) result.score += 10;
    if (result.geo.llmsFriendly) result.score += 10;

    // 建议生成
    if (!titleMatch) result.suggestions.push('SEO: 请为页面添加 <title> 标签，字数 15-30 字为佳');
    if (!descMatch) result.suggestions.push('SEO: 请添加 Meta Description，增强搜索结果吸引力');
    if (!hasJsonLd) result.suggestions.push('GEO: 建议添加 FAQ 或 Product 的 JSON-LD 标记，提升在 AI 概览中被引用的概率');
    if (!hasSchema) result.suggestions.push('GEO: 检查是否使用了 Schema.org 标准词汇，帮助 LLM 理解业务实体');

    return result;
}

module.exports = {
    checkUrl: async (url) => {
        try {
            const { status, body } = await fetchHtml(url);
            if (status !== 200) return { score: 0, error: `HTTP ${status}`, suggestions: ['落地页无法访问，请检查 URL 有效性'] };
            const analysis = analyzeSeoGeo(body, url);
            return {
                url,
                status,
                ...analysis,
                // 对标 AppLovin：结合预估 CTR 权重
                finalScore: analysis.score + (analysis.geo.hasJsonLd ? 5 : 0)
            };
        } catch (e) {
            return { score: 0, error: e.message, suggestions: ['体检服务繁忙，请稍后重试'] };
        }
    }
};