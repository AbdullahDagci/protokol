# ParkNet Desktop — Velopack ile Sürüm & Otomatik Güncelleme

Dağıtım/güncelleme artık **Velopack** (delta) ile. Eski Inno Setup (`ParkNetDesktop.iss`) **kullanılmıyor**
(ilk Velopack kurulumundan sonra terk edilebilir).

## Nasıl çalışır
- App açılışta ve 30 dakikada bir `appsettings.json → Update:FeedUrl` adresinden yeni sürüm **kontrol eder**; kendiliğinden
  indirmez/kurmaz. Yeni sürüm varsa ana ekranın sağ altında "Yeni versiyon mevcut" düğmesi çıkar. Düğmeye basılınca
  **yalnız delta** (~MB) indirilir, kurulur ve uygulama yeniden başlatılır.
- Config (`appsettings.json`) artık **`%APPDATA%\ParkNetDesktop\appsettings.json`**'da — güncellemede KORUNUR
  (kurulum klasörü her update'te tümüyle değişir, config orada DEĞİL). İlk açılışta bundle'dan seed edilir.

## İlk kurulum (her PC, tek sefer)
1. `releases\ParkNetDesktop-win-Setup.exe` → PC'ye kur (per-user, admin gerekmez).
2. Sonraki tüm güncellemeler otomatik gelir.

## Sunucu hosting (tek sefer kur, her release'de güncelle)
`releases\` klasörünün İÇERİĞİNİ şu adrese statik olarak sun:

    https://otopark.ertansa.com.tr/updates/

Yani şu dosyalar bu URL'den erişilebilir olmalı:
- `releases.win.json`  (feed — UpdateManager bunu okur)
- `ParkNetDesktop-*-full.nupkg` ve `*-delta.nupkg`

IIS/nginx ile statik dosya sunumu yeterli; backend route gerekmez.
App tarafında adres: `appsettings.json → Update:FeedUrl` (varsayılan yukarıdaki). Boş bırakılırsa otomatik güncelleme kapalı.

## Her yeni sürüm (release adımları)
1. Sürüm yükselt: `src\ParkNetDesktop.App\ParkNetDesktop.App.csproj` → `<Version>` (örn. 0.1.17).
2. Yayınla (self-contained; tek-dosya OLMAZ — VLC native lib'leri diskte gerekir):

       dotnet publish src\ParkNetDesktop.App\ParkNetDesktop.App.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o publish\app

3. **DELTA için önemli:** önceki sürümün `*-full.nupkg`'ını `releases\` klasöründe bulundur
   (sunucudan indir veya yedekten koy). Yoksa delta üretilmez, sadece full paket olur.
4. Paketle (`vpk` global tool, kütüphaneyle aynı sürüm — `dotnet tool install -g vpk --version 1.2.0`):

       vpk pack --packId ParkNetDesktop --packVersion 0.1.17 --packDir publish\app --mainExe ParkNetDesktop.exe --packTitle "ParkNet Desktop" --packAuthors "ParkNet" --icon src\ParkNetDesktop.App\parknet.ico -o releases

   → `releases\` içinde yeni `*-full.nupkg` + `*-delta.nupkg` + güncel `releases.win.json` (+ ilk kurulum için `Setup.exe`).
5. `releases\` içeriğini sunucuya (`/updates/`) yükle. Clientlar bir sonraki açılışta deltayı alır.

## Notlar
- **Inno → Velopack geçişi:** ilk Velopack `Setup.exe` her PC'ye elle kurulmalı. Sonrası otomatik.
- Geçişte eski Inno kurulumundaki Ayarlar-ekranı değişiklikleri %APPDATA%'ya taşınmaz (bundle'dan seed edilir)
  → ilk Velopack kurulumundan sonra **Ayarlar** ekranını bir kez kontrol et (Cloud/SyncApiKey/şube/kamera).
- **Kod imzalama yok** (vpk "not signed" uyarısı verir). Sertifikan varsa `vpk pack ... --signTemplate "signtool sign ... {{file}}"` ile imzala → Windows SmartScreen uyarısı azalır.
- Sürüm karşılaştırması assembly `Version` ile yapılır; `csproj <Version>` ile `--packVersion` HEP aynı olmalı.
