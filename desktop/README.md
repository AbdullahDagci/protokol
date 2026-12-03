# ParkNet Desktop (WPF)

Şube bilgisayarlarında çalışan Windows masaüstü uygulaması. Otopark yalnızca **geçiş kontrolü** için kullanılır:
kurum/şirketlere ait **izinli plakalar** girişte otomatik geçer, diğer araçlar operatör onayına düşer.
İnternet kesilirse tüm işlemler yerelde devam eder; kayıtlar periyodik olarak (varsayılan her dakika) cloud'a gönderilir.

## Özellikler

- 🎥 **Canlı kamera görüntüsü** — Hikvision RTSP (LibVLCSharp)
- 🚗 **ANPR** — kameralar lokal porta HTTP Push / ISAPI alertStream
- ✅ **İzinli plaka geçişi** — şubenin izinli plaka listesindeki araç girişte otomatik geçer (kurum/şirket bilgisi gösterilir)
- 🙋 **Operatör onayı** — izinli olmayan / okunamayan plaka için onay penceresi (süre dolunca otomatik red)
- 🚪 **Bariyer kontrolü** — Hikvision ISAPI alarm output; çıkışta bariyer her zaman açılır
- ⛔ **Kara liste** — girişte uyarı + operatör kararı
- 👤 **Kullanıcı / şube izolasyonu** — ADMIN tüm şubeler; diğer roller yalnız atandığı şubeler
- 🔄 **Cloud senkron** — master data (izinli plakalar, kara liste, kameralar, kullanıcılar) + giriş/çıkış kayıtları
- 📦 **SQLite cache** — offline'da tüm operasyonlar lokal devam eder

## Mimari

```
[Hikvision Cam] ──HTTP Push / alertStream──▶ [Desktop App] ──▶ [Cloud API]
                                                   │
                                                   ├─▶ [SQLite local]
                                                   └─▶ [Bariyer (ISAPI)]
```

## Kurulum

### Gereksinimler
- Windows 10/11
- .NET 8 SDK (build için) — https://dotnet.microsoft.com/download
- VLC dependencies otomatik (`VideoLAN.LibVLC.Windows` NuGet)

### Build
```powershell
dotnet restore
dotnet build ParkNetDesktop.sln -c Release
```

### Çalıştır (geliştirme)
```powershell
dotnet run --project src/ParkNetDesktop.App
```

### İlk kurulum: URL ACL rezervasyonu (BİR KEREYE MAHSUS)
Hikvision callback listener `http://+:PORT/...` (tüm interface'ler) üzerinde dinler. Windows bunu wildcard olarak görür ve admin yetkisi ister. Aksi halde uygulama başlangıçta `HttpListenerException: Erişim engellendi` hatası verir.

Proje kökündeki `setup-urlacl.bat` dosyasına çift tıkla — UAC onayı sonrası `netsh http add urlacl` ile rezervasyon yapılır. Sonrasında uygulama normal kullanıcı yetkisiyle çalışır.

> Port `appsettings.json → LocalServer.Port` değerinden okunur. Port değiştirirsen scripti tekrar çalıştır.

### Tek dosyalı kurulum paketi (deploy için)
```powershell
dotnet publish src/ParkNetDesktop.App -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o publish
```

`publish/` klasörü taşınabilir. Şube bilgisayarına kopyalanır.

### Konfigürasyon

`appsettings.json` (örnek: `appsettings.example.json`). Çalışma anında `%APPDATA%/ParkNetDesktop/appsettings.json` kullanılır:
```json
{
  "Cloud": {
    "BaseUrl": "https://otopark.erzurum.bel.tr",
    "SyncApiKey": "BACKEND .env'deki SYNC_API_KEY"
  },
  "Branches": [
    { "Id": "BACKEND'deki branch.id (UUID)", "Name": "Protokol" }
  ],
  "LocalServer": {
    "Port": 3010,
    "BindAddress": "0.0.0.0"
  },
  "Anpr": {
    "EntryApprovalTimeoutSeconds": 30,
    "DedupeWindowSeconds": 10
  },
  "Sync": {
    "MasterPullIntervalMinutes": 2,
    "TransactionPushCron": "* * * * *",
    "DbPath": "%APPDATA%/ParkNetDesktop/local.db"
  }
}
```

`Branches` bu bilgisayarın hizmet verdiği şubelerdir. Giriş yapan kullanıcı ADMIN değilse yalnız kendisine atanmış
şubelerle bu listenin kesişiminde çalışabilir; kesişim boşsa giriş reddedilir.

### Hikvision kamera ayarı
Kameranın HTTP Listening (Notification) URL'ini şube PC'sine yönlendir:
```
http://<SUBE_PC_IP>:3010/hikvision/anpr-event
```

## Klasör yapısı

```
src/ParkNetDesktop.App/
  App.xaml(.cs)              # Uygulama girişi + DI
  MainWindow.xaml(.cs)       # Ana pencere
  Models/Models.cs           # Tüm POCO/DTO
  Services/
    ApiClient.cs             # Cloud HTTP API
    AuthService.cs           # Online/offline login
    BranchContext.cs         # Aktif şube + yetkili şubeler (izolasyon)
    SyncService.cs           # Master pull + transaction push
    LocalDb.cs               # SQLite (Dapper)
    AnprEventProcessor.cs    # Giriş/çıkış kararı (izinli plaka / operatör onayı)
    HikvisionCallbackServer.cs  # ANPR HTTP listener
    CameraService.cs         # Hikvision ISAPI + RTSP URL + bariyer
    CronScheduler.cs         # Background tasks (sync, online check)
  ViewModels/
  Views/
    AnprView.xaml(.cs)       # Ana ANPR ekranı
  Controls/
    CameraView.xaml(.cs)     # LibVLCSharp RTSP player
  Resources/Themes/Dark.xaml
```

## Roadmap

- [ ] Audio bildirimleri
- [ ] Çoklu kamera grid view
- [ ] Windows Service olarak çalıştırma (NSSM/SC script)
