# -*- coding: utf-8 -*-
"""生成站点基础资源：favicon（ICO + SVG）、robots.txt、sitemap.xml

为什么需要：
  - /favicon.ico：浏览器默认会请求，缺失时控制台 404 且书签/标签页无图标
  - /robots.txt：声明抓取规则与 sitemap 位置
  - /sitemap.xml：让搜索引擎能发现公开页面（控制台页面需登录，不列入）

favicon 沿用 home.html 里内联 SVG 的设计（蓝底圆角 + 白色 Z），保证视觉一致。
"""
import os
import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')

# ── 1. favicon ────────────────────────────────────────────────
try:
    from PIL import Image, ImageDraw, ImageFont
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False

BRAND_BLUE = (37, 99, 235, 255)   # #2563eb，与 home.html 内联 favicon 一致


def make_icon(size):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=BRAND_BLUE)
    fs = int(size * 0.64)
    font = None
    for name in ('arialbd.ttf', 'Arial Bold.ttf', 'DejaVuSans-Bold.ttf'):
        try:
            font = ImageFont.truetype(name, fs)
            break
        except Exception:
            continue
    if font is None:
        font = ImageFont.load_default()
    d.text((size / 2, size * 0.53), 'Z', font=font, fill=(255, 255, 255, 255), anchor='mm')
    return img


if HAVE_PIL:
    sizes = [16, 32, 48, 64]
    icons = [make_icon(s) for s in sizes]
    ico = os.path.join(PUB, 'favicon.ico')
    icons[0].save(ico, format='ICO', sizes=[(s, s) for s in sizes], append_images=icons[1:])
    print('OK  favicon.ico (%d 尺寸: %s)' % (len(sizes), ', '.join(map(str, sizes))))
    # PNG 便于 <link rel="apple-touch-icon"> 与社交分享
    icons[-1].save(os.path.join(PUB, 'favicon-64.png'), format='PNG')
    print('OK  favicon-64.png')
else:
    print('SKIP favicon（未安装 Pillow）')

# ── 2. favicon.svg（矢量，高清屏优先）──────────────────────────
svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#2563eb"/>
  <text x="16" y="23" font-size="19" text-anchor="middle" fill="#ffffff"
        font-family="Arial,Helvetica,sans-serif" font-weight="bold">Z</text>
</svg>
"""
with open(os.path.join(PUB, 'favicon.svg'), 'w', encoding='utf-8', newline='') as f:
    f.write(svg)
print('OK  favicon.svg')

# ── 3. robots.txt ─────────────────────────────────────────────
robots = """User-agent: *
Allow: /

# 接口与后台不抓取：无内容价值，且会给服务增加无谓压力
Disallow: /api/
Disallow: /ssp/
Disallow: /openrtb2/
Disallow: /admin/

# 备份文件不收录
Disallow: /favicon-64.png$

Sitemap: https://dellai.xyz/sitemap.xml
"""
with open(os.path.join(PUB, 'robots.txt'), 'w', encoding='utf-8', newline='') as f:
    f.write(robots)
print('OK  robots.txt')

# ── 4. sitemap.xml（只列公开可索引页面）─────────────────────────
# 控制台页面（campaigns/analytics/ad_units/...）需登录，列进去会被判为软 404，故不列。
PUBLIC_PAGES = [
    ('/home.html', '1.0', 'weekly'),
    ('/pricing.html', '0.8', 'monthly'),
    ('/product-spec.html', '0.9', 'monthly'),
    ('/docs.html', '0.9', 'monthly'),
    ('/sdk-guide.html', '0.9', 'monthly'),
    ('/dsp.html', '0.7', 'monthly'),
    ('/compliance.html', '0.7', 'monthly'),
    ('/security.html', '0.6', 'monthly'),
    ('/register.html', '0.7', 'monthly'),
    ('/login.html', '0.4', 'yearly'),
    ('/tool/ecpm-score.html', '0.8', 'monthly'),
    ('/ai-app-demo.html', '0.7', 'monthly'),
    ('/advertiser-demo.html', '0.6', 'monthly'),
    ('/media-demo.html', '0.6', 'monthly'),
    ('/reward-demo.html', '0.6', 'monthly'),
    ('/ai-native-demo.html', '0.5', 'monthly'),
    ('/family-homework.html', '0.5', 'monthly'),
]

today = datetime.date.today().isoformat()
urlset = ['<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
for path_, prio, freq in PUBLIC_PAGES:
    urlset.append('  <url>')
    urlset.append('    <loc>https://dellai.xyz%s</loc>' % path_)
    urlset.append('    <lastmod>%s</lastmod>' % today)
    urlset.append('    <changefreq>%s</changefreq>' % freq)
    urlset.append('    <priority>%s</priority>' % prio)
    urlset.append('  </url>')
urlset.append('</urlset>')

with open(os.path.join(PUB, 'sitemap.xml'), 'w', encoding='utf-8', newline='') as f:
    f.write('\n'.join(urlset) + '\n')
print('OK  sitemap.xml (%d 个公开页面)' % len(PUBLIC_PAGES))
