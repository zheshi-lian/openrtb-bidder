export const dynamic = 'force-dynamic';

const ORIGIN = process.env.SITES_ORIGIN || 'http://127.0.0.1:8080';

async function getSite(slug) {
  try {
    const r = await fetch(ORIGIN + '/api/sites/list', { cache: 'no-store' });
    const j = await r.json();
    if (!(j && j.ok)) return null;
    return (j.sites || []).find((s) => s.slug === slug && s.status === 'published') || null;
  } catch (e) {
    return null;
  }
}

const TEMPLATES = {
  landing: (s) => ({
    title: s.name,
    lead: '这是由 AppLink Sites 发布的模板站（landing 模板）。内容经主站站点注册表管理，本页由 Next 15.5 子应用渲染。',
  }),
  card: (s) => ({
    title: s.name,
    lead: '卡片模板占位：下一版把站点内容字段（区块/图文）接入注册表后在此渲染。',
  }),
};

export default async function SitePage({ params }) {
  const { slug } = await params;
  const site = await getSite(slug);
  if (!site) {
    return (
      <main style={{ maxWidth: 720, margin: '0 auto', padding: '64px 20px' }}>
        <h1 style={{ fontSize: 22 }}>站点不存在或未发布</h1>
        <p style={{ color: '#8fa1c4' }}>/{slug} 不在已发布列表中。回 <a href="/" style={{ color: '#7dd3fc' }}>站点列表</a>。</p>
      </main>
    );
  }
  const t = (TEMPLATES[site.template] || TEMPLATES.landing)(site);
  return (
    <main style={{ maxWidth: 820, margin: '0 auto', padding: '56px 20px' }}>
      <div style={{ fontSize: 12, letterSpacing: '.2em', color: '#8fbcff', fontWeight: 800, marginBottom: 10 }}>APPLINK SITES · {site.template}</div>
      <h1 style={{ fontSize: 30, margin: '0 0 12px' }}>{t.title}</h1>
      <p style={{ color: '#8fa1c4', lineHeight: 2, fontSize: 15 }}>{t.lead}</p>
      <hr style={{ border: 0, borderTop: '1px solid rgba(255,255,255,.1)', margin: '28px 0' }} />
      <p style={{ color: '#5a6788', fontSize: 12.5 }}>
        由 AppLink Sites 发布 · slug /{site.slug} · 发布于 {String(site.published_at || '').slice(0, 10) || '—'}
      </p>
    </main>
  );
}
