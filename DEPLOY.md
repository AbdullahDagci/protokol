# Canlıya Alma — Ödeme/Abonelik Kaldırma + Şube İzolasyonu Sürümü

Bu sürüm veritabanında **geri alınamaz** değişiklik yapar (ödeme, abonelik, tarife, e-fatura, araç yıkama, vardiya, mobil kullanıcı, SMS şablonu, operatör uyarısı ve sistem ayarı tabloları silinir). Adımları **bu sırayla** uygulayın: önce desktop, sonra backend.

Canlı kurulum: IIS sitesi `C:\inetpub\wwwroot\otopark.erzurum.bel.tr`, backend pm2 `parknet-backend` (port 3000).

## 0. Ön kontrol (salt okunur)

Production veritabanında çalıştırın, sonucu not edin:

```sql
-- Migration geçmişi var mı? (0 ise migrate deploy tüm geçmişi baştan uygulamaya çalışır → önce baseline gerekir)
SELECT count(*) AS uygulanan, max(migration_name) AS son FROM _prisma_migrations;

-- Şubesi olmayan ADMIN dışı kullanıcılar: migration sonrası HİÇBİR VERİYE erişemez, şube atanmalı
SELECT email, role FROM users WHERE role <> 'ADMIN' AND "branchId" IS NULL AND "isActive";

-- Kapanacak hesaplar (VEZNE / YIKAMA / MUHASEBE → OPERATOR + pasif)
SELECT email, role FROM users WHERE role::text IN ('VEZNE','YIKAMA','MUHASEBE');

-- Şubesiz (global) izinli plakalar: desktop'lara artık gönderilmez, ADMIN bir şubeye atamalı
SELECT count(*) FROM free_plates WHERE "branchId" IS NULL AND "isActive";
```

`_prisma_migrations` boşsa veya son kayıt `20260811090000_add_user_username` değilse **durun**: eksik migration'ları `npx prisma migrate resolve --applied <ad>` ile işaretlemek gerekir.

## 1. Önce desktop (backend'den ÖNCE)

`desktop\Yeni-Surum.cmd` ile yeni sürüm üretip `_upload` içeriğini sunucudaki `/updates/` klasörüne kopyalayın. Şube bilgisayarları açılışta otomatik güncellenir. Yeni desktop mevcut (eski) backend ile de çalışır.

**Tüm şube bilgisayarları yeni sürüme geçmeden backend'i güncellemeyin:** yeni backend'de eski desktop'ların kullandığı abone/tarife sync uçları yoktur; eski sürüm bu durumda izinli plaka listesini yenileyemez.

## 2. Yedek

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -Fc -f D:\yedek\parknet-oncesi.dump "<DATABASE_URL>"
```

## 3. Backend

```powershell
pm2 stop parknet-backend
# Repo'daki backend/src, backend/prisma, backend/package.json, backend/package-lock.json → canlı backend klasörüne kopyalanır
# (canlıdaki .env, logs, uploads, public klasörlerine DOKUNULMAZ)
cd C:\inetpub\wwwroot\otopark.erzurum.bel.tr\backend
npm ci --omit=dev
npx prisma generate
npx prisma migrate deploy        # 20261203120000_remove_payment_add_user_branches
pm2 start parknet-backend
```

Migration şunları yapar: mevcut `users.branchId` atamalarını `user_branches`'a taşır, VEZNE/YIKAMA/MUHASEBE hesaplarını pasif OPERATOR yapar, `PAYMENT_PENDING` araçları `PARKED` yapar, ödeme kategorili sistem loglarını siler, ardından ödeme/tarife/e-fatura tablolarını ve kolonlarını kaldırır. Geçici bir test veritabanında örnek veriyle denenmiştir.

`.env` içinde artık kullanılmayan ödeme sağlayıcı / e-fatura değişkenleri ve `ENABLE_ALERT_STREAM` silinebilir (`.env.example` ile karşılaştırın).

## 4. Frontend

```powershell
cd <repo>\frontend
npm ci
npm run build
# dist\* → C:\inetpub\wwwroot\otopark.erzurum.bel.tr\backend\public  ve  IIS site köküne (index.html, assets\, web.config, gizlilik-ve-guvenlik-politikasi.html)
```

IIS kökünde ve `backend\public` altında kalan eski sayfalar silinmeli: `mesafeli-satis-sozlesmesi.html`, `iptal-ve-iade.html`, `odeme-bilgilendirme.html`, eski `assets\*` dosyaları.

## 5. Sonrası

- Kullanıcılar ekranından ADMIN dışındaki her kullanıcıya şube atayın (0. adımdaki listedeki hesaplar).
- İzinli Plakalar ekranında "Şube atanmamış" görünen kayıtları bir şubeye atayın.
