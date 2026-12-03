# ParkNet Test Senaryolari

---

## A. GIRIS ISLEMLERI

---

### A1. Normal giris (abone olmayan arac)
**On kosul:** Arac otoparkta degil, abone degil, ucretsiz plaka degil
**Adimlar:**
1. Arayuzden Numune subesini sec
2. Kamerayi giris (ENTRY) olarak ayarla
3. 25ACB457 plakali araci kamera onune getir
4. Kameranin plakayi okumesini bekle

**Kontrol listesi:**
- [ ] Logda "Plaka algilandi: 25ACB457 (Giris Kamerasi - Numune)" mesaji var mi?
- [ ] Logda "Giris bariyeri aciliyor" mesaji var mi?
- [ ] Logda "Bariyer acildi" mesaji var mi?
- [ ] Logda "Bariyer kapatildi" mesaji 10sn sonra var mi?
- [ ] Arayuzde "Son Olaylar" bolumunde giris kaydi gorunuyor mu?
- [ ] Veritabaninda vehicleLog kaydi status=PARKED olarak olusturuldu mu?
- [ ] Arayuzde "Aktif Araclar" listesinde 25ACB457 gorunuyor mu?

**Basarisiz durumlar:**
- Bariyer acilmadi → ENTRY_PENDING kaydi olusur, barrier-error eventi gelir
- Plaka okunamadi → Log yok, islem yapilmadi

---

### A2. Abone arac girisi
**On kosul:** 25ACB457 plakasi Numune subesine abone (ACTIVE, suresi dolmamis)
**Adimlar:**
1. Arayuzden Aboneler sayfasina git, 25ACB457 icin aktif abonelik oldugundan emin ol
2. Araci giris kamerasina okut

**Kontrol listesi:**
- [ ] Giris kaydi olusturuldu mu? (isSubscriber=true)
- [ ] Bariyer acildi mi?
- [ ] Arayuzde abone bilgisi (isim) gorunuyor mu?
- [ ] subscriberId alani dolu mu?
- [ ] Abone tarifesi atandi mi? (tariffId = abonenin tarifi)

---

### A3. Ucretsiz plaka girisi
**On kosul:** 25ACB457 ucretsiz plaka listesinde (isActive=true)
**Adimlar:**
1. Arayuzden Ucretsiz Plakalar sayfasinda 25ACB457 oldugunu dogrula
2. Araci giris kamerasina okut

**Kontrol listesi:**
- [ ] Giris kaydi olusturuldu mu? (isSubscriber=true)
- [ ] Bariyer acildi mi?
- [ ] Logda ucretsiz plaka bilgisi var mi?

---

### A4. Kapasite dolu - giris reddi
**On kosul:** Numune kapasitesi 1, iceride 1 arac var
**Adimlar:**
1. Arayuzden Numune kapasitesini 1 yap
2. Bir arac iceri girmis olsun (PARKED)
3. Ikinci araci giris kamerasina okut

**Kontrol listesi:**
- [ ] Logda "kapasitesi dolu" mesaji var mi?
- [ ] Bariyer acilmadi mi?
- [ ] capacity-full eventi geldi mi?
- [ ] Ikinci arac icin giris kaydi olusturulmadi mi?

**Temizlik:** Kapasiteyi eski degerine geri al

---

### A5. Arac zaten iceride - bariyer tekrar acma
**On kosul:** 25ACB457 PARKED durumunda (zaten iceride)
**Adimlar:**
1. Once A1 senaryosu ile araci iceri al
2. Bariyer kapandiktan sonra ayni araci tekrar giris kamerasina okut

**Kontrol listesi:**
- [ ] Logda "zaten iceride (PARKED) — giris bariyeri tekrar aciliyor" mesaji var mi?
- [ ] Bariyer tekrar acildi mi?
- [ ] Yeni giris kaydi olusturulmadi mi? (hala tek PARKED kayit)
- [ ] 10sn sonra bariyer kapandi mi?

---

### A6. Bariyer acildi ama arac giremedi - tekrar okuma
**On kosul:** A1 ile giris yapildi, bariyer acildi ve kapandi, arac iceri girmedi
**Adimlar:**
1. A1 senaryosunu baslat
2. Bariyer acildi, 10sn bekle, bariyer kapandi
3. Araci tekrar kameraya okut (arac hala disarida)

**Kontrol listesi:**
- [ ] Bariyer tekrar acildi mi?
- [ ] Yeni giris kaydi olusturulmadi mi?
- [ ] Mevcut kayit hala PARKED mi?

---

### A7. Bariyer acilamadi - ENTRY_PENDING
**On kosul:** Kamera/bariyer iletisimi kesilmis (kamera IP yanlis veya kapalı)
**Adimlar:**
1. Kameranin IP adresini yanlis bir IP ile degistir (arayuzden)
2. Araci kameraya okut (AlertStream calismaz, test-anpr kullan)

**Kontrol listesi:**
- [ ] Logda "Giris bariyeri acilamadi" mesaji var mi?
- [ ] vehicleLog status=ENTRY_PENDING mi?
- [ ] barrier-error eventi geldi mi?
- [ ] CRITICAL alert olusturuldu mu?

**Temizlik:** Kamera IP'sini geri duzelt

---

### A8. Cift plaka okuma engelleme (15sn dedup)
**On kosul:** Arac iceride degil
**Adimlar:**
1. Araci kameraya okut
2. 5sn icinde tekrar okut (kamera onunde birak)

**Kontrol listesi:**
- [ ] Sadece 1 giris kaydi olusturuldu mu?
- [ ] Logda "mukerrer atlandi" mesaji var mi?
- [ ] Bariyer sadece 1 kez acildi mi?

---

### A9. Arka plaka korumasi
**On kosul:** 25ACB457 az once (120sn icinde) cikis yapmis
**Adimlar:**
1. Once arac cikis yapsin (B1 senaryosu)
2. 30sn icinde ayni plaka giris kamerasinda okunuyor (arka plaka)

**Kontrol listesi:**
- [ ] Logda "arka plaka" veya "EXIT cikis yoksayildi" mesaji var mi?
- [ ] Yeni giris kaydi olusturulmadi mi?
- [ ] 120sn bekledikten sonra giris yapilabiliyor mu?

---

## B. CIKIS ISLEMLERI

---

### B1. Normal cikis - odeme basarili
**On kosul:** 25ACB457 PARKED durumunda, kamera EXIT olarak ayarli, validatorbagli
**Adimlar:**
1. Kamerayi EXIT olarak ayarla (arayuzden)
2. Araci cikis kamerasina okut
3. Validatorde odeme bekleniyor mesaji gorulecek
4. 5sn icinde karti validatore okut

**Kontrol listesi:**
- [ ] Logda "Arac cikisi: 25ACB457 <- Numune (Sure: Xdk, Tutar: ₺Y)" mesaji var mi?
- [ ] Logda "Otomatik odeme baslatildi: ₺Y" mesaji var mi?
- [ ] Logda "[SerialBridgeClient] Baglandi: ws://192.168.1.104:4000, debit: ₺Y" mesaji var mi?
- [ ] Logda "Otomatik odeme basarili" mesaji var mi?
- [ ] Logda "Bariyer acildi" mesaji var mi?
- [ ] Logda "Bariyer kapatildi" mesaji 10sn sonra var mi?
- [ ] vehicleLog status=EXITED mi?
- [ ] Payment kaydi COMPLETED mi?
- [ ] Fatura olusturuldu mu? (Invoice QUEUED → SENT)
- [ ] Arayuzde "Hareketler" listesinde cikis kaydi gorunuyor mu?

---

### B2. Abone arac cikisi (ucretsiz)
**On kosul:** 25ACB457 abone, PARKED durumunda, kamera EXIT
**Adimlar:**
1. Abone araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Ucret: ₺0 mi?
- [ ] Odeme istenmeden bariyer direkt acildi mi?
- [ ] vehicleLog status=EXITED, amount=0 mi?
- [ ] Payment kaydi FREE olarak olusturuldu mu?
- [ ] Validatore odeme gonderilmedi mi?

---

### B3. Ucretsiz plaka cikisi
**On kosul:** 25ACB457 ucretsiz plaka, PARKED durumunda
**Adimlar:** B2 ile ayni
**Kontrol listesi:** B2 ile ayni

---

### B4. Cikis - kart okutulmadi (3dk retry)
**On kosul:** 25ACB457 PARKED, kamera EXIT, validator bagli
**Adimlar:**
1. Araci cikis kamerasina okut
2. Validatorde odeme bekleniyor — KART OKUTMA
3. 5sn bekle → timeout → tekrar deniyor
4. 3dk boyunca kart okutma

**Kontrol listesi:**
- [ ] Logda "odeme denemesi #1 basarisiz (Bakiye dusme basarisiz (kod: 1))" var mi?
- [ ] Logda "Xsn kaldi, tekrar deneniyor..." var mi?
- [ ] Her 7sn'de bir yeni deneme yapiliyor mu? (5sn debit + 2sn bekleme)
- [ ] Validatorde odeme ekrani her denemede tekrar geliyor mu?

---

### B5. Cikis - 3dk retry icinde kart okutuldu
**On kosul:** B4 senaryosu devam ediyor
**Adimlar:**
1. B4 devam ederken karti validatore okut

**Kontrol listesi:**
- [ ] Logda "Otomatik odeme basarili" mesaji var mi?
- [ ] Bariyer acildi mi?
- [ ] vehicleLog status=EXITED mi?
- [ ] Fatura olusturuldu mu?
- [ ] Retry dongusu durdu mu? (yeni deneme yok)

---

### B6. Bariyer kapandi - arac cikamadi - tekrar okuma
**On kosul:** Odeme alindi, bariyer acildi ve 10sn sonra kapandi, arac cikmadi
**Adimlar:**
1. B1 senaryosunu tamamla (odeme alindi, bariyer acildi)
2. 10sn bekle → bariyer kapandi
3. Araci tekrar cikis kamerasina okut

**Kontrol listesi:**
- [ ] Logda "odemesi yapilmis" + "bariyer tekrar aciliyor" mesaji var mi?
- [ ] Bariyer tekrar acildi mi?
- [ ] Yeni odeme ALINMADI mi? (tekrar ucret cekilmedi)
- [ ] vehicleLog hala ayni kayit mi? (yeni kayit olusturulmadi)

---

### B7. PAYMENT_PENDING - kamera tekrar okudu (autoCharge calisiyor)
**On kosul:** Cikis basladi, autoCharge 3dk retry devam ediyor
**Adimlar:**
1. B4 senaryosu devam ederken (kart okutulmadi, retry devam ediyor)
2. Kamera ayni plakayi tekrar okuyor (15sn dedup sonrasi)

**Kontrol listesi:**
- [ ] Logda "autoCharge zaten calisiyor, yoksayildi" mesaji var mi?
- [ ] Ikinci autoCharge tetiklenmedi mi?
- [ ] Validatorde odeme ekrani kesilmedi mi?

---

### B8. PAYMENT_PENDING - autoCharge bitti, kamera tekrar okudu
**On kosul:** 3dk retry bitti, odeme alinamadi, status PAYMENT_PENDING
**Adimlar:**
1. 3dk retry suresinin bitmesini bekle
2. Araci tekrar cikis kamerasina okut

**Kontrol listesi:**
- [ ] Logda "PAYMENT_PENDING — odeme tekrar deneniyor (₺X)" mesaji var mi?
- [ ] Ucret yeniden hesaplandi mi? (giris saatinden su ana kadar)
- [ ] Yeni autoCharge basladi mi?
- [ ] Validatorde odeme ekrani geldi mi?

---

### B9. PAYMENT_PENDING - giris kamerasinda okundu
**On kosul:** Arac PAYMENT_PENDING durumunda, kamera ENTRY
**Adimlar:**
1. Kamerayi ENTRY olarak ayarla
2. PAYMENT_PENDING aracin plakasini giris kamerasina okut

**Kontrol listesi:**
- [ ] Logda "PAYMENT_PENDING borcu var — giris bariyeri aciliyor" mesaji var mi?
- [ ] Giris bariyeri acildi mi? (arac iceri girmeye calisiyor)
- [ ] Yeni giris kaydi olusturulmadi mi?
- [ ] autoCharge tetiklenmedi mi?

---

### B10. Cift cikis engelleme (EXITING atomic lock)
**On kosul:** 25ACB457 PARKED, 2 farkli cikis kamerasi ayni anda okuyor
**Adimlar:**
1. test-anpr ile ayni anda 2 cikis istegi gonder (veya BOTH kamera ile test et)

**Kontrol listesi:**
- [ ] Sadece 1 cikis islemi yapildi mi?
- [ ] Logda "cikis zaten isleniyor — yoksayildi" mesaji var mi?
- [ ] Tek odeme alindi mi?

---

### B11. Giris kaydi olmadan cikis (EXITED + odemeli → bariyer tekrar ac)
**On kosul:** Arac son 10dk icinde cikis yapmis (EXITED + COMPLETED odeme), yeni giris yok
**Adimlar:**
1. Once B1 ile normal cikis yap
2. 5dk icinde ayni plakayi cikis kamerasina okut (yeni giris yapmadan)

**Kontrol listesi:**
- [ ] Logda "odemesi yapilmis (EXITED), bariyer tekrar aciliyor" mesaji var mi?
- [ ] Bariyer acildi mi?
- [ ] Yeni kayit olusturulmadi mi?
- [ ] Yeni odeme alinmadi mi?

---

### B12. Arac yikama indirimi ile cikis
**On kosul:** 25ACB457 icin aktif arac yikama indirimi var (freeMinutes=120)
**Adimlar:**
1. Arayuzden arac yikama indirimi olustur (25ACB457, Numune, 120dk)
2. Araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Logda "Arac yikama indirimi uygulandi" mesaji var mi?
- [ ] Ucret indirimli hesaplandi mi? (120dk ucretsiz)
- [ ] CarWashDiscount status=USED oldu mu?

---

## C. ODEME ISLEMLERI

---

### C1. autoCharge basarili akis
**On kosul:** Cikis tetiklendi, validator bagli, kart hazir
**Adimlar:**
1. Cikis kamerasina araci okut
2. Validatorde odeme ekrani geldikten sonra karti hemen okut

**Kontrol listesi:**
- [ ] Logda "SerialBridgeClient Baglandi" mesaji var mi?
- [ ] Logda "Otomatik odeme basarili: ₺X — Kart: YYYY, Bariyer: ACILDI" var mi?
- [ ] Payment tablosunda COMPLETED kayit var mi?
- [ ] vehicleLog status=EXITED mi?
- [ ] Bariyer acildi ve 10sn sonra kapandi mi?

---

### C2. autoCharge - 3dk retry detay
**On kosul:** Validator bagli, kart okutulmuyor
**Adimlar:**
1. Cikis kamerasina araci okut
2. Kart okutma — validatorde bekle
3. 3dk boyunca log takip et

**Kontrol listesi:**
- [ ] Her ~7sn'de bir yeni deneme yapiliyor mu?
- [ ] Deneme sayaci artıyor mu? (#1, #2, #3...)
- [ ] Kalan sure dogru gosteriliyor mu? ("Xsn kaldi")
- [ ] Her denemede "odeme zaten alinmis mi" kontrolu yapiliyor mu?
- [ ] 3dk sonunda "sure doldu" hatasi mi var?
- [ ] Status PAYMENT_PENDING mi? (PARKED'a donmedi)

---

### C3. Bridge/operator odeme (recordExternalPayment)
**On kosul:** Arac PAYMENT_PENDING veya EXITING durumunda
**Adimlar:**
1. Arayuzden araci sec
2. "Odeme Al" butonuna bas
3. Frontend serial bridge uzerinden odeme al

**Kontrol listesi:**
- [ ] Logda "Bridge odeme kaydi: ₺X" mesaji var mi?
- [ ] vehicleLog status=EXITED mi?
- [ ] Bariyer acildi mi?
- [ ] Payment tablosunda COMPLETED kayit var mi?
- [ ] Fatura olusturuldu mu?

---

### C4. autoCharge ve bridge odeme carpisması
**On kosul:** autoCharge 3dk retry devam ediyor
**Adimlar:**
1. B4 senaryosu devam ederken (autoCharge retry)
2. Arayuzden veya farkli kanaldan odeme al (recordExternalPayment)

**Kontrol listesi:**
- [ ] Bridge odeme basarili oldu mu?
- [ ] autoCharge sonraki denemede "odeme arada alinmis" deyip durdu mu?
- [ ] vehicleLog status=EXITED mi? (autoCharge PAYMENT_PENDING'e geri almadi)
- [ ] Tek odeme alindi mi? (cift odeme yok)

---

### C5. Cift odeme engelleme
**On kosul:** Arac icin COMPLETED odeme zaten var
**Adimlar:**
1. B1 ile cikis yap (odeme alindi)
2. Tekrar odeme almaya calis (recordExternalPayment)

**Kontrol listesi:**
- [ ] "Bu arac icin odeme zaten alinmis" hatasi geldi mi?
- [ ] Ikinci odeme olusturulmadi mi?

---

### C6. Odeme aktif degil (paymentEnabled=false)
**On kosul:** Numune subesinde paymentEnabled=false
**Adimlar:**
1. Arayuzden Numune icin "Odeme Aktif" kapatir
2. Araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Logda "Odeme devre disi" mesaji var mi?
- [ ] Odeme alinmadan bariyer acildi mi?
- [ ] vehicleLog status=EXITED, amount=₺X (hesaplandi ama tahsil edilmedi)?
- [ ] Validatore odeme gonderilmedi mi?

**Temizlik:** paymentEnabled=true yap

---

## D. BARIYER ISLEMLERI

---

### D1. Bariyer ac-kapat zamanlama (10sn)
**On kosul:** Kamera ve bariyer bagli
**Adimlar:**
1. Herhangi bir giris veya cikis islemi baslat
2. Kronometre ile sureyi olc

**Kontrol listesi:**
- [ ] "Bariyer acildi" logu var mi?
- [ ] Tam 10sn sonra "Bariyer kapatildi" logu var mi?
- [ ] Fiziksel bariyer gercekten acildi ve kapandi mi?

---

### D2. Bariyer acilamadi - alert
**On kosul:** Kamera IP yanlis veya bariyer fiziksel arizali
**Adimlar:**
1. Kamera baglantisini kes veya IP degistir
2. test-anpr ile giris/cikis dene

**Kontrol listesi:**
- [ ] Logda "Bariyer acilamadi" mesaji var mi?
- [ ] barrier-error eventi geldi mi?
- [ ] CRITICAL alert olusturuldu mu?
- [ ] Arayuzde uyari gorunuyor mu?

---

### D3. Bariyer tekrar acma - giris (PARKED arac)
**On kosul:** Arac PARKED ama bariyer kapanmis
**Adimlar:**
1. A1 ile giris yap, bariyer kapanmasini bekle
2. Ayni araci tekrar giris kamerasina okut

**Kontrol listesi:**
- [ ] Bariyer tekrar acildi mi?
- [ ] Yeni kayit olusturulmadi mi?
- [ ] 10sn sonra tekrar kapandi mi?

---

### D4. Bariyer tekrar acma - cikis (odeme yapilmis)
**On kosul:** Odeme alindi, bariyer acildi ve kapandi, arac cikmadi
**Adimlar:**
1. B1 ile cikis yap, odeme alindi, bariyer kapanmasini bekle
2. Ayni araci tekrar cikis kamerasina okut

**Kontrol listesi:**
- [ ] Odeme kontrolu yapildi mi? (COMPLETED)
- [ ] Bariyer tekrar acildi mi?
- [ ] Yeni odeme alinmadi mi?
- [ ] 10sn sonra tekrar kapandi mi?

---

## E. KAMERA VE CACHE ISLEMLERI

---

### E1. Kamera tipi degistirildi
**On kosul:** Kamera ENTRY olarak calisiyor
**Adimlar:**
1. Arayuzden kamera tipini EXIT olarak degistir
2. Araci kameraya okut (backend restart YAPMADAN)

**Kontrol listesi:**
- [ ] Logda "[Cache] Kamera cache temizlendi" mesaji var mi?
- [ ] Sonraki okumada kamera EXIT olarak islendi mi?
- [ ] Backend restart gerekmedi mi?

---

### E2. Branch ayari degistirildi
**On kosul:** Numune paymentEnabled=true
**Adimlar:**
1. Arayuzden Numune icin paymentEnabled=false yap
2. Araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Logda "[Cache] Branch cache temizlendi" mesaji var mi?
- [ ] Odeme istenmeden cikis yapildi mi?

**Temizlik:** paymentEnabled=true yap

---

### E3. Gate serialBridgeUrl degistirildi
**On kosul:** Gate URL eski IP'ye isaret ediyor
**Adimlar:**
1. Arayuzden gate URL'sini degistir (ornek: ws://192.168.1.105:4000)
2. Cikis yap

**Kontrol listesi:**
- [ ] Logda "[Cache] Tum kamera cache temizlendi" mesaji var mi?
- [ ] autoCharge yeni URL'ye baglandi mi?

**Temizlik:** Gate URL'yi geri duzelt

---

### E4. AlertStream baglantisi koptu - yeniden baglanti
**On kosul:** Kamera calisiyor, AlertStream bagli
**Adimlar:**
1. Kamera IP'sini gecici olarak degistir (baglanti kopacak)
2. 10sn bekle
3. Kamera IP'sini geri duzelt

**Kontrol listesi:**
- [ ] Logda "AlertStream baglanti hatasi" mesaji var mi?
- [ ] Exponential backoff ile yeniden baglanti deneniyor mu? (10s → 30s → 60s)
- [ ] Baglanti tekrar kuruldugunda "AlertStream baglandi" mesaji var mi?

---

## F. FATURA ISLEMLERI

---

### F1. Otomatik fatura olusturma
**On kosul:** Odeme alindi (abone degil), IZIBIZ ayarlari dogru
**Adimlar:**
1. B1 senaryosu ile cikis yap (odeme alindi)
2. Faturalar sayfasini ac

**Kontrol listesi:**
- [ ] Logda "[Fatura] Olusturuldu: PKNXXXXXXXXX" mesaji var mi?
- [ ] Logda "[IZIBIZ] E-Arsiv fatura gonderildi" mesaji var mi?
- [ ] Invoice tablosunda status=SENT kayit var mi?
- [ ] Fatura numarasi dogru formatta mi? (PKN + yil + 9 haneli sira)

---

### F2. Fatura onizleme
**On kosul:** En az 1 fatura olusturulmus
**Adimlar:**
1. Faturalar sayfasina git
2. Fatura satirindaki goz ikonuna tikla

**Kontrol listesi:**
- [ ] Fatura onizleme modali acildi mi?
- [ ] Fatura HTML olarak dogru goruntuleniyor mu?
- [ ] Tutar, plaka, tarih bilgileri dogru mu?
- [ ] iframe X-Frame-Options hatasi yok mu?

---

### F3. Fatura yazdirma
**On kosul:** F2 modali acik
**Adimlar:**
1. "Yazdir" butonuna tikla

**Kontrol listesi:**
- [ ] Tarayici yazdir diyalogu acildi mi?
- [ ] Yazdirilacak sayfa fatura icerigi mi?

---

## G. SERIAL BRIDGE ISLEMLERI

---

### G1. Serial bridge baglanti testi
**On kosul:** Serial bridge 192.168.1.104:4000'da calisiyor
**Adimlar:**
1. Backend logunu kontrol et veya tarayici F12'den test et:
   ```javascript
   const ws = new WebSocket('ws://192.168.1.104:4000');
   ws.onopen = () => { ws.send(JSON.stringify({type:'status'})); };
   ws.onmessage = (e) => console.log(JSON.parse(e.data));
   ```

**Kontrol listesi:**
- [ ] Baglanti kuruldu mu?
- [ ] Status yaniti geldi mi? (initialized, comPort, simulate)
- [ ] initialized=true mi?
- [ ] simulate=false mi? (gercek mod)

---

### G2. Validator baslatilamadi
**On kosul:** COM portu yanlis veya USB-Serial adaptor takilmamis
**Adimlar:**
1. Serial bridge'i yanlis COM port ile baslat

**Kontrol listesi:**
- [ ] "Validator baslatilamadi" hatasi var mi?
- [ ] initialized=false mu?
- [ ] WebSocket baglantisi hala calisiyor mu? (port 4000 dinliyor)

---

### G3. Serial bridge Windows servisi
**On kosul:** NSSM ile servis kurulmus
**Adimlar:**
1. PC'yi yeniden baslat
2. `sc query ParkNetSerialBridge` calistir

**Kontrol listesi:**
- [ ] Servis STATE=RUNNING mi?
- [ ] Port 4000 dinleniyor mu? (`netstat -ano | findstr :4000`)
- [ ] Backend serial bridge'e baglanabiliyor mu?

---

## H. OZEL DURUMLAR

---

### H1. Ayni anda giris ve cikis (farkli araclar)
**On kosul:** 2 farkli kamera (ENTRY + EXIT), 2 farkli arac
**Adimlar:**
1. Arac A giris kamerasina, Arac B cikis kamerasina ayni anda okut
2. (test-anpr ile simule edilebilir)

**Kontrol listesi:**
- [ ] Her iki islem de bagimsiz tamamlandi mi?
- [ ] Arac A giris kaydi olusturuldu mu?
- [ ] Arac B cikis islemi basladi mi?
- [ ] Islemler birbirini etkilemedi mi?

---

### H2. Abonelik suresi dolmus arac cikisi
**On kosul:** 25ACB457 abone olarak girmis, ama abonelik suresi cikis aninda dolmus
**Adimlar:**
1. Abone araci iceri al
2. Abonelik bitis tarihini gecmis tarihe cek (arayuzden veya DB'den)
3. Araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Logda abonelik gecersiz mesaji var mi?
- [ ] Normal ucret hesaplandi mi? (abone ucreti degil)
- [ ] Odeme istendi mi? (ucretsiz gecis degil)

---

### H3. Uzun sureli park (gunluk maksimum ucret)
**On kosul:** Tarife maxDailyPrice tanimli, arac 24+ saat park etmis
**Adimlar:**
1. Giris kaydi olustur (entryTime'i 25 saat oncesine cek)
2. Cikis yap

**Kontrol listesi:**
- [ ] Hesaplanan ucret maxDailyPrice'i gecmedi mi?
- [ ] Dogru ucret hesaplandi mi?

---

### H4. Gece/hafta sonu tarife (zaman kurallari)
**On kosul:** Tarife timeRules tanimli (ornek: gece 20:00-07:00 farkli ucret)
**Adimlar:**
1. Giris ve cikis saatlerini farkli zaman dilimlerine denk getir
2. Ucret hesaplamasini kontrol et

**Kontrol listesi:**
- [ ] Zaman kuralina gore dogru ucret hesaplandi mi?
- [ ] Birden fazla zaman dilimine denk gelen park icin dogru toplam mi?

---

### H5. Plaka duzenleme sonrasi cikis
**On kosul:** Giris yapilmis, plaka yanlis okunmus
**Adimlar:**
1. Arayuzden aktif araclar listesinde plakayi duzenle
2. Duzeltilmis plaka ile cikis yap

**Kontrol listesi:**
- [ ] Duzeltilmis plaka ile eslesti mi?
- [ ] originalPlateNumber alani eski plakayi sakladi mi?
- [ ] Cikis islemi basarili mi?

---

## I. KENAR DURUMLAR VE RACE CONDITION'LAR (KRITIK)

---

### I1. Odeme alindi ama bariyer acilamadi [CRITICAL]
**On kosul:** Validator bagli, bariyer fiziksel arizali veya kamera IP yanlis
**Adimlar:**
1. Araci cikis kamerasina okut
2. Karti validatore okut (odeme alinsin)
3. Bariyer acilmasin (kamera baglantisi kesilmis)

**Kontrol listesi:**
- [ ] Payment status=COMPLETED mi?
- [ ] vehicleLog status ne? (PARKED mi kaldi, EXITED mi oldu?)
- [ ] CRITICAL alert olusturuldu mu?
- [ ] Operator bilgilendirildi mi?
- [ ] Arac tekrar kameraya okunursa bariyer tekrar deneniyor mu?

---

### I2. Serial bridge crash - cifte odeme riski [CRITICAL]
**On kosul:** Serial bridge calisiyor, arac cikista
**Adimlar:**
1. autoCharge validatore odeme gonderdi
2. Kullanici karti okuttu
3. Serial bridge tam o anda crash oldu (response donmedi)
4. Backend timeout → retry → tekrar debit gonderdi

**Kontrol listesi:**
- [ ] Cifte odeme olustu mu?
- [ ] Payment tablosunda tek COMPLETED kayit mi var?
- [ ] Validatorde 2 kez para cekildi mi?

---

### I3. Iki kameradan ayni anda giris (race condition) [HIGH]
**On kosul:** BOTH kamera veya 2 ENTRY kamera, ayni plaka ayni anda okunuyor
**Adimlar:**
1. test-anpr ile ayni anda 2 giris istegi gonder (farkli tab'lardan)

**Kontrol listesi:**
- [ ] Sadece 1 giris kaydi olusturuldu mu?
- [ ] vehicleLog tablosunda cift PARKED kayit var mi?
- [ ] Doluluk sayisi dogru mu?

---

### I4. Ucretsiz plaka deaktif edildi - arac cikista [HIGH]
**On kosul:** Arac free plate ile girmis, sonra admin free plate'i deaktif etmis
**Adimlar:**
1. Free plate ile giris yap
2. Ucretsiz plakalar sayfasindan plakayi deaktif et
3. Araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Ucret hesaplandi mi? (ucretsiz degil artik)
- [ ] Yoksa giristeki free durumu korundu mu?
- [ ] Musteri magdur oldu mu?

---

### I5. Tarife degisti - arac hala iceride [HIGH]
**On kosul:** Arac PARKED, giris aninda tarife farkli
**Adimlar:**
1. Araci iceri al (tarife: ₺10/saat)
2. Arayuzden tarifeyi ₺20/saat olarak degistir
3. Araci cikis yap

**Kontrol listesi:**
- [ ] Hangi tarife uygulandi? Giris anindaki mi, cikis anindaki mi?
- [ ] Musteri hakli mi haksiz mi?

---

### I6. Branch deaktif edildi - araclar iceride [HIGH]
**On kosul:** Iceride araclar var, admin subeyi deaktif etti
**Adimlar:**
1. Arac iceri girmis olsun
2. Subeler sayfasindan subeyi deaktif et
3. Araci cikis kamerasina okut

**Kontrol listesi:**
- [ ] Cikis islemi calisti mi?
- [ ] Odeme alindi mi?
- [ ] Muhasebe kaydi dogru mu?

---

### I7. Gece yarisi gecisi - ucret hesaplamasi [MEDIUM]
**On kosul:** Arac 23:55'te girmis, 00:05'te cikiyor, zaman kuralli tarife var
**Adimlar:**
1. Giris kaydini 23:55'e ayarla (DB'den entryTime degistir)
2. 00:05'te cikis yap

**Kontrol listesi:**
- [ ] Gece ve gunduz tarifeleri dogru uygulandilar mi?
- [ ] 10 dakikalik park icin dogru ucret hesaplandi mi?

---

### I8. Kamera yanlis plaka okudu sonra dogru okudu [MEDIUM]
**On kosul:** Kamera ayni araci 2 farkli plaka olarak okuyor
**Adimlar:**
1. Kamera "25ACB457" okudu → giris kaydi olustu
2. 3sn sonra kamera "25ACB458" okudu (ayni arac, OCR hatasi)

**Kontrol listesi:**
- [ ] 2 farkli giris kaydi olusturuldu mu?
- [ ] Doluluk sayisi yanlis mi? (1 arac = 2 kayit)
- [ ] Operator farkedebilir mi?

---

### I9. Payment + Status update atomik degil [CRITICAL]
**On kosul:** Odeme basarili, DB yogun
**Adimlar:**
1. Cikis yap, odeme alindi
2. payment.create basarili olsun
3. vehicleLog.update basarisiz olsun (DB connection lost)

**Kontrol listesi:**
- [ ] Payment COMPLETED ama vehicleLog hala EXITING/PAYMENT_PENDING mi?
- [ ] Arac tekrar okunursa ne olur?
- [ ] Cifte odeme riski var mi?

---

### I10. 3dk retry - network latency ile cifte odeme [CRITICAL]
**On kosul:** autoCharge retry devam ediyor, network yavas
**Adimlar:**
1. Retry #1: debit gonderildi, 15sn timeout, basarisiz sayildi
2. Retry #2: yeni debit gonderildi
3. Retry #1'in cevabi gec geldi (network recovery) - aslinda basarili

**Kontrol listesi:**
- [ ] 2 basarili odeme oldu mu?
- [ ] Payment tablosunda cift COMPLETED var mi?
- [ ] Validatorden 2 kez para cekildi mi?

---

## TEST OZET TABLOSU

| # | Senaryo | Sonuc | Notlar |
|---|---------|-------|--------|
| A1 | Normal giris | [ ] Basarili / [ ] Basarisiz | |
| A2 | Abone girisi | [ ] Basarili / [ ] Basarisiz | |
| A3 | Ucretsiz plaka girisi | [ ] Basarili / [ ] Basarisiz | |
| A4 | Kapasite dolu reddi | [ ] Basarili / [ ] Basarisiz | |
| A5 | Zaten iceride - bariyer tekrar | [ ] Basarili / [ ] Basarisiz | |
| A6 | Bariyer kapandi - tekrar ac | [ ] Basarili / [ ] Basarisiz | |
| A7 | Bariyer acilamadi | [ ] Basarili / [ ] Basarisiz | |
| A8 | Dedup (15sn) | [ ] Basarili / [ ] Basarisiz | |
| A9 | Arka plaka korumasi | [ ] Basarili / [ ] Basarisiz | |
| B1 | Normal cikis + odeme | [ ] Basarili / [ ] Basarisiz | |
| B2 | Abone cikisi (ucretsiz) | [ ] Basarili / [ ] Basarisiz | |
| B3 | Ucretsiz plaka cikisi | [ ] Basarili / [ ] Basarisiz | |
| B4 | Kart okutulmadi (3dk retry) | [ ] Basarili / [ ] Basarisiz | |
| B5 | Retry icinde kart okutuldu | [ ] Basarili / [ ] Basarisiz | |
| B6 | Bariyer kapandi - tekrar ac | [ ] Basarili / [ ] Basarisiz | |
| B7 | PAYMENT_PENDING - autoCharge aktif | [ ] Basarili / [ ] Basarisiz | |
| B8 | PAYMENT_PENDING - tekrar deneme | [ ] Basarili / [ ] Basarisiz | |
| B9 | PAYMENT_PENDING - giris kamerasi | [ ] Basarili / [ ] Basarisiz | |
| B10 | Cift cikis engelleme | [ ] Basarili / [ ] Basarisiz | |
| B11 | Kayit yok - odemeli tekrar ac | [ ] Basarili / [ ] Basarisiz | |
| B12 | Arac yikama indirimi | [ ] Basarili / [ ] Basarisiz | |
| C1 | autoCharge basarili | [ ] Basarili / [ ] Basarisiz | |
| C2 | autoCharge 3dk retry | [ ] Basarili / [ ] Basarisiz | |
| C3 | Bridge/operator odeme | [ ] Basarili / [ ] Basarisiz | |
| C4 | autoCharge + bridge carpisma | [ ] Basarili / [ ] Basarisiz | |
| C5 | Cift odeme engelleme | [ ] Basarili / [ ] Basarisiz | |
| C6 | Odeme kapali sube | [ ] Basarili / [ ] Basarisiz | |
| D1 | Bariyer 10sn zamanlama | [ ] Basarili / [ ] Basarisiz | |
| D2 | Bariyer hatasi - alert | [ ] Basarili / [ ] Basarisiz | |
| D3 | Bariyer tekrar ac (giris) | [ ] Basarili / [ ] Basarisiz | |
| D4 | Bariyer tekrar ac (cikis) | [ ] Basarili / [ ] Basarisiz | |
| E1 | Kamera tipi degistirme | [ ] Basarili / [ ] Basarisiz | |
| E2 | Branch ayari degistirme | [ ] Basarili / [ ] Basarisiz | |
| E3 | Gate URL degistirme | [ ] Basarili / [ ] Basarisiz | |
| E4 | AlertStream reconnect | [ ] Basarili / [ ] Basarisiz | |
| F1 | Otomatik fatura | [ ] Basarili / [ ] Basarisiz | |
| F2 | Fatura onizleme | [ ] Basarili / [ ] Basarisiz | |
| F3 | Fatura yazdirma | [ ] Basarili / [ ] Basarisiz | |
| G1 | Serial bridge baglanti | [ ] Basarili / [ ] Basarisiz | |
| G2 | Validator hatasi | [ ] Basarili / [ ] Basarisiz | |
| G3 | Windows servisi | [ ] Basarili / [ ] Basarisiz | |
| H1 | Ayni anda giris+cikis | [ ] Basarili / [ ] Basarisiz | |
| H2 | Abonelik suresi dolmus | [ ] Basarili / [ ] Basarisiz | |
| H3 | Gunluk maks ucret | [ ] Basarili / [ ] Basarisiz | |
| H4 | Zaman kurali tarife | [ ] Basarili / [ ] Basarisiz | |
| H5 | Plaka duzenleme | [ ] Basarili / [ ] Basarisiz | |
| I1 | Odeme alindi bariyer acilamadi | [ ] Basarili / [ ] Basarisiz | CRITICAL |
| I2 | Serial bridge crash cifte odeme | [ ] Basarili / [ ] Basarisiz | CRITICAL |
| I3 | Iki kameradan ayni anda giris | [ ] Basarili / [ ] Basarisiz | HIGH |
| I4 | Free plate deaktif cikista | [ ] Basarili / [ ] Basarisiz | HIGH |
| I5 | Tarife degisti arac iceride | [ ] Basarili / [ ] Basarisiz | HIGH |
| I6 | Branch deaktif araclar iceride | [ ] Basarili / [ ] Basarisiz | HIGH |
| I7 | Gece yarisi gecisi ucret | [ ] Basarili / [ ] Basarisiz | MEDIUM |
| I8 | Yanlis plaka okuma | [ ] Basarili / [ ] Basarisiz | MEDIUM |
| I9 | Payment+Status atomik degil | [ ] Basarili / [ ] Basarisiz | CRITICAL |
| I10 | Network latency cifte odeme | [ ] Basarili / [ ] Basarisiz | CRITICAL |
