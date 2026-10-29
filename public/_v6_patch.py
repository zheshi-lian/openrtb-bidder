import re, glob

MAP = {
  '#a5e9ff':'#c4b5fd','#cbe6ff':'#c4b5fd','#eef3ff':'#eceef2','#9aa7c7':'#9aa0ad',
  '#74829f':'#6b7280','#5a6788':'#565b66','#070b16':'#0c0d12',
}
files = glob.glob('**/*.html', recursive=True) + glob.glob('**/*.css', recursive=True) + glob.glob('*.js')
skip = re.compile(r'(改前备份|_backup|\.min\.|^_reshoot|tool[/\\]astro[/\\]|tool[/\\]ziwei)')

# ① 全站"白底主操作/选中态"→ 紫罗兰实底白字（design.css 的 --face 令牌 + 各页硬编码）
FACE_PATTERNS = [
  ('background:#f3f5fa;color:#0c0d12', 'background:#8b5cf6;color:#fff'),
  ('background:#f4f5f7;color:#0c0d12', 'background:#8b5cf6;color:#fff'),
  ('background:#f3f5fa;color:#0a0f1c', 'background:#8b5cf6;color:#fff'),
  ('background:#f4f5f7;color:#0a0f1c', 'background:#8b5cf6;color:#fff'),
  ('background:rgba(243,245,250,.95);color:#0a0f1c', 'background:#8b5cf6;color:#fff'),
  ('background:rgba(243,245,250,.9);color:#0a0f1c', 'background:#8b5cf6;color:#fff'),
  ('background:#f3f5fa;color:#0a0f1c;', 'background:#8b5cf6;color:#fff;'),
]
# ② 紫底上残留的深字 → 白（防止反白遗漏）
CONTRAST = re.compile(
  r'(background:#8b5cf6[^}]*?)color:#(?:0a0f1c|0c0d12|04122a)')

n = 0
for f in files:
    if skip.search(f):
        continue
    try:
        s = open(f, encoding='utf-8').read()
    except Exception:
        continue
    o = s
    for a, b in MAP.items():
        s = s.replace(a, b)
    for a, b in FACE_PATTERNS:
        s = s.replace(a, b)
    s = CONTRAST.sub(r'\1color:#fff', s)
    if s != o:
        open(f, 'w', encoding='utf-8').write(s)
        n += 1
print('patched files:', n)

# ③ home.html 专项：h1 渐变字回归纯紫关键词 + 令牌中性化
s = open('home.html', encoding='utf-8').read()
s = s.replace(
  'h1 b{background:linear-gradient(92deg,#a78bfa,#8b5cf6 55%,#6ee7b7);-webkit-background-clip:text;background-clip:text;color:transparent}',
  'h1 b{color:var(--acc)}')
s = s.replace('--fg:#eef3ff;--mut:#9aa7c7;--dim:#74829f;', '--fg:#eceef2;--mut:#9aa0ad;--dim:#6b7280;')
s = s.replace('.btn.p{background:linear-gradient(92deg,#8b5cf6,#8b5cf6);color:#fff;box-shadow:0 10px 26px -10px rgba(139,92,246,.6)}',
              '.btn.p{background:#8b5cf6;color:#fff;box-shadow:0 10px 26px -12px rgba(0,0,0,.5)}')
open('home.html', 'w', encoding='utf-8').write(s)
print('home.html fixed')
