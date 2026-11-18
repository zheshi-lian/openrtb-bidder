const tests = [
  'https://www.dellai.xyz/home.html',
  'https://www.dellai.xyz/home',
  'https://dellai.xyz/home.html',
  'https://dellai.xyz/home',
];
(async () => {
  for (const u of tests) {
    try {
      const r = await fetch(u, { redirect: 'manual', headers: { 'Cache-Control': 'no-cache' } });
      let loc = r.headers.get('location') || '';
      let canon = '';
      if (r.status === 200) {
        const b = await r.text();
        const m = b.match(/rel="canonical"[^>]*href="([^"]+)"/);
        canon = m ? m[1] : 'NONE';
      }
      console.log(u, '=>', r.status, loc || (r.status === 200 ? ('canon=' + canon) : ''));
    } catch (e) { console.log(u, 'ERR', e.message); }
  }
})();
