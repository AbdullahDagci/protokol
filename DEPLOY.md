# Deploy

## Genel akış

```
[Geliştirme PC'si]  düzenle → test et → git commit → git push
        │
        ▼
     GitHub (AbdullahDagci/protokol)
        │
        ▼
[Sunucu]  C:\Users\aractakip\Desktop\protokol\Sunucuya-Deploy.cmd  (çift tık, yönetici onayı)
          → git pull → frontend build → DB yedeği → backend güncelle + migration → pm2 restart → sağlık kontrolü
```

- Canlı backend: `C:\inetpub\wwwroot\otopark.erzurum.bel.tr\backend` (pm2 `parknet-backend`, port 3000).
- IIS sitesi `backend\web.config` ile tüm istekleri ARR üzerinden Node'a yönlendirir. Arayüz `backend\public`'ten, desktop güncellemeleri `backend\public\updates`'ten sunulur.
- **Kaynak kod yalnızca repoda durur.** Canlı klasörde sadece çalışma dosyaları bulunur:

  ```
  otopark.erzurum.bel.tr\
    web.config
    backend\  .env  web.config  package.json  package-lock.json
              src\  prisma\  node_modules\  public\ (derlenmiş arayüz + updates\)  logs\
  ```

  Bunların dışında kalan her şey deploy sırasında **silinmez**, `C:\Backups\otopark-arsiv\<tarih>\` altına taşınır: eski kaynak kopyaları, dokümanlar, test/seed betikleri, eski sayfalar. Bir şey gerekirse oradan geri alınır.
- Sunucudaki repo kopyasında (`Desktop\protokol`) doğrudan düzenleme yapmayın. Betik, commitlenmemiş değişiklik görürse durur.

## Rutin deploy (sunucuda)

1. RDP ile sunucuya bağlanın.
2. `C:\Users\aractakip\Desktop\protokol\Sunucuya-Deploy.cmd` dosyasına çift tıklayın ve yönetici onayını verin.
3. Yeni bir veritabanı migration'ı varsa betik listeyi gösterir ve `EVET` yazmanızı ister. Migration'dan önce yedeği **otomatik** alır: `C:\Backups\PostgreSQL\parknet-deploy\parknet-<tarih>.dump`.

Parçalı deploy için yönetici PowerShell'de repo klasöründen çalıştırın:

```powershell
.\deploy-server.ps1 -SkipBackend      # sadece arayüz
.\deploy-server.ps1 -SkipFrontend     # sadece backend
.\deploy-server.ps1 -SkipPull         # GitHub'dan çekmeden, mevcut koddan
.\deploy-server.ps1 -CleanupOnly      # yalnızca site kökündeki fazlalıkları arşive taşı (koda/DB'ye dokunmaz)
```

Her çalıştırmanın kaydı `deploy-logs\` klasörüne yazılır.

**Betiğin dokunmadıkları:** canlı `.env`, `logs\`, `public\updates\`, yüklenen ANPR fotoğrafları (`D:\parknet-uploads`).

**Betiğin arşive taşıdıkları (silmez):** canlı klasörde yukarıdaki yapının dışında kalan her şey. Yeni build'de olmayan eski `assets\` dosyaları ise derleme çıktısı oldukları için doğrudan silinir.

**Hata olursa:** betik ne yapılacağını ekrana yazar. Kısaca:
- Önceki sürüme dönmek için `git -C <repo> checkout <önceki-commit>` ve ardından `.\deploy-server.ps1 -SkipPull -SkipBackup`.
- Migration uygulandıysa veritabanı yedekten döner: `pg_restore --clean --if-exists --dbname=<DATABASE_URL> <yedek.dump>`.

## Desktop yeni sürüm

Desktop sürümü, .NET 8 SDK + `vpk` kurulu herhangi bir PC'de çıkarılabilir (bkz. [README.md](README.md#başka-bir-pcde-geliştirme)).

1. `desktop\Yeni-Surum.cmd` → sürüm numarası sorulur. Sonuç `desktop\releases\_upload\` klasöründe oluşur.
2. `_upload` klasörünü sunucuya kopyalayın (ör. `C:\Users\aractakip\Downloads\_upload`).
3. Sunucuda, yönetici PowerShell'de:
   ```powershell
   cd C:\Users\aractakip\Desktop\protokol
   .\deploy-server.ps1 -SkipBackend -SkipFrontend -DesktopPackage C:\Users\aractakip\Downloads\_upload
   ```
4. Sürüm numarası `.csproj` dosyasında değişti; geliştirme PC'sinde commit + push yapın.

Şube bilgisayarları güncellemeyi **kendiliğinden kurmaz**. Uygulama açılışta ve 30 dakikada bir yeni sürüm olup olmadığına bakar; varsa ana ekranın sağ altında "Yeni versiyon mevcut" düğmesi çıkar. Operatör düğmeye basınca sürüm indirilir, kurulur ve uygulama yeniden başlar.

**Delta paketleri:** Küçük fark paketi (delta) için önceki sürümün `*-full.nupkg` dosyası, sürümü çıkaran PC'nin `desktop\releases\` klasöründe olmalı. Bu klasörü silmeyin ve sürümleri hep aynı PC'den çıkarın. Önceki full paket yoksa betik full paketi (~170 MB) de yüklemeye ekler; şube PC'leri o sürümü tam indirir. Bir sonraki sürümden itibaren yine delta çalışır.

---

## İlk deploy: ödeme/abonelik kaldırma + şube izolasyonu sürümü (tek seferlik)

Bu sürüm veritabanında **geri alınamaz** değişiklik yapar: ödeme, abonelik, tarife, e-fatura, araç yıkama, vardiya, mobil kullanıcı, SMS şablonu, operatör uyarısı ve sistem ayarı tabloları silinir. **Sıra önemli: önce desktop, sonra backend.**

### 0. Ön kontrol (salt okunur SQL)

```sql
-- Migration geçmişi var mı? (son kayıt 20260811090000_add_user_username olmalı)
SELECT count(*) AS uygulanan, max(migration_name) AS son FROM _prisma_migrations;

-- Şubesi olmayan ADMIN dışı kullanıcılar: deploy sonrası HİÇBİR VERİYE erişemez, şube atanmalı
SELECT email, role FROM users WHERE role <> 'ADMIN' AND "branchId" IS NULL AND "isActive";

-- Kapanacak hesaplar (VEZNE / YIKAMA / MUHASEBE → pasif OPERATOR)
SELECT email, role FROM users WHERE role::text IN ('VEZNE','YIKAMA','MUHASEBE');

-- Şubesiz (global) izinli plakalar: desktop'lara artık gönderilmez, bir şubeye atanmalı
SELECT count(*) FROM free_plates WHERE "branchId" IS NULL AND "isActive";
```

`_prisma_migrations` boşsa veya son kayıt farklıysa **durun**. Eksik migration'ları `npx prisma migrate resolve --applied <ad>` ile işaretlemek gerekir.

### 1. Önce desktop

Yukarıdaki "Desktop yeni sürüm" adımlarıyla yeni sürümü yayınlayın. Yeni desktop mevcut (eski) backend ile de çalışır.

**Tüm şube bilgisayarları yeni sürüme geçmeden backend'i güncellemeyin.** Yeni backend'de eski desktop'ların kullandığı abone/tarife sync uçları yoktur; eski sürüm bu durumda izinli plaka listesini yenileyemez.

### 2. Backend + arayüz

`Sunucuya-Deploy.cmd` dosyasını çalıştırın. Betik `20261203120000_remove_payment_add_user_branches` migration'ını gösterip onay isteyecek. Migration şunları yapar:
- Mevcut `users.branchId` atamalarını `user_branches` tablosuna taşır.
- VEZNE/YIKAMA/MUHASEBE hesaplarını pasif OPERATOR yapar.
- `PAYMENT_PENDING` durumundaki araçları `PARKED` yapar.
- Ödeme kategorili sistem loglarını siler.
- Ödeme/tarife/e-fatura tablolarını ve kolonlarını kaldırır.

### 3. Sonrası

- Kullanıcılar ekranından ADMIN dışındaki her kullanıcıya şube atayın (0. adımdaki liste).
- İzinli Plakalar ekranında "Şube atanmamış" görünen kayıtları bir şubeye atayın.
- `backend\.env` içinde artık kullanılmayan ödeme sağlayıcı / e-fatura değişkenleri ve `ENABLE_ALERT_STREAM` silinebilir (`.env.example` ile karşılaştırın).
- Site kökündeki eski kaynak kopyaları ve backend'deki eski artıklar (ör. İzibiz `wsdl\`) bu deploy sırasında otomatik olarak arşive taşınır. Kökteki `A.xlsx` de taşınır; gerekiyorsa `C:\Backups\otopark-arsiv\` altından alın.
- Site kökü toparlaması eski kodu etkilemez. İsterseniz bu deploy'dan önce de `.\deploy-server.ps1 -CleanupOnly` ile yapılabilir.
