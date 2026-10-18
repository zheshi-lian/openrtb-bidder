# -*- coding: utf-8 -*-
"""把共享页脚 /footer.js 注入到【公开页面】的 </body> 之前。

范围：官网 / 文档 / 免费工具 / 演示页。
排除：
  - home.html    已有手写页脚（会叠成两个）
  - security.html 实为个人账号 2FA 设置页，需登录，加页脚无意义且风格不符
  - 控制台页面   需登录的操作界面，不注入（有 SEO 价值的只有公开页）

幂等：已注入过则跳过，可重复执行。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, 'public')

TARGETS = [
    'pricing.html', 'product-spec.html', 'docs.html', 'sdk-guide.html',
    'dsp.html', 'compliance.html', 'register.html', 'login.html',
    'ai-app-demo.html', 'advertiser-demo.html', 'media-demo.html',
    'reward-demo.html', 'ai-native-demo.html', 'family-homework.html',
]
TARGETS.append(os.path.join('tool', 'ecpm-score.html'))

TAG = '<script src="/footer.js"></script>'

added, skipped, failed, repaired = [], [], [], []

for rel in TARGETS:
    p = os.path.join(PUB, rel)
    if not os.path.exists(p):
        failed.append((rel, '文件不存在'))
        continue
    try:
        src = open(p, encoding='utf-8').read()
    except Exception as e:
        failed.append((rel, str(e)))
        continue

    if 'footer.js' in src:
        skipped.append(rel)
        continue

    idx = src.rfind('</body>')
    if idx < 0:
        # 少数页面缺少 </body></html>（如 sdk-guide.html），此前一直靠浏览器容错渲染。
        # 这里顺手补齐：缺闭合标签会让所有依赖 </body> 的注入脚本静默失效。
        src = src.rstrip() + '\n</body>\n</html>\n'
        idx = src.rfind('</body>')
        repaired.append(rel)

    src = src[:idx] + '<!-- 全站共享页脚（兼站点地图） -->\n' + TAG + '\n' + src[idx:]
    open(p, 'w', encoding='utf-8', newline='').write(src)
    added.append(rel)

print('注入页脚: %d 个页面' % len(added))
for a in added:
    print('   + %s' % a.replace('\\', '/'))
if repaired:
    print('\n补齐缺失的 </body></html>: %s' % ', '.join(repaired))
if skipped:
    print('\n已存在、跳过: %s' % ', '.join(skipped))
if failed:
    print('\n失败:')
    for f, why in failed:
        print('   ! %s  (%s)' % (f, why))
