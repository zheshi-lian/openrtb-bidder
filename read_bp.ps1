$text = [System.IO.File]::ReadAllText('D:\训练数据\AI广告\openrtb-bidder\BP.md', [System.Text.Encoding]::UTF8)
$lines = $text -split "`r?`n"
Write-Host "Total lines:" $lines.Count
Write-Host "Headings:"
foreach($line in $lines){
    if($line -match '^#{1,6} '){
        Write-Host $line
    }
}