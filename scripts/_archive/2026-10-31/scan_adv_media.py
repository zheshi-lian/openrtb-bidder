import re
c = open('d:/训练数据/AI广告/openrtb-bidder/public/adv-media.html', encoding='utf-8').read()
# 找 campaign 和 creatives 的 POST body
patterns = [r"POST '/api/campaign'[^}]{0,500}", r"body:[^{]{0,40}\{[^}]{0,800}\}", r"fetch\('/api/campaign'[^{]{0,60}\{[^}]{0,800}\}"]
for p in patterns:
    for m in re.finditer(p, c, re.DOTALL):
        print('---MATCH---'); print(m.group(0)[:800])