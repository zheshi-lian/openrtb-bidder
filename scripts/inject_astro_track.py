# -*- coding: utf-8 -*-
"""
给 public/astro/*.html 注入全站埋点 /track.js（幂等，可重复执行）。

为什么需要它：星座站的 app.js 自建了 track() 只发 /api/track/event（运营统计），
不走 window.alTrack → 转化类事件（generate_success）不会回传 /api/track/conversion，
广告主报表的「生成成本」永远为空。app.js 已改为优先委托 window.alTrack，但页面没引
track.js 时 alTrack 根本不存在，所以必须在这里补引用（且要排在 app.js 之前：
两个脚本都是 defer，按文档顺序执行，track.js 先跑才能提供 alTrack）。

顺带把 app.js 的手写版本号 ?v=20261025d 换成新版本串：带 ?v= 的静态资源被服务端
设成 1 年 immutable，内容改了而 URL 不变 = 公网拿到的永远是旧 JS。
"""
import re
import pathlib

BASE = pathlib.Path(__file__).resolve().parent.parent / 'public' / 'astro'
TAG = '<script src="/track.js?v=286b1994" data-app="astrology" defer></script>'
OLD_V = '?v=20261025d'
NEW_V = '?v=20261026a'

changed = 0
for f in sorted(BASE.glob('*.html')):
    s = f.read_text(encoding='utf-8')
    orig = s
    if '/track.js' not in s:
        s = re.sub(
            r'([ \t]*)(<script src="/astro/app\.js[^"]*" defer>)',
            lambda m: m.group(1) + TAG + '\n' + m.group(1) + m.group(2),
            s, count=1,
        )
    s = s.replace('/astro/app.js' + OLD_V, '/astro/app.js' + NEW_V)
    if s != orig:
        f.write_text(s, encoding='utf-8')
        changed += 1
        print('patched', f.name)

print('done, files changed:', changed)
