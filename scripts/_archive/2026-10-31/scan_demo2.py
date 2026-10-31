import re
c = open('d:/训练数据/AI广告/openrtb-bidder/public/media-demo.html', encoding='utf-8').read()
# 找 6 种形态的定义
for m in re.finditer(r"(adm_type|形态|激励视频|Banner|插屏|开屏|插页|贴片|render\w*\s*[:(])", c):
    s = m.start()
    print(str(m.group(1))[:60])