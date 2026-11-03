export const dynamic = 'force-dynamic';

const ORIGIN = process.env.SITES_ORIGIN || 'http://127.0.0.1:8080';

async function getSites() {
  try {
    const r = await fetch(ORIGIN + '/api/sites/list', { cache: 'no-store' });
    const j = await r.json();
    return j && j.ok ? j.sites : [];
  } catch (e) {
    return [];
  }
}

export default async function Home() {
  const sites = await getSites();
  return (
    <main style={{ maxWidth: 960, margin: '0 auto', padding: '48px 20px' }}>
      <div style={{ fontSize: 12, letterSpacing: '.2em', color: '#8fbcff', fontWeight: 800, marginBottom: 10 }}>APPLINK SITES · 子应用 v0.1</div>
      <h1 style={{ fontSize: 28, margin: '0 0 8px' }}>免费建站，<b style={{ color: '#7dd3fc' }}>独立发布</b>。</h1>
      <p style={{ color: '#8fa1c4', lineHeight: 1.8, marginTop: 0 }}>
        本子应用运行在 Next 15.5 + React 19 上，与主站（Express）零共享依赖——主站只经 API 消费站点注册表，经 /sites/* 分流入口对外。
      </p>
      <h2 style={{ fontSize: 16, marginTop: 32, color: '#cbe6ff' }}>已发布站点（{sites.length}）</h2>
      {sites.length === 0 ? (
        <p style={{ color: '#8fa1c4' }}>还没有站点：POST /api/sites 创建后 publish，这里即刻可见。</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 10 }}>
          {sites.map((s) => (
            <li key={s.id} style={{ border: '1px solid rgba(255,255,255,.1)', borderRadius: 12, padding: '14px 18px', background: 'rgba(13,20,38,.6)' }}>
              <a href={'/s/' + s.slug} style={{ color: '#7dd3fc', fontWeight: 700, fontSize: 15, textDecoration: 'none' }}>
                {s.name}
              </a>
              <span style={{ marginLeft: 10, fontSize: 12, color: '#8fa1c4' }}>/{s.slug} · {s.status} · {s.template}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
