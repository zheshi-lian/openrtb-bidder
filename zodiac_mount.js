// 星座 App 反向代理挂载模块
// 用途：把 dellai.xyz 上的 /tool/astrology、/_next、/api/fortune 转发到 Vercel 的星座 App
// 上游可用环境变量 ZODIAC_UPSTREAM 覆盖（默认 https://ai-zodiac-app.vercel.app）
const https = require('https');
const { URL } = require('url');

module.exports = function mountZodiac(app) {
  const upstream = (process.env.ZODIAC_UPSTREAM || 'https://ai-zodiac-app.vercel.app').replace(/\/+$/, '');
  const base = new URL(upstream);

  function proxy(upstreamPath) {
    return function (req, res) {
      let suffix = req.url || '';
      if (suffix === '/') suffix = '';
      let target;
      try {
        target = new URL(base.origin + upstreamPath + suffix);
      } catch (e) {
        res.status(502).json({ ok: false, error: 'zodiac_bad_upstream' });
        return;
      }

      const hasBody = ['POST', 'PUT', 'PATCH'].indexOf(req.method) !== -1;
      const body = hasBody ? Buffer.from(JSON.stringify(req.body || {})) : null;

      const headers = Object.assign({}, req.headers);
      delete headers['content-length'];
      headers.host = target.host;
      if (body) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = body.length;
      }

      const fr = https.request({
        protocol: 'https:',
        hostname: target.hostname,
        port: 443,
        path: target.pathname + target.search,
        method: req.method,
        headers: headers,
      }, function (up) {
        res.status(up.statusCode || 502);
        Object.keys(up.headers).forEach(function (h) {
          if (h.toLowerCase() === 'transfer-encoding') return;
          res.setHeader(h, up.headers[h]);
        });
        up.pipe(res);
      });

      fr.on('error', function () {
        try { res.status(502).json({ ok: false, error: 'zodiac_upstream_unreachable' }); } catch (e) {}
      });

      if (body) fr.write(body);
      fr.end();
    };
  }

  // 星座 App 的根路由是 "/"，所以 /tool/astrology 映射到上游 "/"
  app.use('/tool/astrology', proxy('/'));
  app.use('/_next', proxy('/_next'));
  app.use('/api/fortune', proxy('/api/fortune'));
};
