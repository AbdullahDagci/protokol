# ParkNet — Yedekleme & Geri Yükleme Rehberi

## Otomatik Yedekleme

- **Saat**: Her gece **02:00**
- **Cron**: `server.js` içinde (`0 2 * * *`)
- **Servis**: `src/services/backup.service.js`
- **Format**: PostgreSQL custom format (`pg_dump -Fc`) — sıkıştırılmış
- **Retention**: Local **14 gün**, off-site **30 gün** (otomatik silinir)

### Yedek Lokasyonları

| Tür | Yol | Retention |
|---|---|---|
| Local | `C:\inetpub\wwwroot\parkNet\backend\backups\` | 14 gün |
| Off-site | `.env` → `BACKUP_OFFSITE_DIR` | 30 gün |

### Off-site Kurulumu

`.env` dosyasında yorumlu `BACKUP_OFFSITE_DIR` satırını aç ve hedefi yaz:

```env
# Örnekler (birini seç, # işaretini kaldır)
BACKUP_OFFSITE_DIR=\\NAS-SUNUCU\backup\parknet
# BACKUP_OFFSITE_DIR=Z:\parknet-backup
# BACKUP_OFFSITE_DIR=E:\parknet-backup
# BACKUP_OFFSITE_DIR=D:\backups\parknet
BACKUP_OFFSITE_RETENTION_DAYS=30
```

Ardından backend restart:

```
pm2 restart parknet-backend --update-env
```

Cron çalıştığında yedek hem `BACKUP_DIR`'a hem de `BACKUP_OFFSITE_DIR`'a kopyalanır. Off-site hedefe erişim hatası yedekleme akışını bozmaz — sadece error logu düşer.

### Manuel Yedek Alma

```
cd c:\inetpub\wwwroot\parkNet\backend
node -e "require('dotenv').config(); require('./src/services/backup.service').BackupService.runBackup().then(r => console.log('OK:', r.filename))"
```

---

## Geri Yükleme (Restore)

### UYARI — Mevcut DB Silinir

Restore scripti `--clean --if-exists` ile çalışır: tüm tablolar önce DROP edilir, sonra yedek yüklenir. **Geri alınamaz.** Restore öncesi mutlaka **önce mevcut DB'nin yeni bir yedeğini alın.**

### Adımlar

```
cd c:\inetpub\wwwroot\parkNet\backend

# 1. Mevcut DB'nin acil yedeğini al (opsiyonel ama tavsiye edilir)
node -e "require('dotenv').config(); require('./src/services/backup.service').BackupService.runBackup().then(r => console.log('OK:', r.filename))"

# 2. Restore scripti — yedek dosyasının yolunu parametre olarak ver
node scripts/restore-backup.js backups/parknet_2026-04-22T21-29-13.dump

# 3. Onay için "yes" yaz (başka bir şey yazarsan iptal olur)

# 4. Backend'i restart et
pm2 restart parknet-backend
```

### Farklı Sunucuya Restore (Felaket Senaryosu)

Eski sunucu düştü, yeni kurulum:

1. PostgreSQL 18 kur
2. Boş bir DB oluştur: `CREATE DATABASE parknet;`
3. Kullanıcı oluştur ve izin ver: `CREATE USER parknet WITH PASSWORD '...'; GRANT ALL ON DATABASE parknet TO parknet;`
4. Dump dosyasını yeni sunucuya kopyala
5. Backend projeyi kur, `.env`'e yeni DB bilgilerini yaz
6. Restore scriptini çalıştır (yukarıdaki adımlar)
7. Backend'i başlat

---

## Sağlık Kontrolü

### Yedekler Sağlıklı mı?

```
dir c:\inetpub\wwwroot\parkNet\backend\backups
```

Son yedek bugün/dün tarihli olmalı ve boyutu ~5 MB+ olmalı. Eğer:
- Son yedek 2+ gün eski → cron çalışmıyor, `pm2 logs parknet-backend | findstr Backup`
- Yedek boyutu 0 byte → pg_dump başarısız, PATH / DB erişimi kontrol

### Off-site Sağlık

```
dir <BACKUP_OFFSITE_DIR yolu>
```

Local ile aynı tarihli dosyalar olmalı. Yoksa: ağ erişimi, izin, veya disk dolu olabilir — PM2 error log'una bak.

### Restore Testi

**Ayda 1** test DB'ye restore dene:

```
createdb parknet_test
# restore-backup.js'i geçici olarak parknet_test'e yönlendir (DATABASE_URL override)
DATABASE_URL="postgresql://parknet:...@localhost:5432/parknet_test" node scripts/restore-backup.js backups/<son_yedek>.dump
# DB'yi kontrol et, sonra sil
dropdb parknet_test
```

---

## Güvenlik Notları

- Yedek dosyaları **plain** formatta (şifresiz). Erişim izni kısıtlanmalı.
- Off-site disk / paylaşım yalnızca backup için ayrılmalı, başka servis erişmemeli.
- Yedek dosyaları ağda transfer ederken SMB3 (şifreli) veya SFTP kullan.
- İsteğe bağlı: yedekleri 7zip parola ile sıkıştır:
  ```
  7z a -p<parola> parknet_<tarih>.7z parknet_<tarih>.dump
  ```
  (Bu sistemde otomatik değil — istenirse eklenebilir.)

---

## Sorun Giderme

**"pg_dump komutu bulunamadı"**
- `.env` içinde `PG_DUMP_PATH` yolu doğru mu?
- Windows PostgreSQL kurulumu: `C:\Program Files\PostgreSQL\18\bin\pg_dump.exe`

**"password authentication failed"**
- `.env` `DATABASE_URL`'deki parola doğru mu?
- `PGPASSWORD` env var ile override oluyor mu?

**"permission denied" (off-site)**
- Paylaşım ağında kullanıcı izin var mı?
- PM2 Administrator olarak mı çalışıyor? (genelde evet, yetki sorunu olmaz)

**Restore sırasında "duplicate key" hataları**
- `--clean --if-exists` kullanıldığı için normal, eski tablolar DROP ediliyor
- Ağır hatalarda: önce manuel `dropdb parknet && createdb parknet`, sonra restore
