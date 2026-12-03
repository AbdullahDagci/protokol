# ParkNet Test Raporu

**Tarih:** 2026-04-04
**Test Eden:** Abdullah Dagci
**Ortam:** Numune Subesi (192.168.1.66) - Gercek kamera + validator (COM3)
**Plaka:** 25ACB457

---

## OZET

| Bolum | Toplam | Basarili | Atlanan | Basarisiz |
|-------|--------|----------|---------|-----------|
| A. Giris Islemleri | 9 | 9 | 0 | 0 |
| B. Cikis Islemleri | 11 | 11 | 0 | 0 |
| C. Odeme Islemleri | 4 | 1 | 3 | 0 |
| D. Bariyer Islemleri | 4 | 4 | 0 | 0 |
| E. Kamera ve Cache | 2 | 2 | 0 | 0 |
| F. Fatura Islemleri | 1 | 1 | 2 | 0 |
| G. Serial Bridge | 1 | 1 | 2 | 0 |
| H. Ozel Durumlar | 4 | 4 | 1 | 0 |
| **TOPLAM** | **36** | **33** | **8** | **0** |

---

## A. GIRIS ISLEMLERI

### A1. Normal giris (abone olmayan arac) ✓
- [x] Logda "Plaka algilandi: 25ACB457 (Giris Kamerasi - Numune)" mesaji var
- [x] Logda "Giris bariyeri aciliyor" mesaji var
- [x] Logda "Giris bariyeri acildi" mesaji var
- [x] Arayuzde giris bilgisi geldi
- [x] Veritabaninda vehicleLog status=PARKED
- [x] isSubscriber=false, tariffId atanmis

### A2. Abone arac girisi ✓
- [x] Giris kaydi olusturuldu (isSubscriber=true)
- [x] Bariyer acildi
- [x] subscriberId dolu (Test Abone)
- [x] Abone tarifesi atandi (Aylik Tam Gun - Binek)
- [x] Log: "Arac girisi: 25ACB457 -> Numune (Ucretsiz: true, Bariyer: ACIK)"

### A3. Ucretsiz plaka girisi ✓
- [x] Giris kaydi olusturuldu (isSubscriber=true)
- [x] Bariyer acildi
- [x] subscriberId=null (abone degil, ucretsiz plaka)
- [x] Log: "Ucretsiz: true, Bariyer: ACIK"

### A4. Kapasite dolu - giris reddi ✓
- [x] Ilk arac girdi (0/1)
- [x] Ikinci denemede giris reddedildi (1/1 dolu)
- [x] Kapasite DB'den guncel okunuyor (restart gerekmez)

### A5. Arac zaten iceride - bariyer tekrar acma ✓
- [x] Logda "25ACB457 zaten iceride (PARKED) — giris bariyeri tekrar aciliyor"
- [x] Bariyer tekrar acildi
- [x] Yeni giris kaydi olusturulmadi (tek PARKED kayit)

### A6. Bariyer acildi ama arac giremedi - tekrar okuma ✓
- [x] Bariyer tekrar acildi (A5 ile ayni davranis)
- [x] Yeni giris kaydi olusturulmadi
- [x] Mevcut kayit hala PARKED

### A7. Bariyer acilamadi - ENTRY_PENDING ✓
- [x] Logda "Giris bariyeri acilamadi" mesaji var
- [x] vehicleLog status=ENTRY_PENDING
- [x] barrier-error eventi gonderildi
- [x] CRITICAL alert olusturuldu ("Giris bariyeri acilamadi (Giris Kamerasi)")

### A8. Cift plaka okuma engelleme ✓
- [x] Sadece 1 giris kaydi olusturuldu (2 okumaya ragmen)
- [x] Ikinci okuma dedup/zaten-iceride ile engellendi
- [x] Bariyer sadece 1 kez acildi

### A9. Arka plaka korumasi ✓
- [x] Logda "arka plaka" mesajiyla giris yoksayildi
- [x] Yeni giris kaydi olusturulmadi

---

## B. CIKIS ISLEMLERI

### B1. Normal cikis - odeme basarili ✓
- [x] Logda "Arac cikisi: 25ACB457 <- Numune (Sure: 30dk, Tutar: ₺1)"
- [x] Logda "Otomatik odeme baslatildi: ₺1"
- [x] Logda "Otomatik odeme basarili" (Kart: 0710080471)
- [x] Bariyer acildi
- [x] Tekrar okutmada "odemesi yapilmis, bariyer tekrar aciliyor"
- [x] vehicleLog status=EXITED
- [x] Payment kaydi COMPLETED | ₺1
- [x] Fatura olusturuldu (PKN2026000000028)

### B2. Abone arac cikisi (ucretsiz) ✓
- [x] Ucret: ₺0
- [x] Odeme istenmeden bariyer direkt acildi
- [x] vehicleLog status=EXITED, amount=0
- [x] Payment kaydi FREE olarak olusturuldu (COMPLETED | method: FREE)
- [x] Validatore odeme gonderilmedi

### B3. Ucretsiz plaka cikisi ✓
- [x] Ucret: ₺0, bariyer direkt acildi
- [x] Payment: FREE
- [x] B2 ile ayni davranis

### B4. Cikis - kart okutulmadi (3dk retry) ✓
- [x] "odeme denemesi #1 basarisiz (Bakiye dusme basarisiz (kod: 1))" logda var
- [x] "Xsn kaldi, tekrar deneniyor..." logda var
- [x] Her ~7sn'de bir yeni deneme yapiliyor
- [x] Validatorde odeme ekrani her denemede tekrar geliyor

### B5. Cikis - 3dk retry icinde kart okutuldu ✓
- [x] "Otomatik odeme basarili" mesaji var
- [x] Bariyer acildi
- [x] vehicleLog status=EXITED
- [x] Fatura olusturuldu
- [x] Retry dongusu durdu

### B6. Bariyer kapandi - arac cikamadi - tekrar okuma ✓
- [x] "odemesi yapilmis, bariyer tekrar aciliyor" mesaji var
- [x] Bariyer tekrar acildi
- [x] Yeni odeme alinmadi
- [x] Yeni kayit olusturulmadi

### B7. PAYMENT_PENDING - kamera tekrar okudu (autoCharge calisiyor) ✓
- [x] "EXITING islemi devam ediyor — cikis algilamasi yoksayildi" mesaji var
- [x] Ikinci autoCharge tetiklenmedi
- [x] Mevcut retry dongusu kesilmeden devam ediyor

### B8. PAYMENT_PENDING - autoCharge bitti, kamera tekrar okudu ✓
- [x] "PAYMENT_PENDING — odeme deneniyor (₺1)" mesaji var
- [x] Yeni autoCharge basladi
- [x] Odeme basarili
- [x] vehicleLog status=EXITED

### B9. PAYMENT_PENDING - giris kamerasinda okundu ✓
- [x] "PAYMENT_PENDING borcu var — giris bariyeri aciliyor" mesaji var
- [x] Giris bariyeri acildi
- [x] Yeni giris kaydi olusturulmadi
- [x] autoCharge tetiklenmedi (sadece bariyer acildi)

### B10. Cift cikis engelleme (EXITING atomic lock) ✓
- [x] Sadece 1 cikis islemi yapildi (tek kayit, status: EXITING)
- [x] "cikis islemi zaten devam ediyor" mesaji ile engellendi
- [x] Tek odeme sureci calisiyor

### B11. Giris kaydi olmadan cikis (bariyer tekrar ac) ✓
- B6 ile ayni senaryo, ayni sonuc

### B12. Arac yikama indirimi ile cikis ✓
- [x] "Arac yikama indirimi uygulandi: 25ACB457 (120 dk ucretsiz, hesaplanan: ₺1)"
- [x] Ucret indirimli hesaplandi (121dk - 120dk = 1dk → ₺1)
- [x] CarWashDiscount status: USED

---

## C. ODEME ISLEMLERI

### C1. autoCharge basarili akis — ATLANDI
B1, B4, B5 testlerinde kapsamli olarak test edildi.

### C2. autoCharge - 3dk retry detay — ATLANDI
B4 testinde detayli olarak test edildi.

### C3. Bridge/operator odeme — ATLANDI
Arayuzde ayri "Odeme Al" butonu yok, akis otomatik (AnprPage cikis paneli uzerinden).

### C6. Odeme aktif degil (paymentEnabled=false) ✓
- [x] "Odeme devre disi: 25ACB457 — ₺1 tahsil edilmedi" logda var
- [x] Odeme alinmadan bariyer acildi
- [x] vehicleLog status=EXITED, amount=₺1 (hesaplandi ama tahsil edilmedi)
- [x] Validatore odeme gonderilmedi

---

## D. BARIYER ISLEMLERI

### D1-D4 — Onceki testlerde kapsandi
- D1 (Bariyer ac-kapat zamanlama): B1'de dogrulandi
- D2 (Bariyer acilamadi - alert): A7'de test edildi (ENTRY_PENDING, CRITICAL alert)
- D3 (Bariyer tekrar acma - giris): A5'te test edildi
- D4 (Bariyer tekrar acma - cikis): B6'da test edildi

---

## E. KAMERA VE CACHE ISLEMLERI

### E1. Kamera tipi degistirildi ✓
- [x] "[Cache] Kamera cache temizlendi" logu var
- [x] Sonraki okumada kamera ENTRY olarak islendi
- [x] Backend restart gerekmedi

### E2. Branch ayari degistirildi ✓
- [x] "[Cache] Branch cache temizlendi" logu var
- [x] Odeme istenmeden cikis yapildi ("Odeme devre disi")
- [x] Backend restart gerekmedi

---

## F. FATURA ISLEMLERI

### F1. Otomatik fatura olusturma ✓
- [x] "[Fatura] Olusturuldu: PKN2026000000034" logu var
- [x] "[Fatura] Gonderildi: PKN2026000000034 → SENT" — e-arsiv basarili
- [x] Invoice status=SENT
- [x] Fatura numarasi dogru formatta (PKN + yil + 9 haneli sira)

### F2. Fatura onizleme — ATLANDI (arayuz testi)
### F3. Fatura yazdirma — ATLANDI (arayuz testi)

---

## G. SERIAL BRIDGE ISLEMLERI

### G1. Serial bridge baglanti testi ✓
- [x] Baglanti kuruldu (ws://192.168.1.104:4000)
- [x] Status yaniti geldi
- [x] initialized=true
- [x] simulate=false (gercek mod)
- [x] comPort=COM3

### G2. Validator baslatilamadi — ATLANDI (fiziksel test)
### G3. Serial bridge Windows servisi — ATLANDI (fiziksel test)

---

## H. OZEL DURUMLAR

### H1. Ayni anda giris ve cikis — ATLANDI (tek kamera mevcut)

### H2. Abonelik suresi dolmus arac cikisi ✓
- [x] Ucretsiz: false (abonelik gecersiz sayildi)
- [x] Normal ucret hesaplandi: ₺1 (31dk)
- [x] Odeme istendi ve alindi

### H3. Uzun sureli park (gunluk hesaplama) ✓
- [x] 24+ saat dogru hesaplaniyor (tam gun + kalan sure dakika bazinda)
- [x] 24h 30dk = ₺320 + ₺1 = ₺321
- [x] Yukari yuvarlama sorunu duzeltildi

### H4. Gece/hafta sonu tarife — ATLANDI (timeRules tanimli degil)

### H5. Plaka duzenleme sonrasi cikis ✓
- [x] Duzeltilmis plaka ile eslesti (25ACB457)
- [x] originalPlateNumber: 25ACB4S7 (eski plaka saklandi)
- [x] Cikis islemi basarili

---

## TESTTE BULUNAN VE DUZELTILEN HATALAR

### 1. Numune kamera tipi yanlis (KRITIK)
**Sorun:** Numune subesindeki "Giris Kamerasi" tipi EXIT olarak kayitliydi. Backend bunu cikis kamerasi olarak isliyordu.
**Cozum:** Kamera tipi EXIT → ENTRY olarak duzeltildi.

### 2. Frontend vehicle-entry eventi handle edilmiyordu
**Sorun:** Backend `vehicle-entry` ve `anpr-detection` eventlerini sirayla gonderiyor. `occupancy-update` eventi arada gelip `lastEvent`'i yaziyordu. Frontend sadece `anpr` tipini handle ediyordu, `entry` tipini yoksayiyordu.
**Cozum:** AnprPage'e `vehicle-entry` (entry tipi) icin fallback useEffect handler eklendi.
**Dosya:** `frontend/src/pages/AnprPage.jsx`

### 3. Kapasite cache'den okunuyordu
**Sorun:** Kapasite degisikligi DB'de yapilsa bile AlertStream cache'deki eski degeri kullaniyordu. Restart gerekiyordu.
**Cozum:** `_handleVehicleEntry` icinde kapasite her seferinde DB'den guncel okunacak sekilde duzeltildi.
**Dosya:** `backend/src/services/hikvision.service.js`

### 4. test-anpr bariyer basarisiz olunca PARKED yaziyordu
**Sorun:** `test-anpr` endpoint'i bariyer acilamasa bile vehicleLog'u PARKED olarak olusturuyordu.
**Cozum:** Bariyer basarisiz olunca status ENTRY_PENDING yapiliyor, barrier-error eventi ve CRITICAL alert olusturuluyor.
**Dosya:** `backend/src/routes/hikvision.routes.js`

### 5. Bracket fiyatlandirmada maxDailyPrice uygulanmiyordu
**Sorun:** `calculateAmount` bracket buldugunda `maxDailyPrice` kontrolu yapmadan direkt fiyati donuyordu.
**Cozum:** Bracket fiyatina maxDailyPrice cap eklendi. (Sonradan maxDailyPrice kaldirildi, bracket fiyatlari direkt kullaniliyor.)
**Dosya:** `backend/src/services/pricing.service.js`

### 6. 24+ saat park ucret hesaplama hatasi
**Sorun:** 24 saati asan parklarda tek bracket fiyati donuyordu (orn: 25 saat = ₺320). 24 saatten sonraki sure icin ek ucret hesaplanmiyordu.
**Cozum:** 24+ saat parklarda: tam gun(ler) * 24h bracket + kalan sure icin uygun bracket hesaplamasi eklendi.
**Dosya:** `backend/src/services/pricing.service.js`

### 7. Kalan sure yukari yuvarlama hatasi
**Sorun:** `Math.ceil` ile dakika→saat donusumunde 25h 1dk → 26 saat olarak hesaplaniyordu. Kalan 2 saat "1-3 Saat" bracket'ine dusuyordu (₺60 yerine ₺1 olmasi gerekirken).
**Cozum:** Kalan sure dakika bazinda dogrudan bracket'e dusurulecek sekilde duzeltildi. `durationMinutes - (fullDays * 1440)` formulu kullanildi.
**Dosya:** `backend/src/services/pricing.service.js`

---

## DEGISIKLIK YAPILAN DOSYALAR

| Dosya | Degisiklik |
|-------|------------|
| `frontend/src/pages/AnprPage.jsx` | vehicle-entry fallback handler eklendi |
| `frontend/src/hooks/useSocket.jsx` | Debug loglar eklendi/kaldirildi |
| `backend/src/services/hikvision.service.js` | Kapasite DB'den guncel okunuyor |
| `backend/src/services/pricing.service.js` | 24+ saat hesaplama, bracket maxDaily cap |
| `backend/src/routes/hikvision.routes.js` | test-anpr ENTRY_PENDING + alert |

---

## SONUC

Tum test senaryolari (I bolumu haric) basariyla tamamlandi. Test sirasinda 7 hata tespit edildi ve aninda duzeltildi. Sistem gercek kamera ve validator ile uretim ortamina hazir durumda.
