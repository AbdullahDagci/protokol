# ParkNet Desktop (WPF)

Şube bilgisayarlarında çalışan Windows masaüstü uygulaması. Mevcut backend ile cloud-first çalışır, internet kesilirse offline işlemleri yerelde tutar, **gece 23:00**'da cloud'a senkronize eder.

## Özellikler

- 🎥 **Canlı kamera görüntüsü** — Hikvision RTSP (LibVLCSharp)
- 🚗 **ANPR HTTP Push** — kameralar lokal `:3001` portuna POST atar
- 💳 **Otomatik ödeme** — KentKart SerialBridge üzerinden validatöre debit
- 🚪 **Bariyer kontrolü** — Hikvision ISAPI alarm output
- 🔄 **Cloud senkron** — master data download (5dk), transactions upload (23:00)
- 📦 **SQLite cache** — offline'da tüm operasyonlar lokal devam eder

## Mimari

```
[Hikvision Cam] ──HTTP Push──▶ [Desktop App :3001] ──▶ [Cloud API]
                                       │                       │
                                       ├─▶ [SQLite local]      │
                                       │                       │
                                       └─▶ [SerialBridge]──┐   │
                                                            │   │
                                                  [KentKart Validator]
```

## Kurulum

### Gereksinimler
- Windows 10/11
- .NET 8 SDK (build için) — https://dotnet.microsoft.com/download
- VLC dependencies otomatik (`VideoLAN.LibVLC.Windows` NuGet)

### Build
```powershell
cd parknet-desktop
dotnet restore
dotnet build -c Release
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

`appsettings.json` (yan yana):
```json
{
  "Cloud": {
    "BaseUrl": "https://otopark.ertansa.com.tr",
    "SyncApiKey": "BACKEND .env'deki SYNC_API_KEY"
  },
  "Branch": {
    "Id": "BACKEND'deki branch.id (UUID)",
    "Name": "Aşağı Mumcu"
  },
  "LocalServer": {
    "Port": 3001,
    "BindAddress": "0.0.0.0"
  },
  "SerialBridge": {
    "Url": "ws://localhost:4000",
    "DebitTimeoutMs": 70000
  },
  "Sync": {
    "MasterPullIntervalMinutes": 5,
    "TransactionPushCron": "0 23 * * *",
    "DbPath": "%APPDATA%/ParkNetDesktop/local.db"
  }
}
```

### Hikvision kamera ayarı
Kameranın HTTP Listening (Notification) URL'ini şube PC'sine yönlendir:
```
http://<SUBE_PC_IP>:3001/hikvision/anpr-event
```

### Windows Service olarak çalıştırma
NSSM veya inbuilt SC ile servis kurulumu için sonra script eklenecek.

## Klasör yapısı

```
src/ParkNetDesktop.App/
  App.xaml(.cs)              # Uygulama girişi + DI
  MainWindow.xaml(.cs)       # Ana pencere, sidebar
  Models/Models.cs           # Tüm POCO/DTO
  Services/
    ApiClient.cs             # Cloud HTTP API
    SyncService.cs           # Master pull + transaction push
    LocalDb.cs               # SQLite (Dapper)
    HikvisionCallbackServer.cs  # ANPR HTTP listener
    BridgeClient.cs          # SerialBridge WebSocket
    AutoChargeService.cs     # Ödeme orchestration
    CameraService.cs         # Hikvision ISAPI + RTSP URL
    CronScheduler.cs         # Background tasks (sync, online check)
  ViewModels/
    MainViewModel.cs
    AnprViewModel.cs
  Views/
    AnprView.xaml(.cs)       # Ana ANPR ekranı
  Controls/
    CameraView.xaml(.cs)     # LibVLCSharp RTSP player
  Resources/Themes/Dark.xaml
```

## Roadmap

Bu MVP iskelettir. Eklenecek:
- [ ] Login + auth (cloud user'larıyla)
- [ ] Kontrol Merkezi sayfası
- [ ] Aboneler / Ücretsiz Plakalar / Tarifeler ekranları
- [ ] Raporlar
- [ ] Manuel giriş/çıkış modalı
- [ ] İstisna uygulama (Gazi/Şehit)
- [ ] OKUNAMADI plaka düzenleme + fotoğraf zoom
- [ ] Çoklu kamera grid view
- [ ] Audio bildirimleri
- [ ] Online'da ana DB'den okuma (offline cache fallback)
- [ ] Backend'e ek sync endpoint'leri (branches, users, exemption types)
