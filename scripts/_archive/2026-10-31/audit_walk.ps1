$ErrorActionPreference = 'SilentlyContinue'
$ts = '819757'
$advU = "audit_adv_$ts@test.com"
$pubU = "audit_pub_$ts@test.com"
$advCode = 'ADV-NV4WQY'
$pubKey  = 'pub_d2d4ac85fc703ed7836142cf0d02988d'
$pubDomain = "audit-dom-$ts.example.com"
$h = @{'User-Agent'='Mozilla/5.0';'Accept'='application/json';'Content-Type'='application/json'}

function Call($uri, $method, $headers, $body) {
  if ($body) { return (Invoke-WebRequest $uri -Method $method -Headers $headers -Body $body -UseBasicParsing -TimeoutSec 20) }
  else { return (Invoke-WebRequest $uri -Method $method -Headers $headers -UseBasicParsing -TimeoutSec 20) }
}

Write-Host "===== ADV login ====="
$advLoginBody = "{`"username`":`"$advU`",`"password`":`"Audit123456`"}"
try {
  $r = Call 'https://dellai.xyz/api/account/login' POST $h $advLoginBody
  $advTok = ($r.Content | ConvertFrom-Json).token
  Write-Host ("ADV token len=" + $advTok.Length)
} catch { Write-Host ("ADV login fail: " + $_.Exception.Message); exit 1 }

$advH = $h + @{'Authorization'=('Bearer ' + $advTok)}

Write-Host ""
Write-Host "===== PUB signup (idempotent) ====="
$pubBody = "{`"domain`":`"$pubDomain`",`"email`":`"$pubU`",`"password`":`"Audit123456`",`"name`":`"AuditPub`",`"site_url`":`"https://$pubDomain`",`"contact`":`"$pubU`"}"
try {
  $r = Call 'https://dellai.xyz/api/publisher' POST $h $pubBody
  Write-Host $r.Content
} catch { Write-Host ("PUB signup fail: " + $_.Exception.Message) }

Write-Host ""
Write-Host "===== PUB login ====="
$pubLoginBody = "{`"username`":`"$pubU`",`"password`":`"Audit123456`"}"
$pubTok = $null
try {
  $r = Call 'https://dellai.xyz/api/account/login' POST $h $pubLoginBody
  $pubTok = ($r.Content | ConvertFrom-Json).token
  Write-Host ("PUB token len=" + $pubTok.Length)
} catch { Write-Host ("PUB login fail: " + $_.Exception.Message) }

$pubH = $h + @{'Authorization'=('Bearer ' + $pubTok)}

$state = @{
  ts = $ts
  advU = $advU
  advTok = $advTok
  advCode = $advCode
  pubU = $pubU
  pubTok = $pubTok
  pubKey = $pubKey
  pubDomain = $pubDomain
  pubCode = 'PUB-CHPRWC'
}
$state | ConvertTo-Json | Set-Content 'd:/训练数据/audit_state.json'
Write-Host ""
Write-Host "===== state saved ====="
Get-Content 'd:/训练数据/audit_state.json'
