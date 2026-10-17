$bidJson = @{
  id = 'test-bid-001'
  imp = @(@{
    id='1';secure=1;bidfloor=500000;bidfloorcur='CNY';
    banner=@{w=320;h=50;format=@('image/jpeg')}
    mobile=@{make='iPhone';model='15';os='ios'; osv='17'}
    ext=@{publisher='testmedia.com';unit='au_test01'}
  })
  site=@{domain='testmedia.com';page='https://testmedia.com/page';cat=@('IAB1')}
  device=@{ua='Mozilla/5.0';ip='192.168.1.1';ifa='TEST-IFA-001';make='Apple';model='iPhone14,7';os='ios'; osv='17.0';w=390;h=844}
  at=2
} | ConvertTo-Json -Depth 5

$resp = Invoke-RestMethod -Uri 'http://localhost:8080/openrtb2/bid' -Method POST -Body $bidJson -ContentType 'application/json'

Write-Host "=== BID RESPONSE ==="
Write-Host "id: $($resp.id)"
Write-Host "cur: $($resp.cur)"
Write-Host "seatbid count: $($resp.seatbid.Count)"

if($resp.seatbid.Count -gt 0) {
  $bid = $resp.seatbid[0].bid[0]
  Write-Host ""
  Write-Host "=== BID DETAILS ==="
  Write-Host "bid.id: $($bid.id)"
  Write-Host "bid.impid: $($bid.impid)"
  Write-Host "bid.price: $($bid.price)"
  Write-Host "bid.adm: $($bid.adm.Substring(0, [Math]::Min(100, $bid.adm.Length)))..."
  Write-Host "bid.crid: $($bid.crid)"
  Write-Host "bid.cid: $($bid.cid)"
  Write-Host "bid.ext.cid: $($bid.ext.cid)"
  Write-Host "bid.ext.advertiser: $($bid.ext.advertiser)"
  Write-Host "bid.ext.intent_score: $($bid.ext.intent_score)"
  Write-Host "bid.ext.model_mul: $($bid.ext.model_mul)"
  Write-Host "bid.ext.pcvr: $($bid.ext.pcvr)"
}

Write-Host ""
Write-Host "=== WATERFALL ==="
$wf = $resp.ext.waterfall
Write-Host "participants: $($wf.participants -join ', ')"
Write-Host "winner: $($wf.winner)"
Write-Host "second_price_micros: $($wf.second_price_micros)"

Write-Host ""
Write-Host "=== FULL RESPONSE (truncated) ==="
$json = $resp | ConvertTo-Json -Depth 10
if($json.Length -gt 2000) { Write-Host $json.Substring(0, 2000) + "... (truncated)" } else { Write-Host $json }