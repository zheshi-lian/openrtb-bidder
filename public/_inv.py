import re, glob, collections
files = glob.glob('**/*.html', recursive=True) + glob.glob('*.js') + glob.glob('*.css')
skip = re.compile(r'(改前备份|_backup|\.min\.|^_reshoot|tool[/\\\\]astro[/\\\\]|tool[/\\\\]ziwei)')
cnt = collections.Counter()
for f in files:
    if skip.search(f):
        continue
    try:
        s = open(f, encoding='utf-8').read()
    except Exception:
        continue
    for m in re.finditer(r'#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b', s):
        cnt['#' + m.group(1).lower()] += 1

def classify(h):
    if len(h) == 4:
        h = ''.join(c * 2 for c in h[1:])
    r, g, b = int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16)
    mx, mn = max(r, g, b), min(r, g, b)
    if mx - mn < 18:
        return 'neutral'
    if h in ('#34d399','#10b981','#059669','#a7f3d0','#6ee7b7','#86efac','#4ade80','#22c55e','#16a34a','#15803d','#0f766e') or (g > r and g > b and g >= 120 and r < 160):
        return 'green'
    if h in ('#fbbf24','#f59e0b','#fcd34d','#fde68a','#d97706','#b45309') or (r >= 200 and g >= 130 and b < 110 and g < r):
        return 'amber'
    if h in ('#f87171','#fca5a5','#ef4444','#dc2626','#c0392b','#e74c3c','#fecaca') or (r >= 160 and g < 130 and b < 130):
        return 'red'
    if b > r + 30 and b > g + 30 and r < 120:
        return 'blue'
    if g > r + 20 and b > 150 and r < 120:
        return 'cyan'
    if r > 110 and b > 110 and g < r and abs(r - b) < 90:
        return 'violet'
    if r > 190 and b > 140 and g < 140:
        return 'pink'
    return 'other'

groups = collections.defaultdict(list)
for h, c in cnt.items():
    groups[classify(h)].append((c, h))
for k in ('neutral','violet','green','amber','red'):
    items = sorted(groups.get(k, []), reverse=True)
    print(f"{k}: {len(items)}种/{sum(c for c,_ in items)}处 (保留)")
for k in ('blue','cyan','pink','other'):
    items = sorted(groups.get(k, []), reverse=True)
    print(f"{k}: {len(items)}种/{sum(c for c,_ in items)}处 -> " + ', '.join(f"{h}x{c}" for c, h in items[:20]))
