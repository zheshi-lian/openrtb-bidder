# -*- coding: utf-8 -*-
r"""
修复 server.js 的结构性缺陷（2026-10-18 走查 P0-1）：
  10556 打开的 gen-ab 路由处理器直到 10690 才闭合，把 10560-10636 的顶层代码
  （/api/smb-event/*、/api/voc/*、static_compress、/landing、/sdk-files、首页路由、
   express.static('public')、init().then(listen)）整段吞进了 handler 体内；
  10691 还有第二处 app.listen，与 init 里的 listen 冲突（EADDRINUSE）。

修复方式：
  - gen-ab 整段（10556-10559 开头 + 10637-10690 实现）移出到 routes_creative_auto.js
  - 10560-10636 回到顶层
  - 删除 10691-10702 的第二处 listen（日志与调优参数合并进 init 回调）
  - 在 /api/creative-auto 前缀后挂 routes_creative_auto

用法： python fix_server_structure.py          # dry-run
       python fix_server_structure.py --apply  # 写入
"""
import io, os, sys

ROOT = r'd:\训练数据\AI广告\openrtb-bidder'
P = os.path.join(ROOT, 'server.js')
APPLY = '--apply' in sys.argv

lines = io.open(P, encoding='utf-8', errors='replace').read().split('\n')


def L(n):
    return lines[n - 1]


# ---------- 断言（防止行号漂移后误删） ----------
checks = [
    (10554, "app.use('/api/creative-auto'"),
    (10556, "gen-ab"),
    (10636, "});"),
    (10637, "const formats"),
    (10690, "});"),
    (10691, "app.listen"),
    (10702, "});"),
    (10703, "优雅退出"),
]
for n, kw in checks:
    ok = kw in L(n)
    print('%-6s line %-6d expect %-34s | %s' % ('OK' if ok else 'FAIL', n, kw, L(n).strip()[:70]))
    if not ok:
        print('!! 断言失败，停止（行号可能已变，请重新核对）')
        sys.exit(1)

REGISTER = [
    '',
    '// ===== 创意自动化（AI Creative Studio）与 A/B 闭环 =====',
    "// 外置到 routes_creative_auto.js：此前这些路由直接写在 server.js 里，曾因一个路由处理器未闭合，",
    "// 把后面的顶层代码（含 express.static 与 app.listen）吞进 handler 体内，造成“重启即整站 404”。",
    "// 收敛成一行挂载，避免再次踩同一个坑。前缀鉴权在上面一行（admin + advertiser）。",
    "require('./routes_creative_auto')({ app, pool, security, creativeAuto, creativeAb, path, fs, crypto });",
]

# init 回调里更完整的启动日志（合并被删的第二处 listen 的日志内容）
OLD_LOG = "    console.log(`[platform v2] http://0.0.0.0:${LISTEN_PORT} | SSP /ssp/bid | DSP /openrtb2/bid | 控制台 /campaigns.html`);"
NEW_LOG = ("    console.log(`[platform v2] http://0.0.0.0:${LISTEN_PORT} | SSP /ssp/bid | DSP /openrtb2/bid | "
           "控制台 /campaigns.html | 媒体报表 /publisher_report.html | 意图 /api/intent-match\\n"
           "  ${process.env.MODE === 'worker' ? '（worker#' + (process.env.WORKER_INDEX || '?') + '）' : ''}"
           "意图Agent LLM: ${llm.ENABLED ? `已接入(${llm.PROVIDER.keyEnv}/${llm.MODEL}, 热路径匹配=${process.env.LLM_HOT_PATH === '1' ? '开' : '关'})` : '未配置Key(启发式回落, 复制.env.example为.env填入Key启用)'}`);")

new = lines[:10554] + REGISTER + lines[10559:10636] + lines[10702:]
txt = '\n'.join(new)
if OLD_LOG in txt:
    txt = txt.replace(OLD_LOG, NEW_LOG)
    print('OK  启动日志已合并为完整版')
else:
    print('WARN 未找到原启动日志行，跳过日志合并')

print('--- 变更摘要 ---')
print('保留 1..10554（含 /api/creative-auto 前缀）')
print('+ 插入 %d 行挂载代码' % len(REGISTER))
print('保留 10560..10636（smb-event / voc / static / 首页 / express.static / init+listen）→ 回到顶层')
print('- 删除 10637..10690（gen-ab 实现，已移入 routes_creative_auto.js）')
print('- 删除 10691..10702（重复 app.listen，会与 init 里的 listen 抢端口）')
print('保留 10703..末（优雅退出 / 兜底 / BudgetTuner 调度）')

if APPLY:
    io.open(P, 'w', encoding='utf-8', newline='\n').write(txt)
    print('APPLIED ->', P)
else:
    print('DRY-RUN：未写入。加 --apply 执行。')
