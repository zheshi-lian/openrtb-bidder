# -*- coding: utf-8 -*-
"""把 sitemap.js（全站导航唯一事实源）注入到所有用到导航脚本的页面，
并给三级目录页补齐 domainnav.js 挂载。

背景：导航此前被拆成三份各自维护（nav.js / console_top.js / domainnav.js），
导致进入三级页后目录条目数不一致、时有时无。现在三个渲染器统一读 sitemap.js，
因此每个用到导航的页面都必须先加载 sitemap.js。

幂等：已包含 sitemap.js 的页面跳过；已挂 domainnav.js 的页面不做重复挂载。
"""
import os
import re

PUB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'public')

SITEMAP_TAG = '<script src="/sitemap.js"></script>'
DOMAINNAV_TAG = '<script src="/domainnav.js"></script>'

# 任一导航脚本的 script 标签（同步、无 defer）
NAV_RE = re.compile(
    r'<script(?![^>]*\bdefer\b)[^>]*\bsrc="(?:[^"]*/)?(nav\.js|console_top\.js|domainnav\.js)"[^>]*>\s*</script>',
    re.I,
)

# 需要三级 pill 的页面：sitemap.js 中所有带 links 的域，其 parent 与 links 全在这里。
THREE_LEVEL_PAGES = {
    'analytics.html', 'bid-monitor.html', 'competitor-benchmark.html',
    'launchpad.html', 'delivery-engine.html',                 # report 域
    'adv-media.html',                                          # creative 域
    'adv-account.html', 'dispute.html', 'csm.html', 'anti-fraud.html',  # account 域
    'publisher_report.html', 'growth-network.html',            # pubreport 域
    'ad_units.html', 'publisher.html', 'sdk-intel.html',
    'sdk-guide.html', 'integrity.html', 'waterfall.html',      # units 域
    'pub-review.html', 'intent-privacy.html',                  # review 域
}


def read(path):
    raw = open(path, 'rb').read()
    bom = raw.startswith(b'\xef\xbb\xbf')
    return raw.decode('utf-8-sig' if bom else 'utf-8'), bom


def write(path, text, bom):
    data = text.encode('utf-8')
    if bom:
        data = b'\xef\xbb\xbf' + data
    open(path, 'wb').write(data)


def main():
    added_site, added_dn, skipped = [], [], []
    for fn in sorted(os.listdir(PUB)):
        if not fn.endswith('.html'):
            continue
        if '备份' in fn:                      # 备份页不处理（P0 会移出 public/）
            skipped.append(fn)
            continue
        path = os.path.join(PUB, fn)
        src, bom = read(path)
        if 'nav.js' not in src and 'console_top.js' not in src and 'domainnav.js' not in src:
            continue
        orig = src

        # ① sitemap.js 必须在任何导航脚本之前（三者执行时都要读 window.AppLinkSite）
        if 'sitemap.js' not in src:
            m = NAV_RE.search(src)
            if not m:
                skipped.append(fn + ' (无匹配 script 标签)')
                continue
            src = src[:m.start()] + SITEMAP_TAG + '\n' + src[m.start():]
            added_site.append(fn)

        # ② 三级页必须有 domainnav.js（此前 waterfall / adv-media 漏挂 → 进去看不到目录）
        if fn in THREE_LEVEL_PAGES and 'domainnav.js' not in src:
            i = src.rfind('</body>')
            if i < 0:
                skipped.append(fn + ' (无 </body>)')
            else:
                src = src[:i] + DOMAINNAV_TAG + '\n' + src[i:]
                added_dn.append(fn)

        if src != orig:
            write(path, src, bom)

    print('注入 sitemap.js: %d 个页面' % len(added_site))
    for f in added_site:
        print('   +', f)
    print('补挂 domainnav.js: %d 个页面' % len(added_dn))
    for f in added_dn:
        print('   +', f)
    if skipped:
        print('跳过:')
        for f in skipped:
            print('   -', f)


if __name__ == '__main__':
    main()
