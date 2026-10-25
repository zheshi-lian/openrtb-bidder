# -*- coding: utf-8 -*-
"""unify_page_head.py —— 控制台页【页头结构】统一器

背景：页头此前五种写法并存（<header><b>+.hint / h1+p.subtitle / h1+p.sub /
h2+.hint / header>div>h1+.sub），点三级目录进不同页面格式就不一样。
design.css 已定义页头的唯一实现（header / header b / header .hint），
本脚本负责把各页顶部那个 h1/h2（+副标题）改写成统一结构，并固定放在 #dirnav 之后。

规则（保守）：
  ① 只处理 body 里【第一个】h1/h2，且它不在 <header> 内；
  ② 副标题 = 紧跟其后的 p.subtitle / p.sub / div.hint；没有就用 SUB_MAP 里人工写的那句；
  ③ 标题内部若含 <span class="badge"> 之类，原样保留；
  ④ 原标签删除，统一结构插到 #dirnav 那一行之后 —— 不碰页面其余任何内容。

用法：python scripts/unify_page_head.py          # dry-run，只打印将要改什么
      python scripts/unify_page_head.py --apply  # 落盘（改前自动生成 .bak）
"""
import io, os, re, sys

PUB = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public')

# 登录 / 注册页是例外：它们自带会话逻辑与独立版式，不是控制台页，不参与页头统一
SKIP = {'login.html', 'register.html'}

# 没有副标题（或副标题是动态占位"—"）的页面：这里人工补一句，
# 宁可自己写一句准确的，也不把占位符当说明搬进页头。
SUB_MAP = {
    'campaigns.html':         '建计划 / 预算与出价 / 定向 / 创意组；开通清单见「开投准备 → 投放检查」',
    'ad_units.html':          '开发者接入主链路：接入引导 → 应用 / 广告单元 → App 情报申报 → SDK 接入 → 集成自检 → Waterfall 配置',
    'publisher.html':         '六步接入引导：注册 → 申报应用 → 建广告位 → 接 SDK → 集成自检 → 配置',
    'pub-review.html':        '素材 / 广告审核与品牌安全口径；意图与隐私（端侧标签 + 授权式 OneID）同属本域',
    'pub-account.html':       '媒体侧的 API 密钥、收款信息与结算记录',
    'publisher_report.html':  '媒体视角的收益、S2S 回执与分媒体明细；平台口径对账请去「结算报表」',
}

TITLE_RE = re.compile(r'<(h1|h2)\b[^>]*>(.*?)</\1>', re.S)
SUB_RE = re.compile(r'<(p|div)\b[^>]*class="[^"]*\b(?:subtitle|sub|hint)\b[^"]*"[^>]*>(.*?)</\1>', re.S)


def balanced_inner(src, start):
    """从 start（'<' 处）开始，按同标签计数取到配对的闭合标签，返回 (inner, end)"""
    m = re.match(r'<(p|div)\b[^>]*>', src[start:])
    if not m:
        return None, start
    tag = m.group(1)
    depth, i = 0, start
    while True:
        nxt = re.compile(r'</?%s\b' % tag).search(src, i)
        if not nxt:
            return None, start
        if src[nxt.start():nxt.start() + 2] == '</':
            depth -= 1
            i = nxt.end()
            if depth == 0:
                return src[m.end():nxt.start()], i + 1
        else:
            depth += 1
            i = nxt.end()


def process(fn, apply=False):
    path = os.path.join(PUB, fn)
    src = io.open(path, encoding='utf-8').read()
    body = src.find('</head>')
    if body < 0:
        return 'skip: 无 </head>'
    # 已在 <header> 内的标题交给 CSS 统一，脚本不动结构
    head_part = src[body:src.find('>', src.find('<h1', body)) if src.find('<h1', body) >= 0 else body]
    m = TITLE_RE.search(src, body)
    if not m:
        return 'skip: 无 h1/h2'
    # 判断标题是否在 <header> 里
    seg = src[body:m.start()]
    if seg.count('<header') > seg.count('</header'):
        return 'skip: 标题已在 <header> 内（由 design.css 统一外观）'
    title_inner = m.group(2)
    # 副标题：标题之后跳过空白与注释
    rest = m.end()
    while True:
        nxt = re.compile(r'\s*<!--.*?-->|\s+', re.S).match(src, rest)
        if not nxt or not nxt.group(0):
            break
        rest = nxt.end()
    sub_inner = None
    sub_end = rest
    sm = SUB_RE.match(src, rest)
    if sm:
        # 动态占位（如 <div class="hint" id="who">—</div>）不是说明文字，不能搬进页头
        plain = re.sub(r'<[^>]*>', '', sm.group(2)).strip()
        if len(plain) >= 6:
            sub_inner = sm.group(2)
            sub_end = sm.end()
    if not sub_inner:
        sub_inner = SUB_MAP.get(fn)
    if not sub_inner:
        return 'skip: 找不到副标题且 SUB_MAP 未登记'
    head = '<header><b>%s</b><span class="hint">%s</span></header>' % (
        title_inner.strip(), sub_inner.strip())
    # 删除原标题（+副标题），并插到 #dirnav 之后（没有 #dirnav 的页面插到 #ctop 之后）
    out = src[:m.start()] + src[sub_end:]
    dn = re.search(r'<div id="dirnav"[^>]*>\s*</div>', out) or re.search(r'<div id="ctop"[^>]*>\s*</div>', out)
    if not dn:
        return 'skip: 找不到 #dirnav / #ctop 挂载点'
    out = out[:dn.end()] + '\n' + head + out[dn.end():]
    if apply:
        if not os.path.exists(path + '.bak'):
            io.open(path + '.bak', 'w', encoding='utf-8').write(src)
        io.open(path, 'w', encoding='utf-8').write(out)
    return 'OK  → ' + head[:96]


def main():
    apply = '--apply' in sys.argv
    for fn in sorted(os.listdir(PUB)):
        if not fn.endswith('.html') or '备份' in fn:
            continue
        txt = io.open(os.path.join(PUB, fn), encoding='utf-8').read()
        if fn in SKIP or 'console_top.js' not in txt:
            continue
        print('%-28s %s' % (fn, process(fn, apply)))
    print('\n--apply' if not apply else '\n已落盘（原文件另存 .bak）')


if __name__ == '__main__':
    main()
