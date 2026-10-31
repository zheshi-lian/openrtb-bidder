$ErrorActionPreference = 'SilentlyContinue'
$files = @('campaigns.html','adv-media.html','ad_units.html','pub-review.html','pub-account.html','publisher_report.html','activity_admin.html','applink-activity.html','dsp.html','media-demo.html','advanced.html','reports.html','publisher.html','index.html','ecpm_demo.html','docs.html')
foreach ($f in $files) {
  $p = "d:/训练数据/dellai_$f"
  if (-not (Test-Path $p)) { continue }
  $html = Get-Content $p -Raw -Encoding UTF8
  Write-Host "--- $f ---"
  $pat1 = "fetch\(\s*['\"]/[^'\"]+['"`]"
  $pat2 = "['"`](/api/[^'`"\s]+)['"`]"
  foreach ($pat in @($pat1, $pat2)) {
    $m = [regex]::Matches($html, $pat)
    $m | ForEach-Object { $_.Value } | Sort-Object -Unique | ForEach-Object { Write-Host "  " $_ }
  }
}
