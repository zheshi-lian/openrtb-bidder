/** @type {import('next').NextConfig} */
// Sites 子应用独立配置（R6）：不复用主站 next.config 的任何行为。
const nextConfig = {
  reactStrictMode: true,
  // 站点数据由主站 API（/api/sites/*）提供；本地开发经环境变量指向主站。
  env: {
    SITES_ORIGIN: process.env.SITES_ORIGIN || 'http://127.0.0.1:8080',
  },
};

export default nextConfig;
