# ParkNet - Bariyer / IO output diagnostik (kamera rolesini bulmak icin)
# Kullanim:  .\bariyer-test.ps1
#            .\bariyer-test.ps1 -Ip 192.168.5.16 -User admin -Port 80
# Multimetreyi SUREKLILIK (beep) modunda role NO-COM uclarina bagla, scripti calistir.

param(
  [string]$Ip   = "192.168.5.16",
  [int]   $Port = 80,
  [string]$User = "admin",
  [string]$Pass
)
if (-not $Pass) { $Pass = Read-Host "Kamera sifresi ($User@$Ip)" }

$base = "http://{0}:{1}" -f $Ip, $Port
$cred = "{0}:{1}" -f $User, $Pass
$ns   = 'http://www.hikvision.com/ver20/XMLSchema'

# XML govdelerini BOM'suz temp dosyaya yaz (curl --data-binary @file ile gonderilir)
$hi = Join-Path $env:TEMP "pn_io_high.xml"
$lo = Join-Path $env:TEMP "pn_io_low.xml"
[System.IO.File]::WriteAllText($hi, "<IOPortData version=`"2.0`" xmlns=`"$ns`"><outputState>high</outputState></IOPortData>")
[System.IO.File]::WriteAllText($lo, "<IOPortData version=`"2.0`" xmlns=`"$ns`"><outputState>low</outputState></IOPortData>")

Write-Host "==== 1) AUTH testi (deviceInfo) ====" -ForegroundColor Cyan
curl.exe -s -m 8 --digest -u $cred "$base/ISAPI/System/deviceInfo" -w "`n[HTTP %{http_code}]`n"
Write-Host "  200 = auth OK | 401 = sifre yanlis / hesap kilitli | hata = IP/port yanlis" -ForegroundColor DarkGray

Write-Host "`n==== 2) Output (role) listesi ====" -ForegroundColor Cyan
curl.exe -s -m 8 --digest -u $cred "$base/ISAPI/System/IO/outputs" -w "`n[HTTP %{http_code}]`n"
Write-Host "  Bos/yoksa: bu kamerada alarm cikisi YOK -> bariyer NVR/ayri IO modulunden surulur" -ForegroundColor DarkGray

Write-Host "`n==== 3) Kanal kanal test (multimetre SUREKLILIK modunda, NO-COM) ====" -ForegroundColor Cyan
Write-Host "  Her kanalda HIGH gonderilir; multimetrede BIP DEGISIMI olan kanal = dogru kanal" -ForegroundColor DarkGray
foreach ($id in 0,1,2,3) {
  Write-Host "`n--- Kanal $id : HIGH gonderiliyor ---" -ForegroundColor Yellow
  curl.exe -s -m 8 --digest -u $cred -X PUT "$base/ISAPI/System/IO/outputs/$id/trigger" -H "Content-Type: application/xml" --data-binary "@$hi" -w "[HTTP %{http_code}]`n"
  Read-Host "  >>> Multimetreye BAK (bip degisti mi?) - sonra Enter (LOW gonderilecek)"
  curl.exe -s -m 8 --digest -u $cred -X PUT "$base/ISAPI/System/IO/outputs/$id/trigger" -H "Content-Type: application/xml" --data-binary "@$lo" | Out-Null
  Write-Host "  (low gonderildi)" -ForegroundColor DarkGray
}
Remove-Item $hi, $lo -ErrorAction SilentlyContinue
Write-Host "`nBITTI. Hangi kanalda bip degistiyse: appsettings.json -> Camera:BarrierOutputId = o kanal" -ForegroundColor Green
