# -*- coding: utf-8 -*-
"""把真实产品界面做成竖版激励视频素材（1080x1920 设计 → 720x1280 交付）。

为什么用截图而不是纯文字模板：
    激励视频的观众是在「等奖励」，只有真界面才能让人相信点进去就是这个东西。
    每支片子的画面主体都是该产品真实页面（media_src/shots/tall_*.png，
    由 Edge headless 对该产品线上页面截图得到），文字只做解说。

结构（18 秒，四段）：
    S1 0.0-3.4  钩子：一句主张 + 一句解释
    S2 3.4-9.4  真界面：手机里该产品页面缓慢推近（推镜，不是静态贴图）
    S3 9.4-13.8 三条真能力（都是该产品页面上真实有的功能）
    S4 13.8-18  结束：品牌 + CTA + 免费/免注册 + 广告标识

产出：
    public/media/ads/<key>.mp4          720x1280 H.264 + AAC（原创音床）
    public/media/ads/<key>-poster.jpg   2.2 秒处画面（VAST poster / 媒体预览用）

用法：python media_src/render_ads.py [key ...]
"""
import os, sys, subprocess

from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SHOTS = os.path.join(HERE, 'shots')
OUT = os.path.join(ROOT, 'public', 'media', 'ads')
FFMPEG = os.environ.get('FFMPEG') or r'C:\Python314\Lib\site-packages\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v7.1.exe'

W, H = 1080, 1920
FPS = 30
DUR = 18.0
OUT_W, OUT_H = 720, 1280

FONT_BD = r'C:\Windows\Fonts\msyhbd.ttc'
FONT_RG = r'C:\Windows\Fonts\msyh.ttc'

T1, T2, T3, T4 = 0.0, 3.4, 9.4, 13.8
INK = (9, 11, 20)
FADE = 0.45


# ── 素材清单 ────────────────────────────────────────────────────────────────
# 文案与该产品落地页首屏同一件事；chips 全是页面上真实能点到的东西。
ADS = [
    dict(key='tarot', teaser_y=250, tag='今天先做哪件事，翻开就知道', shot='tall_tarot.png', crop=(0, 18, 560, 1000), accent=(139, 124, 246),
         brand='塔罗每日一抽', pill='塔罗 · 每日一抽 · 免费',
         hook=['今天的塔罗牌', '已经替你抽好了'],
         sub='每天一张，一句话告诉你\n今天该把力气花在哪',
         cap='翻开就是今天的一张牌',
         proof='页面上真有的三件事',
         chips=['22 张大阿卡纳，每天一张', '三牌阵：过去 / 现在 / 未来', '一句话点出今天先做哪件事'],
         cta='看我今天的牌', note='免费 · 免注册 · 每天更新', url='dellai.xyz/landing/tarot-daily'),

    dict(key='astro', teaser_y=330, tag='行运碰到出生盘，才落到你身上', shot='tall_astro.png', crop=(0, 262, 560, 1120), accent=(125, 211, 252),
         brand='AI 星盘相位', pill='AI 星盘相位 · 深度运势',
         hook=['选一个议题', '30 秒拿到相位速览'],
         sub='出生盘 + 今日行运，\n直接给三件能做的事',
         cap='议题一选，相位就出来了',
         proof='这一页能给你的',
         chips=['人际 / 决策 / 情绪，选一个议题', '破局报告：看完解锁，不用注册', '生成后直接分享到小红书'],
         cta='看今日相位', note='免费 · 免注册 · 一次生成即读', url='dellai.xyz/tool/astrology'),

    dict(key='ziwei', teaser_y=330, tag='性格、流年、大运，一张盘看完', shot='tall_ziwei.png', crop=(0, 262, 560, 1212), accent=(251, 191, 36),
         brand='紫微斗数命盘', pill='紫微斗数 · 命盘推演',
         hook=['填一次生日', '起一张紫微命盘'],
         sub='性格 → 流年 → 十年大运，\n公历农历都行',
         cap='生日填一次，宫位自己排',
         proof='命盘会告诉你',
         chips=['命宫定性格底色', '官禄与财帛看做事方式', '十年大运看今年在爬坡还是收成'],
         cta='排一次命盘', note='免费 · 免注册 · 公历农历都行', url='dellai.xyz/tool/ziwei'),

    dict(key='zodiac', teaser_y=250, tag='今天该防什么，翻开就知道', shot='tall_zodiac.png', crop=(0, 8, 560, 958), accent=(244, 114, 182),
         brand='12 星座每日运势', pill='12 星座 · 每日运势',
         hook=['每天一页运势', '撕开今天的吉凶'],
         sub='12 个星座页 + 星座速配，\n同一天不会重复生成',
         cap='今天这一页，已经排好了',
         proof='一天里能做完的',
         chips=['今日 / 本周 / 本月，三个周期', '星座速配：两个一选就出结果', '免注册，同一星座一天只生成一次'],
         cta='查我的星座', note='免费 · 免注册 · 每天更新', url='dellai.xyz/tool/astro'),

    dict(key='writing', teaser_y=300, tag='标题给三种，挑一个就能发', shot='tall_writing.png', crop=(0, 245, 560, 1150), accent=(167, 139, 250),
         brand='AI 写作助手', pill='AI 写作助手 · 成稿直出',
         hook=['给个需求', '直接拿成稿'],
         sub='小红书 / 邮件 / 口播，\n多风格一次给全',
         cap='六种体裁，选一个就写',
         proof='同一件事，一次给全',
         chips=['小红书笔记 / 公众号 / 合作邮件', '口播脚本 / 周报复盘 / 卖点文案', '标题三种写法，挑一个就能发'],
         cta='免费写一篇', note='免费 · 免注册 · 生成结果直接可改', url='dellai.xyz/tool/writing-assistant'),

    dict(key='homework', teaser_y=300, tag='错题连错因，家庭日历自动排', shot='tall_homework.png', crop=(0, 330, 560, 1330), accent=(52, 211, 153),
         brand='家庭作业本', pill='家庭作业本 · 自动排进日历',
         hook=['作业拍一拍', '自动排进家庭日历'],
         sub='任务拆解 + 错因清单，\n谁该做什么一目了然',
         cap='今天要做什么，一页看完',
         proof='家长孩子各看各的',
         chips=['作业按科目和截止日排好', '错题连错因一起标出来', '家庭日历自动排，不重复催'],
         cta='打开作业本', note='免费 · 免注册 · 家长孩子分开看', url='dellai.xyz/tool/homework'),

    dict(key='image', teaser_y=260, tag='9 种风格，一句话就出图', shot='tall_image.png', crop=(0, 168, 560, 1118), accent=(56, 189, 248),
         brand='AI 美图', pill='AI 美图 · 一句话成图',
         hook=['一句话', '秒出风格插画'],
         sub='9 种风格随心换，\n出图即下载',
         cap='描述一句，就出一张',
         proof='风格与尺寸都能选',
         chips=['动画 / 吉卜力 / 3D / 黏土 / 像素', '1:1、16:9、9:16 三种尺寸', '没灵感就点「试试这些」'],
         cta='免费生成一张', note='免费 · 免注册 · 出图即下载', url='dellai.xyz/tool/image-tool'),
]


# ── 基础工具 ────────────────────────────────────────────────────────────────
def font(size, bold=True):
    return ImageFont.truetype(FONT_BD if bold else FONT_RG, size)


def vgrad(w, h, top, bottom):
    g = Image.linear_gradient('L').resize((w, h), Image.BILINEAR)
    return ImageOps.colorize(g, top, bottom).convert('RGB')


def glow(size, color, alpha=90):
    """径向光晕：alpha = alpha0 * (1-r)^2，边界严格归零。

    用高斯模糊做光晕时，模糊尾巴会越过图层边界被裁掉，合到背景上就是一条直线接缝
    （第一版四个分镜都有：x≈440 一条竖线、y≈1210 一条横线）。改成解析式衰减即可。"""
    w, h = size
    n = 64
    small = Image.new('L', (n, n), 0)
    px = small.load()
    for y in range(n):
        for x in range(n):
            dx = (x - (n - 1) / 2) / ((n - 1) / 2)
            dy = (y - (n - 1) / 2) / ((n - 1) / 2)
            r = (dx * dx + dy * dy) ** 0.5
            px[x, y] = 0 if r >= 1 else int(alpha * (1 - r) ** 2)
    s = small.resize((w, h), Image.BICUBIC)
    layer = Image.new('RGBA', (w, h), color + (0,))
    layer.putalpha(s)
    return layer


def ease_out(x):
    x = max(0.0, min(1.0, x))
    return 1 - (1 - x) ** 3


def ease_in_out(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def seg(t, a, b):
    if t <= a:
        return 0.0
    if t >= b:
        return 1.0
    return (t - a) / (b - a)


def with_alpha(img, a):
    a = max(0.0, min(1.0, a))
    if a >= 0.999:
        return img
    out = img.copy()
    out.putalpha(out.getchannel('A').point(lambda v: int(v * a)))
    return out


def text_w(draw, s, f):
    b = draw.textbbox((0, 0), s, font=f)
    return b[2] - b[0]


def wrap(draw, s, f, maxw):
    lines, cur = [], ''
    for ch in s:
        if text_w(draw, cur + ch, f) > maxw and cur:
            lines.append(cur); cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines


def star(draw, cx, cy, r, color):
    k = r * 0.30
    draw.polygon([(cx, cy - r), (cx + k, cy - k), (cx + r, cy), (cx + k, cy + k),
                  (cx, cy + r), (cx - k, cy + k), (cx - r, cy), (cx - k, cy - k)], fill=color)


# ── 每支片子的静态素材（算一次，逐帧复用） ──────────────────────────────────
class Kit:
    def __init__(self, spec):
        self.s = spec
        a = spec['accent']
        self.accent = a
        bg = vgrad(W, H, (7, 9, 18), tuple(int(c * 0.18) + 6 for c in a)).convert('RGBA')
        g1 = glow((1000, 1000), a, 74)
        bg.alpha_composite(g1, (W - 700, -300))
        g2 = glow((820, 820), (255, 255, 255), 24)
        bg.alpha_composite(g2, (-300, H - 700))
        self.bg = bg

        self.f_hook = font(104)
        self.f_sub = font(52, False)
        self.f_pill = font(34, False)
        self.f_cap = font(58)
        self.f_chip = font(52, False)
        self.f_brand = font(74)
        self.f_cta = font(52)
        self.f_note = font(38, False)
        self.f_tiny = font(30, False)

        crop = spec['crop']
        self.f_src = Image.open(os.path.join(SHOTS, spec['shot'])).convert('RGB').crop(crop)
        self.src_w, self.src_h = self.f_src.size
        self.screen_w = 584
        self.screen_h = int(round(self.screen_w * self.src_h / self.src_w))
        self.bezel = 22
        self.phone_w = self.screen_w + self.bezel * 2
        self.phone_h = self.screen_h + self.bezel * 2

        sh = Image.new('RGBA', (self.phone_w + 200, self.phone_h + 200), (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle(
            [100, 110, self.phone_w + 100, self.phone_h + 110], radius=80, fill=(0, 0, 0, 200))
        self.shadow = sh.filter(ImageFilter.GaussianBlur(46))

        m = Image.new('L', (self.screen_w, self.screen_h), 0)
        ImageDraw.Draw(m).rounded_rectangle([0, 0, self.screen_w, self.screen_h], radius=56, fill=255)
        self.screen_mask = m

        # S1 底部露出的真界面（等于「这支片子在讲的就是这一页」）
        tw = 940
        th = int(round(tw * self.src_h / self.src_w))
        self.teaser = self.f_src.resize((tw, th), Image.LANCZOS)
        self.teaser_w = tw
        self.teaser_h = 330
        self.teaser_y = int(spec.get('teaser_y', 150))
        tm = Image.new('L', (tw, self.teaser_h), 0)
        ImageDraw.Draw(tm).rounded_rectangle([0, 0, tw - 1, self.teaser_h - 1], radius=42, fill=255)
        self.teaser_mask = tm

    # 手机屏幕内容：缓慢推近（推镜）
    def screen(self, t):
        z = 1.0 + 0.06 * ease_in_out(seg(t, T2 + 0.6, T3))
        cw = max(1, int(self.src_w / z)); ch = max(1, int(self.src_h / z))
        x0 = (self.src_w - cw) // 2
        y0 = 0
        return self.f_src.crop((x0, y0, x0 + cw, y0 + ch)).resize((self.screen_w, self.screen_h), Image.LANCZOS)

    def scene1(self, t):
        img = self.bg.copy()
        p = ease_out(seg(t, T1, T1 + 0.9))

        # 顶部语境标签
        f = self.f_pill
        lab = Image.new('RGBA', (W, 90), (0, 0, 0, 0))
        tw_ = text_w(ImageDraw.Draw(lab), self.s['pill'], f)
        bw, bh = tw_ + 76, 74
        d = ImageDraw.Draw(lab)
        d.rounded_rectangle([84, 8, 84 + bw, 8 + bh], radius=bh // 2,
                            fill=(255, 255, 255, 16), outline=self.accent + (110,), width=2)
        d.text((84 + bw / 2, 8 + bh / 2), self.s['pill'], font=f, fill=(236, 240, 255), anchor='mm')
        img.alpha_composite(with_alpha(lab, p), (0, 452))

        # 主张
        for i, line in enumerate(self.s['hook']):
            q = ease_out(seg(t, T1 + 0.12 + i * 0.16, T1 + 0.62 + i * 0.16))
            lay = Image.new('RGBA', (W, 200), (0, 0, 0, 0))
            ImageDraw.Draw(lay).text((84, 110 - int(46 * q)), line, font=self.f_hook,
                                     fill=(255, 255, 255), anchor='lm')
            img.alpha_composite(with_alpha(lay, q), (0, 660 + i * 158))

        q = ease_out(seg(t, T1 + 0.55, T1 + 1.15))
        if q > 0.01:
            bar = Image.new('RGBA', (max(1, int(300 * q)), 8), self.accent + (255,))
            img.alpha_composite(bar, (84, 1004))

        q = ease_out(seg(t, T1 + 0.75, T1 + 1.4))
        sub = Image.new('RGBA', (W, 260), (0, 0, 0, 0))
        ds = ImageDraw.Draw(sub)
        for i, line in enumerate(self.s['sub'].split(chr(10))):
            ds.text((84, 70 - int(24 * q) + i * 84), line, font=self.f_sub, fill=(200, 210, 234), anchor='lm')
        img.alpha_composite(with_alpha(sub, q), (0, 1070))

        # 底部：真实页面的一角（告诉观众这支片子卖的就是这一页）
        qt = ease_out(seg(t, T1 + 0.5, T1 + 1.3))
        if qt > 0.02:
            card = self.teaser.crop((0, self.teaser_y, self.teaser_w, self.teaser_y + self.teaser_h)).convert('RGBA')
            card.putalpha(self.teaser_mask)
            border = Image.new('RGBA', card.size, (0, 0, 0, 0))
            ImageDraw.Draw(border).rounded_rectangle(
                [0, 0, card.width - 1, card.height - 1], radius=42, outline=self.accent + (120,), width=2)
            img.alpha_composite(with_alpha(card, qt), ((W - self.teaser_w) // 2, 1430 + int(40 * (1 - qt))))
            img.alpha_composite(with_alpha(border, qt), ((W - self.teaser_w) // 2, 1430 + int(40 * (1 - qt))))
        return img

    def scene2(self, t):
        img = self.bg.copy()
        q = ease_in_out(seg(t, T2 + 0.05, T2 + 0.85))

        cap = Image.new('RGBA', (W, 120), (0, 0, 0, 0))
        ImageDraw.Draw(cap).text((W // 2, 60), self.s['cap'], font=self.f_cap, fill=(240, 244, 255), anchor='mm')
        img.alpha_composite(with_alpha(cap, q), (0, 230))

        rise = int(150 * (1 - q))
        x = (W - self.phone_w) // 2
        y = 520 + rise
        img.alpha_composite(self.shadow, (x - 100, y - 100))

        screen = self.screen(t).convert('RGBA')
        screen.putalpha(self.screen_mask)
        phone = Image.new('RGBA', (self.phone_w, self.phone_h), (0, 0, 0, 0))
        dp = ImageDraw.Draw(phone)
        dp.rounded_rectangle([0, 0, self.phone_w - 1, self.phone_h - 1], radius=78,
                             fill=(20, 24, 40, 255), outline=(84, 96, 132, 255), width=3)
        phone.alpha_composite(screen, (self.bezel, self.bezel))
        dp.rounded_rectangle([self.phone_w // 2 - 48, 9, self.phone_w // 2 + 48, 21], radius=6, fill=(64, 74, 104, 255))
        img.alpha_composite(with_alpha(phone, q), (x, y))
        return img

    def scene3(self, t):
        img = self.bg.copy()
        q0 = ease_out(seg(t, T3 + 0.05, T3 + 0.6))
        head = Image.new('RGBA', (W, 120), (0, 0, 0, 0))
        ImageDraw.Draw(head).text((84, 60), self.s['proof'], font=self.f_cap, fill=(240, 244, 255), anchor='lm')
        img.alpha_composite(with_alpha(head, q0), (0, 270))

        y = 560
        for i, chip in enumerate(self.s['chips']):
            q = ease_out(seg(t, T3 + 0.35 + i * 0.26, T3 + 0.95 + i * 0.26))
            row = Image.new('RGBA', (W - 168, 250), (0, 0, 0, 0))
            dr = ImageDraw.Draw(row)
            dr.rounded_rectangle([0, 40, 132, 172], radius=34, fill=self.accent + (232,))
            dr.line([(38, 106), (58, 132), (96, 80)], fill=(10, 14, 28), width=12, joint='curve')
            dr.text((172, 106), chip, font=self.f_chip, fill=(232, 238, 255), anchor='lm')
            img.alpha_composite(with_alpha(row, q), (84, y + int(34 * (1 - q))))
            y += 268
        return img

    def scene4(self, t):
        img = self.bg.copy()
        q = ease_out(seg(t, T4 + 0.05, T4 + 0.7))

        tile = Image.new('RGBA', (176, 176), (0, 0, 0, 0))
        dt = ImageDraw.Draw(tile)
        dt.rounded_rectangle([0, 0, 175, 175], radius=44, fill=self.accent + (255,))
        star(dt, 88, 88, 54, (12, 16, 30, 255))
        img.alpha_composite(with_alpha(tile, q), ((W - 176) // 2, 430))

        brand = Image.new('RGBA', (W, 150), (0, 0, 0, 0))
        ImageDraw.Draw(brand).text((W // 2, 75), self.s['brand'], font=self.f_brand, fill=(255, 255, 255), anchor='mm')
        img.alpha_composite(with_alpha(brand, q), (0, 646))

        line = Image.new('RGBA', (W, 110), (0, 0, 0, 0))
        ImageDraw.Draw(line).text((W // 2, 55), self.s['sub'].split('\n')[0], font=font(44, False),
                                  fill=(196, 206, 232), anchor='mm')
        img.alpha_composite(with_alpha(line, q), (0, 790))

        q2 = ease_out(seg(t, T4 + 0.3, T4 + 0.95))
        bw, bh = 660, 136
        btn = Image.new('RGBA', (bw, bh), (0, 0, 0, 0))
        db = ImageDraw.Draw(btn)
        db.rounded_rectangle([0, 0, bw - 1, bh - 1], radius=36, fill=self.accent + (255,))
        db.text((bw // 2 - 18, bh // 2), self.s['cta'], font=self.f_cta, fill=(10, 14, 28), anchor='mm')
        db.text((bw - 52, bh // 2), '→', font=self.f_cta, fill=(10, 14, 28), anchor='mm')
        img.alpha_composite(with_alpha(btn, q2), ((W - bw) // 2, 940 + int(28 * (1 - q2))))

        note = Image.new('RGBA', (W, 90), (0, 0, 0, 0))
        ImageDraw.Draw(note).text((W // 2, 45), self.s['note'], font=self.f_note, fill=(152, 164, 192), anchor='mm')
        img.alpha_composite(with_alpha(note, q2), (0, 1112))

        url = Image.new('RGBA', (W, 80), (0, 0, 0, 0))
        ImageDraw.Draw(url).text((W // 2, 40), self.s['url'], font=self.f_tiny, fill=(112, 124, 154), anchor='mm')
        img.alpha_composite(with_alpha(url, q2), (0, 1650))
        return img


def overlay(img, t, kit):
    lab = Image.new('RGBA', (132, 54), (0, 0, 0, 0))
    d = ImageDraw.Draw(lab)
    d.rounded_rectangle([0, 0, 131, 53], radius=12, fill=(0, 0, 0, 120), outline=(255, 255, 255, 62), width=2)
    d.text((66, 27), '广告', font=font(28, False), fill=(232, 238, 255), anchor='mm')
    img.alpha_composite(with_alpha(lab, ease_out(seg(t, 0.2, 0.9))), (72, 88))

    p = max(0.0, min(1.0, t / (DUR - 0.2)))
    d2 = ImageDraw.Draw(img)
    d2.rounded_rectangle([72, H - 100, W - 72, H - 88], radius=6, outline=(255, 255, 255, 30), width=1)
    bw = int((W - 144) * p)
    if bw > 2:
        d2.rounded_rectangle([72, H - 100, 72 + bw, H - 88], radius=6, fill=kit.accent + (255,))
    return img


def frame_at(t, kit):
    scenes = [(T1, T2, kit.scene1), (T2, T3, kit.scene2), (T3, T4, kit.scene3), (T4, DUR + 1, kit.scene4)]
    for a, b, fn in scenes:
        if a <= t < b:
            img = fn(t)
            if a > T1 and t < a + FADE:
                alpha = ease_in_out((t - a) / FADE)
                prev = [f for (x, y, f) in scenes if abs(y - a) < 1e-6][0](t)
                img = Image.blend(prev.convert('RGB'), img.convert('RGB'), alpha).convert('RGBA')
            elif b < DUR and t > b - FADE:
                alpha = ease_in_out((t - (b - FADE)) / FADE)
                nxt = [f for (x, y, f) in scenes if abs(x - b) < 1e-6]
                if nxt:
                    img = Image.blend(img.convert('RGB'), nxt[0](t).convert('RGB'), alpha).convert('RGBA')
            return overlay(img, t, kit)
    return overlay(kit.scene4(t), t, kit)


def encode(spec, kit):
    os.makedirs(OUT, exist_ok=True)
    mp4 = os.path.join(OUT, spec['key'] + '.mp4')
    build = os.path.join(HERE, 'build')
    os.makedirs(build, exist_ok=True)
    silent = os.path.join(build, spec['key'] + '-silent.mp4')

    cmd = [FFMPEG, '-y', '-hide_banner', '-loglevel', 'error',
           '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
           '-vf', f'scale={OUT_W}:{OUT_H}:flags=lanczos', '-an',
           '-c:v', 'libx264', '-preset', 'medium', '-crf', '21',
           '-pix_fmt', 'yuv420p', '-movflags', '+faststart', silent]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = int(round(DUR * FPS))
    for i in range(n):
        proc.stdin.write(frame_at(i / FPS, kit).convert('RGB').tobytes())
    proc.stdin.close()
    proc.wait()
    if proc.returncode != 0:
        raise RuntimeError('ffmpeg video failed: ' + spec['key'])

    # 音床：优先平台标准音床 media_src/bed_master.m4a（loudnorm I=-16 归一，
    # 曲目 Meditation Impromptu 01 · Kevin MacLeod / incompetech，CC-BY 4.0——书面署名见 /attributions.html）；
    # 标准音床缺失时回落到下面的原创正弦音床（无第三方素材，音量明显偏低，仅应急用）。
    bed = os.path.join(HERE, 'bed_master.m4a')
    if os.path.exists(bed):
        fade_out = max(0.5, DUR - 1.0)
        mux = [FFMPEG, '-y', '-hide_banner', '-loglevel', 'error',
               '-i', silent,
               '-i', bed,
               '-map', '0:v', '-map', '1:a:0',
               '-af', f'atrim=0:{DUR}.6,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.35,afade=t=out:st={fade_out}:d=1.0',
               '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest',
               '-movflags', '+faststart', mp4]
        subprocess.run(mux, check=True)
    else:
        pad = ('[1:a]volume=0.10,tremolo=f=0.16:d=0.35[a0];'
               '[2:a]volume=0.07,tremolo=f=0.11:d=0.4[a1];'
               '[3:a]volume=0.05[a2];'
               '[4:a]volume=0.05,adelay=13900|13900[b1];'
               '[a0][a1][a2]amix=inputs=3:normalize=0[pad];'
               '[pad][b1]amix=inputs=2:normalize=0,aecho=0.85:0.9:280|540:0.22|0.12,'
               'lowpass=f=2000,afade=t=in:st=0:d=1.2,afade=t=out:st=16.2:d=1.7[a]')
        mux = [FFMPEG, '-y', '-hide_banner', '-loglevel', 'error',
               '-i', silent,
               '-f', 'lavfi', '-i', f'sine=frequency=220:duration={DUR}',
               '-f', 'lavfi', '-i', f'sine=frequency=277.18:duration={DUR}',
               '-f', 'lavfi', '-i', f'sine=frequency=329.63:duration={DUR}',
               '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.1',
               '-filter_complex', pad, '-map', '0:v', '-map', '[a]',
               '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-shortest',
               '-movflags', '+faststart', mp4]
        subprocess.run(mux, check=True)

    poster = os.path.join(OUT, spec['key'] + '-poster.jpg')
    frame_at(2.2, kit).convert('RGB').save(poster, quality=88)
    print(f'{spec["key"]}: {os.path.getsize(mp4)/1048576:.1f} MB, poster {os.path.getsize(poster)//1024} KB', flush=True)
    os.remove(silent)


def main(argv):
    keys = argv[1:] or [a['key'] for a in ADS]
    for spec in ADS:
        if spec['key'] in keys:
            encode(spec, Kit(spec))


if __name__ == '__main__':
    main(sys.argv)
