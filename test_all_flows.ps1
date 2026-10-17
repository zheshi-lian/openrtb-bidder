$advToken = 'eyJ1IjoidGVzdF9hZHZfMDEiLCJ0IjoiYWR2ZXJ0aXNlciIsInMiOiJUZXN0QWR2ZXJ0aXNlckNvcnAiLCJyIjoiIiwiZXhwIjoxNzkxODg1NTkyMTczfQ.AlCP41OvkmaVkbaH6skM8b-G_W5Gqyp5vACVWRFI4dw'
$pubToken = 'eyJ1IjoidGVzdEB0ZXN0bWVkaWEuY29tIiwidCI6InB1Ymxpc2hlciIsInMiOiJ0ZXN0bWVkaWEuY29tIiwiciI6IiIsImV4cCI6MTc5MTg4NTU5OTY2NH0.34KCNc7Dwb-rloog7YvUtQi3SAaVZCgT1iGo95pTq0E'
$advH = @{Authorization="Bearer $advToken"}
$pubH = @{Authorization="Bearer $pubToken"}

Write-Host '=== ADVERTISER FLOW TEST ==='
$endpoints = @('api/advertiser/me','api/advertiser/profile','api/advertiser/settlement','api/advertiser/performance','api/advertiser/cohort','api/advertiser/retarget-pool','api/advertiser/audience','api/advertiser/compliance','api/advertiser/payment/status','api/advertiser/settings','api/campaigns','api/campaigns/review','api/mmp/config','api/audience/overview')
foreach($ep in $endpoints) {
  try {
    $r = Invoke-RestMethod -Uri "http://localhost:8080/$ep" -Headers $advH
    Write-Host "[OK] /$ep"
  } catch {
    Write-Host "[FAIL] /$ep - $($_.Exception.Message)"
  }
}

Write-Host '=== PUBLISHER FLOW TEST ==='
$pubEnds = @('api/publisher/report','api/publisher/payment','api/publisher/key','api/publisher/creatives')
foreach($ep in $pubEnds) {
  try {
    $r = Invoke-RestMethod -Uri "http://localhost:8080/$ep" -Headers $pubH
    Write-Host "[OK] /$ep"
  } catch {
    Write-Host "[FAIL] /$ep - $($_.Exception.Message)"
  }
}

Write-Host '=== BIDDING FLOW TEST ==='
$bidJson = @{
  id = 'test-bid-001'
  imp = @(@{id='1';secure=1;bidfloor=500000;bidfloorcur='CNY';
    banner=@{w=320;h=50;format=@('image/jpeg')};
    mobile=@{make='iPhone';model='15';os='ios'; osv='17'};
    ext=@{publisher='testmedia.com';unit='au_test01'}
  })
  site=@{domain='testmedia.com';page='https://testmedia.com/page';cat=@('IAB1')}
  device=@{ua='Mozilla/5.0';ip='192.168.1.1';ifa='TEST-IFA-001';make='Apple';model='iPhone14,7';os='ios'; osv='17.0';w=390;h=844}
  at=2
} | ConvertTo-Json -Depth 5
try {
  $bidResp = Invoke-RestMethod -Uri 'http://localhost:8080/openrtb2/bid' -Method POST -Body $bidJson -ContentType 'application/json'
  Write-Host "[OK] /openrtb2/bid => seatbid count: $($bidResp.seatbid.Count)"
  if($bidResp.seatbid.Count -gt 0) {
    $bid = $bidResp.seatbid[0].bid[0]
    Write-Host "  - bidid: $($bid.bidid)"
    Write-Host "  - price: $($bid.price) $($bid.cur)"
    Write-Host "  - adid: $($bid.adid)"
    Write-Host "  - cid: $($bid.cid)"
  }
} catch {
  Write-Host "[FAIL] /openrtb2/bid - $($_.Exception.Message)"
}

Write-Host '=== ADMIN FLOW TEST (public endpoints) ==='
$pubAdminEnds = @('api/demo/accounts','api/dsp/active','api/demand/status','api/ecpm/catalog','api/ecpm/evals','api/bid/winrate','api/bid/throttle','api/anticheat/stats','api/anticheat/config','api/brand-safety/report','api/ml/snapshot','api/ml/drift','api/ml/health','api/ml/models')
foreach($ep in $pubAdminEnds) {
  try {
    $r = Invoke-RestMethod -Uri "http://localhost:8080/$ep"
    Write-Host "[OK] /$ep"
  } catch {
    Write-Host "[FAIL] /$ep - $($_.Exception.Message)"
  }
}