export const metadata = {
  title: 'AppLink Sites · 免费建站',
  description: 'AppLink Sites 子应用：模板建站与发布（独立于主站演进）',
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, background: '#0a0e1a', color: '#e8eefc', fontFamily: 'system-ui, "Microsoft YaHei", sans-serif' }}>
        {children}
      </body>
    </html>
  );
}
