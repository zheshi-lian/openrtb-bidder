// OpenNext → Cloudflare 适配配置（R6）：凭据到位即可发布，主链路不受影响。
// 前置：CLOUDFLARE_API_TOKEN / wrangler login；一次性 `wrangler r2 bucket create applink-sites-assets`（如需资产桶）。
import { defineCloudflareConfig } from "@opennextjs/cloudflare";

export default defineCloudflareConfig({
  // 站点为模板化静态内容为主，无需 ISR/缓存组件；随功能演进再开启。
});
