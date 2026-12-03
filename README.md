# ParkNet — Protokol / İzinli Plaka Geçiş Sistemi

Erzurum Büyükşehir Belediyesi otoparklarında **yalnızca kurum ve şirketlere tanımlı izinli plakaların (free-plates)** giriş/çıkışını yöneten sistem. Ödeme, abonelik, tarife ve fatura işlevi **yoktur**.

| Klasör | İçerik |
|---|---|
| `backend/` | Node.js (Express + Prisma + PostgreSQL) API — `otopark.erzurum.bel.tr` arkasında pm2 ile çalışır. Seed ve operasyon betikleri `backend/scripts/` altında; canlıya gitmez |
| `frontend/` | React (Vite) yönetim paneli — build çıktısı `backend/public` ve IIS köküne kopyalanır |
| `desktop/` | ParkNet Desktop (WPF, .NET 8) — şube bilgisayarında ANPR kamera olaylarını işler, bariyeri açar |
| `backend/web.config` | Canlı IIS sitesi yapılandırması: tüm istekleri Node'a (port 3000) yönlendirir |
| `deploy-server.ps1`, `Sunucuya-Deploy.cmd` | Sunucuya deploy (bkz. [DEPLOY.md](DEPLOY.md)) |

## İşleyiş

- **Giriş:** Kamera plakayı okur → desktop, plaka o şubenin izinli plaka listesindeyse kaydı açar ve bariyeri kaldırır. Listede olmayan veya okunamayan plakalar için operatöre onay penceresi çıkar (30 sn içinde karar verilmezse reddedilir).
- **Çıkış:** İçerideki kayıt kapatılır, bariyer açılır. Ücret hesaplanmaz.
- Desktop izinli plaka, kamera, kara liste ve kullanıcı listesini `/api/sync/*` üzerinden (x-api-key) periyodik çeker; giriş/çıkış kayıtlarını geri gönderir. İnternet yokken lokal SQLite ile çalışmaya devam eder.

## Şube veri izolasyonu

- Kullanıcılar bir veya birden çok şubeye atanır (`user_branches` tablosu). **ADMIN** dışındaki tüm roller (MANAGER, OPERATOR) yalnızca atandığı şubelerin verisini görür ve yalnızca o şubelerde işlem yapabilir.
- Şube ataması ve hesap aktifliği **her istekte veritabanından** okunur (JWT'ye güvenilmez): ataması değişen veya pasifleştirilen kullanıcı anında kısıtlanır.
- Backend'de kural `backend/src/middleware/auth.js` içinde merkezîdir: `branchFilter(req)` liste sorgularını daraltır, `assertBranchAccess(req, branchId)` tekil kayıt / yazma işlemlerinde 403 döner. Yeni bir şube verisi uç noktası eklerken bu iki yardımcıyı kullanın.
- Socket.IO şube/kapı odalarına katılım da aynı atamalarla sınırlıdır.
- Her izinli plaka bir şubeye aittir (global kayıt yoktur). Aynı plaka farklı şubelere ayrı ayrı tanımlanabilir.
- Kurum / şirket listesi tüm şubelerin ortak referans verisidir; yalnızca ADMIN değiştirebilir.

## Başka bir PC'de geliştirme

### Gerekenler

| Ne için | Araç |
|---|---|
| Hepsi | Git + GitHub'da bu (private) repoya erişim |
| Backend / arayüz | Node.js 20+ ve yerel PostgreSQL (Redis opsiyonel; yoksa uyarı loglar, çalışır) |
| Desktop | .NET 8 SDK; sürüm çıkarmak için ayrıca `dotnet tool install -g vpk --version 1.2.0` |

### Repoda olmayan (gizli) dosyalar

Bu dosyaları elle oluşturun. Gerçek değerleri sunucudaki repo kopyasından güvenli bir yolla alın (e-posta/mesajla göndermeyin):

- **`backend/.env`**: `backend/.env.example`'dan kopyalayın. Yerelde kendi veritabanınızı kullanın, canlı DB adresini **koymayın**.
- **`desktop/src/ParkNetDesktop.App/appsettings.json`**: `appsettings.example.json`'dan kopyalayın.
  - Yalnız yerelde denemek için şablon değerleri yeter.
  - **Sürüm çıkarmak için** sunucudaki `C:\Users\aractakip\Desktop\protokol\desktop\src\ParkNetDesktop.App\appsettings.json` dosyasının aynısı gerekir; içinde gerçek `Cloud:SyncApiKey` var. `release.ps1` bu anahtar yoksa durur.

### Çalıştırma

```bash
git clone https://github.com/AbdullahDagci/protokol.git
cd protokol

# backend  (http://localhost:3000)
cd backend
cp .env.example .env        # DATABASE_URL, JWT_SECRET, SYNC_API_KEY, CAMERA_ENCRYPTION_KEY doldurun
npm ci
npx prisma migrate deploy   # yerel boş veritabanına şemayı kurar
npm run seed                # (opsiyonel) demo veri — veritabanını SİLER, sadece yerelde
npm run dev

# arayüz  (http://localhost:5173, /api isteklerini backend'e yönlendirir)
cd ../frontend
npm ci
npm run dev

# desktop
cd ../desktop
dotnet build ParkNetDesktop.sln
```

### Değişiklik → canlı

1. Değişikliği yapın, yerelde deneyin.
2. Veritabanı şeması değiştiyse `backend` klasöründe `npx prisma migrate dev --name <aciklama>` çalıştırın; oluşan migration klasörünü commit'e dahil edin.
3. `git commit` + `git push`.
4. Sunucuda `Sunucuya-Deploy.cmd` (ayrıntılar: [DEPLOY.md](DEPLOY.md)).
5. Desktop değiştiyse `desktop\Yeni-Surum.cmd` ile sürüm çıkarıp sunucuya yükleyin (ayrıntılar: [DEPLOY.md](DEPLOY.md#desktop-yeni-sürüm)).
