import re
c = open('d:/训练数据/AI广告/openrtb-bidder/public/campaigns.html', encoding='utf-8').read()
# 找 POST /api/campaign 附近
for m in re.finditer(r"fetch\(['\"/api/campaign',\{[^}]{0,40}body:[^{]{0,10}\{[^}]{0,1500}\}", c, re.DOTALL):
    print('---'); print(m.group(0)[:1200])
print()
# 也找 fetch(POST, /api/campaign 的形式
for m in re.finditer(r"(POST|post)[^;\n]{0,60}/api/campaign[^{]{0,40}\{[^}]{0,1500}\}", c, re.DOTALL):
    print('---'); print(m.group(0)[:1200])