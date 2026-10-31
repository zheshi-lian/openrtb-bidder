$ErrorActionPreference = 'Stop'
$root = 'd:\训练数据'
$dst  = 'd:\训练数据\AI广告\openrtb-bidder\scripts\_archive\2026-10-31'
New-Item -ItemType Directory -Force -Path $dst | Out-Null

# 凭据文件留在原地（任务4单独处理）
$secretKeep = @('_admintoken.txt','_advtoken.txt','_devtoken.txt','_trackkey.txt',
                '_adminlogin.json','_advlogin.json','_devlogin.json')

$extPatterns = @('*.py','*.log','*.out','*.err','*.txt','*.ps1','*.html','*.tsbuildinfo')
$extraNames  = @('0','$null','命令','触发',"console.log('STATUS'",'_tmp_aplink_bp.pptx','result.txt',
                 'campaign_body.json','_unit1.json','_unit2.json','_unit3.json','_tkapp.json',
                 '_adv_creatives.json','audit_results.json','audit_state.json','audit_v2_results.json',
                 'AppLink_backend_review_route.js')

$files = Get-ChildItem -LiteralPath $root -File -Force | Where-Object {
  $n = $_.Name
  if ($secretKeep -contains $n) { return $false }
  foreach ($p in $extPatterns) { if ($n -like $p) { return $true } }
  if ($extraNames -contains $n) { return $true }
  return $false
}

$man = @()
$moved = 0
foreach ($f in $files) {
  $target = Join-Path $dst $f.Name
  if (Test-Path -LiteralPath $target) { $target = Join-Path $dst ($f.BaseName + '_dup' + $f.Extension) }
  Move-Item -LiteralPath $f.FullName -Destination $target -Force
  $man += ("{0}`t{1}" -f $f.Name, $f.FullName)
  $moved++
}
$man | Set-Content -LiteralPath (Join-Path $dst '_manifest.txt') -Encoding UTF8
"MOVED=$moved"
"REMAIN_ROOT_FILES=" + (Get-ChildItem -LiteralPath $root -File -Force).Count
