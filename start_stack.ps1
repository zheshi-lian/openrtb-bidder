# ============================================================
#  zhuque ADX full-stack auto-start (idempotent, re-runnable)
#  Designed to run as Task Scheduler "ADX_Stack_AutoStart" under SYSTEM at boot.
#  - never relies on PATH: node / powershell use absolute paths
#  - starts MySQL267 / redisadx / Cloudflared(tunnel) + node server.js(8080) + media-server(8081)
#  - waits for MySQL port before launching node; health-checks; retry once
# ============================================================
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Definition
$NODE = 'C:\Program Files\nodejs\node.exe'
Set-Location $root
# 2026-11-12 单实例门禁：开机时 ADX_Stack_AutoStart / ADX_Watchdog / dellai8080svc
# 三条链路可能同时调本脚本，两个实例同时执行「按 PID 精确重启」会互杀。
$selfOthers = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match 'start_stack\.ps1' })
if ($selfOthers.Count -gt 0) { Write-Host '[start_stack] another instance already running, exit'; exit 0 }
# 重定向日志编码（2026-10-28）：5.1 的 Start-Process 重定向默认按 GBK 解码 node 的 UTF-8 输出，
# 结果 server_8080.err / media_8081.log 里中文全是乱码，真出故障时看不懂日志。显式指定 UTF-8。
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
# 显式声明生产环境：避免生产护栏（强口令/密钥必填/演示账号禁用）被旁路（见 security.js 启动自检）
# 语法约束（2026-10-28）：本机只有 PowerShell 5.1（无 pwsh），而计划任务调用的正是 powershell.exe 5.1。
#   「$env:X = if(...){}else{}」是 PowerShell 7 语法，5.1 解析即失败（Unexpected token '}'）→
#   开机任务 Last Result=1、整个栈拉不起来。以下统一改写为 5.1 兼容的 if (-not $env:X) { ... }。
if (-not $env:NODE_ENV) { $env:NODE_ENV = 'production' }

# ── 生产就绪环境变量（持久层 / 竞价热路径 / 外部 DSP）──
# Redis：启用后 /metrics backend 由 memory 切到 redis，热数据跨重启不丢；
#        若 redisadx 未起，cache.js 会安全降级为内存并持续重连，不会崩溃。
if (-not $env:REDIS_URL) { $env:REDIS_URL = 'redis://127.0.0.1:6379' }
# LLM 热路径：与 .env 的 LLM_LIVE_MATCH 保持一致（单一事实来源：=1 开，=0 关）。
# 开启后竞价相关性同步走真实 LLM 评分（带预算超时，回落启发式）；关闭后竞价走纯启发式评分，p99 最低。
if (-not $env:LLM_HOT_PATH) {
  $lm = (Get-Content -Encoding utf8 (Join-Path $root '.env') -ErrorAction SilentlyContinue | Where-Object { $_ -match '^LLM_LIVE_MATCH=' } | Select-Object -First 1)
  if ($lm -and ($lm -split '=', 2)[1].Trim() -eq '1') { $env:LLM_HOT_PATH = '1' } else { $env:LLM_HOT_PATH = '0' }
}
# 外部 DSP：开放 oceanengine/generic 真实需求方参与拍卖（真实出价/真实参拍）。
# Fix-04：此前这一开关被绑在 ENABLE_DEMO_ACCOUNTS 上且写法为「非生产才生效」→ 生产实际永远只跑自有 DSP 一家，
# 与首页"多 DSP 同场二价清算"的承诺不一致。现改为独立开关，默认值=原来的 ENABLE_DEMO_ACCOUNTS 取值以保持行为一致。
if (-not $env:ENABLE_EXTERNAL_DSP) { $env:ENABLE_EXTERNAL_DSP = '1' }
# 演示账号（demobrand/demomedia）：生产默认关闭；置 1 才会被开通，口令对齐 DEMO_PASSWORD。
# 2026-10-27 真实运营切换：演示账号种子默认关闭（模拟数据已全量清理；演示库存媒体=专用 demo.dellai.xyz 账号）
if (-not $env:ENABLE_DEMO_ACCOUNTS) { $env:ENABLE_DEMO_ACCOUNTS = '0' }
# 进程入口：node server.js 单进程监听 8080（原 cluster.js 多 worker 编排已移除，仓库内已无此文件；
#            多实例需求请改用 deploy/ecosystem.config.js 经 PM2 拉起）
if (-not $env:WORKERS) { $env:WORKERS = '4' }
# 反向代理跳数：部署在 nginx/CDN 后面时必须设为 1（或实际跳数），
# 否则竞价链路取到的全是网关那一个 IP，全站用户被算成同一个 IP 触发频控 → 上线即全量拦截。
# 直连部署（无代理）保持 0，避免任何人伪造 X-Forwarded-For 绕过频控。
if (-not $env:TRUST_PROXY_HOPS) { $env:TRUST_PROXY_HOPS = '1' }
# 监听端口：server.js 默认 8080；显式声明避免歧义（WORKERS 仅对 PM2 多实例生效，单进程忽略）
if (-not $env:PORT) { $env:PORT = '8080' }
# 告警外发（可选）：优先用已注入的环境变量；否则从 .env 读取（与 server.js 内的 .env 加载器共用 ALERT_WEBHOOK 单一事实来源）。
# 注意：此前这里默认置为 ''，会覆盖 server.js 的 .env 加载器，导致飞书/企微告警在生产始终不生效；现改为从 .env 读取。
if (-not $env:ALERT_WEBHOOK) {
  $aw = (Get-Content -Encoding utf8 (Join-Path $root '.env') -ErrorAction SilentlyContinue | Where-Object { $_ -match '^ALERT_WEBHOOK=' } | Select-Object -First 1)
  if ($aw) { $env:ALERT_WEBHOOK = ($aw -split '=', 2)[1].Trim() } else { $env:ALERT_WEBHOOK = '' }
}

# ── 生产凭据注入（2026-10-28）──
# 此前 RW_SECRET 走 .rtb_secret 文件、DB 走代码内默认凭据（test/test@fftime），
# security.js 启动自检会告警「生产环境凭据未用环境变量注入」。
# 关键约束：RW_SECRET 必须与 .rtb_secret 现值完全一致 —— 它用于 HMAC 签名与账号密钥派生，
# 一旦变化，已签发的 token / 已加密的备用码会全部失效（用户被锁在门外）。故从文件读出原值后注入。
if (-not $env:RW_SECRET) {
  $secPath = Join-Path $root '.rtb_secret'
  if (Test-Path $secPath) {
    try {
      $sec = Get-Content -Raw -Encoding utf8 $secPath | ConvertFrom-Json
      if ($sec.RW_SECRET) { $env:RW_SECRET = [string]$sec.RW_SECRET }
    } catch { Write-Host '  [warn] .rtb_secret 解析失败，RW_SECRET 仍回退文件读取' }
  }
}
# DB 凭据：环境变量优先，其次 .env；均未配置则保持原行为（不强行覆盖，避免连不上库）
foreach ($k in @('DB_HOST','DB_PORT','DB_NAME','DB_USER','DB_PASSWORD')) {
  $cur = Get-Item ('Env:' + $k) -ErrorAction SilentlyContinue
  if (-not $cur) {
    $line = Get-Content -Encoding utf8 (Join-Path $root '.env') -ErrorAction SilentlyContinue |
            Where-Object { $_ -match ('^' + $k + '=') } | Select-Object -First 1
    if ($line) { Set-Item ('Env:' + $k) (($line -split '=', 2)[1].Trim()) }
  }
}

# ── 在线神经模型（ESMM pCTR/pCVR）──
# 默认指向「公开集预训练 → 真实日志微调」产物：provenance=real-db-reallog。
# 基线对比：微调前 AUC(CTR)=0.428（低于随机）、ECE=0.156；微调+校准后 AUC=0.859 / ECE=0.004。
# 该权重仅供 per-campaign LR 的冷启动先验，关闭时完全回落 LR，不影响链路可用性。
if (-not $env:NEURAL_ENGINE) { $env:NEURAL_ENGINE = '1' }
# ── 模型漂移巡检：每日 04:10 用影子流量回放（真实标签）跑一次，
#    AUC 低于门槛或在线/离线出现 skew 时走 raiseAlert（落库 + ALERT_WEBHOOK 机器人 + SSE）。
if (-not $env:SHADOW_DRIFT) { $env:SHADOW_DRIFT = '1' }
# 基准样本：【平台自有真实回流】留出集（data/reallog_real.csv 末 1000 行），不再是公开样本集
if (-not $env:SHADOW_FILE) { $env:SHADOW_FILE = 'data/reallog_v6.csv' }
if (-not $env:SHADOW_OFFSET) { $env:SHADOW_OFFSET = '24000' }
if (-not $env:SHADOW_LIMIT) { $env:SHADOW_LIMIT = '500' }
if (-not $env:SHADOW_GATE_AUC) { $env:SHADOW_GATE_AUC = '0.65' }

# 注意：这里用【相对路径】而不是绝对路径。start_stack.ps1 是 UTF-8 无 BOM，PowerShell 按 GBK 读取时
# 绝对路径里的中文目录（训练数据/AI广告）会被拆成乱码 → ENOENT。相对路径不含中文，规避该问题。
# 唯一生产模型：models/production.esmm.json。
# v2 特征空间（行业/目标/渠道/创意 + 广告位 + 操作系统），留出集 AUC(CTR)=0.7574 / CVR=0.6164，
# 校准后 ECE=0.0256。对照组 models/v1_control.esmm.json（4 维）在同样数据上只有 0.7143。
# 换模型只需改这一处，并同步重生成 models/production.eval.json 作为漂移巡检基线。
if (-not $env:NEURAL_MODEL) { $env:NEURAL_MODEL = 'models/production.esmm.json' }

function Ensure-Service($name) {
  try {
    $s = Get-Service -Name $name -ErrorAction SilentlyContinue
    if (-not $s) { Write-Host "  [skip] service not found: $name"; return }
    if ($s.Status -eq 'Running') { Write-Host "  [ok] $name already running"; return }
    Write-Host "  [start] $name ..."
    Start-Service -Name $name -ErrorAction Stop
    Start-Sleep -Seconds 3
    Write-Host "    -> $((Get-Service -Name $name).Status)"
  } catch { Write-Host "  [warn] start $name failed: $_" }
}

function Wait-Port($port, $secs = 40) {
  for ($i = 0; $i -lt $secs; $i++) {
    try { $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue; if ($c) { return $true } } catch {}
    Start-Sleep -Seconds 1
  }
  return $false
}

function Start-Node($label, $script, $port, $workdir, $bindAll = $false) {
  $up = $false
  try { $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue; if ($c) { $up = $true } } catch {}
  if ($up) { Write-Host "  [ok] $label already listening on :$port, skip"; return }
  # 进程兜底判重（2026-10-28）：node 可能仍在初始化（端口尚未 Listen），此时 health-check 的重试会
  # 再拉一个实例 → 第二个必然 EADDRINUSE 退出，并在 .err 留下误导性报错。这里按命令行特征判重。
  # 用「分隔符/行首 + 脚本文件名 + 分隔符或行尾」精确匹配，避免 server.js 误匹配 appServer.js。
  $leaf = [regex]::Escape((Split-Path $script -Leaf))
  $dup = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
           Where-Object { $_.CommandLine -and ($_.CommandLine -match ('(^|[\s\\/])' + $leaf + '(\s|$)')) })
  if ($dup.Count -gt 0) { Write-Host "  [ok] $label already running (PID=$($dup[0].ProcessId), 可能仍在初始化), skip"; return }
  Write-Host "  [start] $label -> $script on :$port"
  try {
    $safe = $label -replace '[^a-z0-9]', '_'
    $log = Join-Path $root ($safe + '.log')
    $err = Join-Path $root ($safe + '.err')
    # 轮转保留上一次的日志（2026-10-28）：此前直接 Clear-Content，崩溃证据在下次启动时被清空，
    # 导致"服务反复重启却查不到原因"。改为重命名归档，并只保留最近 3 份避免堆积。
    # 2026-11-06 修：日志轮转的失败绝不允许阻止服务启动。
    #   PowerShell 5.1 里 Get-ChildItem 无匹配时会输出 $null，@() 会把它包成一个
    #   「长度 1 的数组」→ Remove-Item 收到空路径报 missing path operand → 异常中断
    #   整个 Start-Node 的 try 块 → Start-Process 从未执行，只能靠看门狗兜底（已实测复现）。
    #   两道防线：① 过滤空值 ② 轮转单独 try/catch，任何异常都只告警、继续拉服务。
    try {
      foreach ($f in @($log, $err)) {
        if (Test-Path $f) {
          Move-Item $f ($f + '.' + (Get-Date -Format 'yyyyMMdd_HHmmss') + '.bak') -Force -ErrorAction SilentlyContinue
          $bak = @(Get-ChildItem ($f + '.*.bak') -ErrorAction SilentlyContinue | Where-Object { $_ })
          $old = @($bak | Sort-Object LastWriteTime -Descending | Select-Object -Skip 3 | Where-Object { $_ })
          # 不走管道 Remove-Item：5.1 在管道里偶发把 Path 绑成空串（missing path operand）。
          # 显式取 FullName 并用 -LiteralPath，路径一定非空。
          foreach ($item in $old) {
            if ($item -and $item.FullName) { Remove-Item -LiteralPath $item.FullName -Force -ErrorAction SilentlyContinue }
          }
        }
      }
    } catch { Write-Host "    [warn] log rotate skipped: $_" }
    # 2026-12-05：本机 NODE_OPTIONS 里预载了 freebuff-desktop/node-loopback.cjs，它把任何 node 的
    # listen(port, '0.0.0.0') 改写成 127.0.0.1（实测 address() 直接返回 127.0.0.1），于是 8080
    # 只对本机可见、局域网设备打不开控制台。只有需要对外的主服务($bindAll)启动前清掉该预载，
    # 启动后立即还原，8081/8442 保持原样。
    $savedNodeOptions = $env:NODE_OPTIONS
    if ($bindAll) { $env:NODE_OPTIONS = '' }
    try {
      $p = Start-Process -FilePath $NODE -ArgumentList $script -WorkingDirectory $workdir `
           -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $err -PassThru
    } finally { $env:NODE_OPTIONS = $savedNodeOptions }
    Write-Host "    -> PID=$($p.Id)  log=$log"
  } catch { Write-Host "    [fail] $label start failed: $_" }
}

# 1) base storage + tunnel (Windows services, auto-start; idempotent fallback here)
Write-Host '=== 1) base services / tunnel ==='
Ensure-Service 'MySQL267'
Ensure-Service 'redisadx'
Ensure-Service 'Cloudflared'

# 2) wait for MySQL port so node does not start too early
Write-Host '=== 2) wait MySQL(3306) ==='
if (Wait-Port 3306) { Write-Host '  [ok] 3306 ready' } else { Write-Host '  [warn] 3306 not ready, still trying (node will reconnect)' }

# 2.5) pre-flight 语法自检：任何语法错误都会导致 node 进程瞬间崩溃（端口起不来 → 登录不了），
#       且错误只写在 *.err 里很难发现。启动前先 node --check，出错就把明确错误写到 start_error.log 并跳过该服务，
#       避免「主服务崩了却看不出原因」。
function PreFlight-Check($label, $script) {
  try {
    $r = Start-Process -FilePath $NODE -ArgumentList ('--check', $script) -WindowStyle Hidden -Wait -PassThru `
         -RedirectStandardError (Join-Path $root ($label + '.preflight'))
    if ($r.ExitCode -ne 0) {
      $err = Get-Content -Encoding utf8 (Join-Path $root ($label + '.preflight')) -ErrorAction SilentlyContinue | Out-String
      $msg = "[preflight] $label ($script) 语法检查未通过，跳过启动：`n$err"
      Write-Host "  [FAIL] $label syntax error, see start_error.log"
      Add-Content -Encoding utf8 (Join-Path $root 'start_error.log') ($msg + "`n" + ('=' * 60))
      return $false
    }
    Write-Host "  [ok] $label syntax check passed"
    return $true
  } catch { Write-Host "  [warn] $label preflight skipped: $_"; return $true }
}

# 2.6) 静态资源版本戳（2026-10-31）：public 下的 js/css 以 ?v=<md5> 引用并设 immutable 一年，
#      改了文件却忘了刷 v=，老访客会继续跑旧脚本（track.js 的 UTM 采集就曾因此对回访用户不生效）。
#      每次启动重刷一次哈希，幂等；失败不影响服务启动。
Write-Host '=== 2.6) bump static asset versions ==='
try {
  $bump = Start-Process -FilePath $NODE -ArgumentList 'public/_bump_versions.js' -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru `
          -RedirectStandardOutput (Join-Path $root '_bump.log') -RedirectStandardError (Join-Path $root '_bump.err')
  if ($bump.ExitCode -eq 0) { Write-Host ('  [ok] ' + ((Get-Content -Encoding utf8 (Join-Path $root '_bump.log') -ErrorAction SilentlyContinue | Out-String).Trim())) }
  else { Write-Host '  [warn] asset version bump failed, see _bump.err' }
} catch { Write-Host "  [warn] asset version bump skipped: $_" }

# 2.7) 源码指纹 / 开机强制切到最新版本（2026-11-12）
# 根因：本脚本原本纯幂等（端口在听就 skip），watchdog 也只探活、不比对源码。
#   → 改了 .js 之后进程仍加载旧模块；开机时若有残留旧进程或被别的 supervisor 抢先拉起，
#     本脚本看到端口已监听就 skip，运行时表现为「切回旧模块」。
# 修复：每次调用都算一次源码指纹，与上次成功启动记录比对；不一致就按 8080 的 OwningProcess
#   精确杀掉旧进程（绝不按进程名杀，避免误伤 8081 media / 8442 sites），再用完整 env 重启。
# 边界：只在【本脚本被调用时】判定（开机 / watchdog 重拉 / 手动运行），不在服务运行期自动重启，
#   避免改代码瞬间打断线上竞价请求。
function Get-SourceState {
  $files = @(Get-ChildItem -Path $root -Filter '*.js' -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object {
      $p = $_.FullName
      ($p -notmatch '\\(node_modules|public|sites|_archive|\.git)\\') -and
      # 根目录 _ 开头的临时/补丁/调试草稿（_patch_r7.js 等）不是 server 模块，排除出启动指纹，
      # 否则改一下草稿就触发一次多余的强制重启；它们本就未被 server.js require。
      ($_.Name -notmatch '^_|改前备份|backup|^tmp_|_tmp_') -and
      ($p -notmatch '\\scripts\\_archive\\')
    } | Sort-Object FullName)
  $sb = New-Object System.Text.StringBuilder
  $newest = [datetime]'1970-01-01'
  foreach ($f in $files) {
    [void]$sb.AppendLine($f.FullName.Substring($root.Length) + '|' + $f.Length + '|' + $f.LastWriteTimeUtc.Ticks)
    if ($f.LastWriteTime -gt $newest) { $newest = $f.LastWriteTime }
  }
  # 权重 / 启动配置同样改变运行时行为，显式纳入指纹
  foreach ($extra in @('models\production.esmm.json', '.env', 'start_stack.ps1')) {
    $ep = Join-Path $root $extra
    if (Test-Path $ep) {
      $ei = Get-Item $ep
      [void]$sb.AppendLine($extra + '|' + $ei.Length + '|' + $ei.LastWriteTimeUtc.Ticks)
      if ($ei.LastWriteTime -gt $newest) { $newest = $ei.LastWriteTime }
    }
  }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
  $md5 = [System.Security.Cryptography.MD5]::Create()
  try { $fp = -join ($md5.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) }
  finally { $md5.Dispose() }
  return @{ fingerprint = $fp; newest = $newest; count = $files.Count }
}
function Ensure-FreshServer {
  $st = Get-SourceState
  $statePath = Join-Path $root 'runtime\build_state.json'
  $saved = $null
  if (Test-Path $statePath) {
    try { $saved = Get-Content -Raw -Encoding utf8 $statePath | ConvertFrom-Json } catch { $saved = $null }
  }
  $ln = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $ln) {
    Write-Host ('  [fresh] 8080 not listening, will start. fingerprint=' + $st.fingerprint.Substring(0, 8))
    return $st
  }
  $reason = ''
  if (-not $saved) { $reason = 'no previous build_state' }
  elseif ($saved.fingerprint -ne $st.fingerprint) { $reason = 'source fingerprint changed' }
  else {
    $proc = Get-Process -Id $ln.OwningProcess -ErrorAction SilentlyContinue
    if ($proc -and ($st.newest -gt $proc.StartTime)) { $reason = 'process started before newest source mtime' }
  }
  if (-not $reason) {
    Write-Host ('  [fresh] already latest, skip. fingerprint=' + $st.fingerprint.Substring(0, 8))
    return $st
  }
  $owner = $ln.OwningProcess
  $ci = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $owner) -ErrorAction SilentlyContinue
  # 只杀「确实是 server.js 的 node」：8081 media / 8442 sites 绝不误伤
  if ($ci -and $ci.Name -eq 'node.exe' -and $ci.CommandLine -match '(^|[\s\\/])server\.js(\s|$)') {
    Write-Host ('  [fresh] ' + $reason + ' -> restart PID=' + $owner + ' with latest source')
    Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
  } else {
    Write-Host ('  [fresh] ' + $reason + ' but listener PID=' + $owner + ' is not server.js, skip kill')
  }
  return $st
}
Write-Host '=== 2.7) source freshness (boot -> latest code) ==='
$sourceState = Ensure-FreshServer

# 3) launch node services
Write-Host '=== 3) launch ADX node services ==='
$mainOk = PreFlight-Check 'server_8080' 'server.js'
$mediaOk = PreFlight-Check 'media_8081' (Join-Path 'sdk/media-server' 'appServer.js')
# 主服务固定 8080；媒体服务必须显式置 PORT=8081，否则会继承下方全局 $env:PORT=8080
# 抢占 8080，导致主服务 EADDRINUSE，且看门狗因「8080 在听」误判存活、永不重拉主服务。
$env:PORT = '8080'
if ($mainOk) { Start-Node 'server_8080' 'server.js' 8080 $root $true }
else { Write-Host '  [skip] server_8080 因语法错误未启动' }
$env:PORT = '8081'
if ($mediaOk) { Start-Node 'media_8081' 'sdk/media-server/appServer.js' 8081 $root }
else { Write-Host '  [skip] media_8081 因语法错误未启动' }

# 3.5) 启动外层看门狗（常驻后台，兜底 server.js 主进程崩溃；脚本内含重复实例去重）
try {
  $wd = Join-Path $root 'scripts\watchdog.ps1'
  if (Test-Path $wd) {
    Start-Process -FilePath 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' `
      -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$wd`"" -WindowStyle Hidden -ErrorAction Stop
    Write-Host '  [ok] watchdog launched'
  }
} catch { Write-Host "  [warn] watchdog launch failed: $_" }

# 3.6) Sites 子应用（R6 2026-10-30）：8442，独立 Next 15.5 子应用（sites/ 目录，自带 node_modules）。
#      幂等：已监听则跳过；未装依赖则明确 skip（不挡主链路）。环境：next start 无需 TRUST_PROXY_HOPS
#      （子应用直连，不走竞价频控链路），NEXT_TELEMETRY_DISABLED 关闭遥测。
$ok8442 = $false
try { if (Get-NetTCPConnection -LocalPort 8442 -State Listen -ErrorAction SilentlyContinue) { $ok8442 = $true } } catch {}
if ($ok8442) {
  Write-Host '  [ok] sites(8442) already listening'
} else {
  $sitesDir = Join-Path $root 'sites'
  if (Test-Path (Join-Path $sitesDir 'node_modules\next\dist\bin\next')) {
    $env:NEXT_TELEMETRY_DISABLED = '1'
    Start-Process -FilePath $NODE -ArgumentList 'node_modules\next\dist\bin\next','start','-p','8442' `
      -WorkingDirectory $sitesDir -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $root 'sites_8442_out.log') `
      -RedirectStandardError (Join-Path $root 'sites_8442_err.log')
    Write-Host '  [ok] sites(8442) launching'
  } else {
    Write-Host '  [skip] sites 子应用未安装依赖（sites/node_modules 缺失，cd sites && npm install）'
  }
}

# 3.5) SEO monthly content: let the script decide (it exits in ~0s when this month is complete)
Write-Host '=== 3.5) seo_monthly (monthly static fortune) ==='
try {
  $nodeExe = (Get-Command node -ErrorAction Stop).Source
  Start-Process -FilePath $nodeExe -ArgumentList 'seo_monthly.js','--if-stale' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'monthly_refresh.log') -RedirectStandardError (Join-Path $root 'monthly_refresh.err')
  Write-Host '  [start] seo_monthly.js --if-stale (log: monthly_refresh.log)'
} catch { Write-Host ('  [warn] seo_monthly step skipped: ' + $_) }

# 4) health check (retry 8080 once)
Write-Host '=== 4) health check ==='
$ok8080 = $false
for ($attempt = 1; $attempt -le 2; $attempt++) {
  for ($i = 0; $i -lt 20; $i++) {
    try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/health' -TimeoutSec 2; if ($r.ok) { $ok8080 = $true; break } } catch {}
    Start-Sleep -Seconds 1
  }
  if ($ok8080) { break }
  Write-Host '  [retry] 8080 not ready, re-launch...'
  Start-Node 'server_8080' 'server.js' 8080 $root $true
}
Write-Host ('  8080(main) healthy: ' + $ok8080)
# 记录本次成功启动的源码指纹，供下次开机 / watchdog 重拉时比对。
# 只在 health 通过后才写：启动失败绝不留下「已是最新」的假记录。
if ($ok8080 -and $sourceState) {
  try {
    $runtimeDir = Join-Path $root 'runtime'
    if (-not (Test-Path $runtimeDir)) { New-Item -ItemType Directory -Path $runtimeDir -Force -ErrorAction SilentlyContinue | Out-Null }
    $stateObj = @{
      fingerprint    = $sourceState.fingerprint
      started_at     = (Get-Date -Format 'o')
      source_newest  = $sourceState.newest.ToString('o')
      source_files   = $sourceState.count
      note           = 'written by start_stack.ps1; compared on every boot to force-restart stale server.js'
    }
    ($stateObj | ConvertTo-Json) | Set-Content -Encoding utf8 (Join-Path $runtimeDir 'build_state.json')
    Write-Host ('  [fresh] build_state recorded ' + $sourceState.fingerprint.Substring(0, 8))
  } catch { Write-Host ('  [warn] build_state write failed: ' + $_) }
}
$ok8081 = $false
try { Invoke-RestMethod -Uri 'http://127.0.0.1:8081/api/selftest' -TimeoutSec 3 | Out-Null; $ok8081 = $true } catch {}
Write-Host ('  8081(media) reachable: ' + $ok8081)
Write-Host '=== DONE ==='
