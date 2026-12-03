# PARKNET OTOPARK YÖNETİM SİSTEMİ - GÜVENLİK POLİTİKASI BEYANI

---

**Kurum:** Erzurum Büyükşehir Belediyesi - ERTANSA  
**Sistem:** ParkNet Otopark Yönetim Sistemi  
**Tarih:** ../../2026  
**Doküman No:** PRKNT-GVN-2026-001  
**Versiyon:** 1.0  

---

## 1. SİSTEM TANITIMI

ParkNet, Erzurum Büyükşehir Belediyesi'ne bağlı 12 şube otoparkının merkezi olarak yönetilmesini sağlayan web tabanlı bir otopark yönetim sistemidir.

Sistem aşağıdaki temel işlevleri yerine getirmektedir:

- Araç giriş/çıkış takibi (ANPR kamera sistemi ile otomatik plaka tanıma)
- Otopark ücretlendirme ve ödeme işlemleri
- Abonelik yönetimi
- Bariyer kontrolü
- Raporlama ve istatistik

Abonelik ödemelerinin online olarak tahsil edilmesi amacıyla Halkbankası sanal POS entegrasyonu kullanılmaktadır.

---

## 2. ÖDEME VE KART VERİ GÜVENLİĞİ

### 2.1 Ödeme Yöntemi

ParkNet sistemi, online abonelik ödemeleri için **Halkbankası 3D Secure ortak ödeme sayfası (hosted payment page)** yöntemini kullanmaktadır.

### 2.2 Kart Bilgisi İşleme Beyanı

ParkNet sistemi, ödeme kartı bilgilerini (kart numarası, son kullanım tarihi, CVV/CVC) **hiçbir aşama ve ortamda**:

- **Almaz,**
- **İşlemez,**
- **Saklamaz,**
- **İletmez.**

Ödeme süreci aşağıdaki şekilde gerçekleşmektedir:

1. Abone, ParkNet üzerinden ödeme talebinde bulunur.
2. Sistem, aboneyi Halkbankası'nın güvenli 3D Secure ödeme sayfasına yönlendirir.
3. Abone, kart bilgilerini **yalnızca Halkbankası'nın sayfasında** girer.
4. Banka, ödeme işlemini gerçekleştirir ve sonucu (başarılı/başarısız) ParkNet sistemine bildirir.
5. ParkNet yalnızca işlem referans numarası ve ödeme durumu bilgisini alır ve kaydeder.

Bu yöntem, PCI-DSS (Payment Card Industry Data Security Standard) kapsamında **SAQ A** (Self-Assessment Questionnaire A) kategorisine uygundur. Kart verileri hiçbir zaman ParkNet altyapısına temas etmez.

### 2.3 Ödeme Kayıtları

Her ödeme işlemi için aşağıdaki bilgiler sistem veritabanında kayıt altına alınır:

- İşlem referans numarası
- Ödeme tutarı
- İşlem tarihi ve saati
- Ödeme durumu (başarılı/başarısız)
- Abone bilgisi (ad/soyad, plaka)

Bu kayıtlar denetim ve raporlama amaçlı saklanmakta olup, **kart bilgisi içermemektedir**.

---

## 3. MÜŞTERİ VERİLERİ KORUMA POLİTİKASI

### 3.1 Saklanan Kişisel Veriler

ParkNet sistemi, abonelik işlemleri kapsamında aşağıdaki kişisel verileri saklamaktadır:

| Veri | Amaç |
|------|------|
| Ad / Soyad | Abone kimliği |
| Telefon Numarası | İletişim |
| E-posta Adresi | Bildirim ve iletişim |
| Araç Plakası | Otopark giriş/çıkış eşleştirme |

### 3.2 KVKK Uyumu

Kişisel veriler, 6698 sayılı Kişisel Verilerin Korunması Kanunu (KVKK) kapsamında işlenmekte ve saklanmaktadır. Veriler yalnızca abonelik hizmetinin sunulması amacıyla kullanılmakta olup üçüncü taraflarla paylaşılmamaktadır.

### 3.3 Veri Erişim Kontrolü

Kişisel verilere erişim, aşağıdaki mekanizmalarla sınırlandırılmıştır:

- **Kimlik doğrulama:** Sisteme giriş JWT (JSON Web Token) tabanlı kimlik doğrulama ile yapılmaktadır. Token süresi 24 saat ile sınırlıdır.
- **Rol tabanlı yetkilendirme:** Kullanıcılar rollere ayrılmıştır (Admin, Yönetici, Operatör, Vezne). Her rol yalnızca yetkisi dahilindeki verilere erişebilir.
- **Şube izolasyonu:** Admin dışındaki kullanıcılar yalnızca kendi şubesine ait verileri görüntüleyebilir ve işleyebilir. Şubeler arası veri erişimi engellenmiştir.
- **Parola güvenliği:** Kullanıcı parolaları bcrypt algoritmasıyla (12 salt rounds) hashlenerek saklanmaktadır. Açık metin parola bulundurulmamaktadır.

---

## 4. SİSTEM GÜVENLİK ÖNLEMLERİ

### 4.1 İletişim Güvenliği

- Tüm istemci-sunucu iletişimi **HTTPS/TLS** protokolü üzerinden gerçekleşmektedir.
- SSL sertifikası reverse proxy (IIS) katmanında yönetilmektedir.
- Gerçek zamanlı iletişim (WebSocket) bağlantıları JWT token doğrulaması ile korunmaktadır.

### 4.2 Saldırı Önleme Mekanizmaları

| Önlem | Açıklama |
|-------|----------|
| **Rate Limiting** | API istekleri dakikada 300 ile sınırlıdır. Giriş denemeleri 15 dakikada 15 ile sınırlıdır. Brute-force saldırıları engellenir. |
| **SQL Injection Koruması** | Veritabanı işlemleri Prisma ORM üzerinden parametrize sorgularla yapılmaktadır. Doğrudan SQL sorgusu kullanılmamaktadır. |
| **HTTP Güvenlik Başlıkları** | Helmet.js kütüphanesi ile X-Content-Type-Options, X-Frame-Options, Strict-Transport-Security gibi güvenlik başlıkları uygulanmaktadır. |
| **IP Doğrulama** | Kamera callback istekleri, kayıtlı kamera IP adresleri ve token ile doğrulanmaktadır. |
| **CORS Politikası** | Yalnızca yetkilendirilmiş alan adlarından gelen istekler kabul edilmektedir. |

### 4.3 Loglama ve Denetim İzi

Sistem, tüm işlemleri kayıt altına almaktadır:

- **HTTP istek logları:** Tüm API istekleri Morgan kütüphanesi ile kaydedilmektedir.
- **Uygulama logları:** Winston kütüphanesi ile JSON formatında, zaman damgalı loglar tutulmaktadır.
- **İşlem denetim izi:** Ödeme, araç giriş/çıkış, abonelik işlemleri veritabanında kategorize edilerek saklanmaktadır (SystemLog).
- **Hata logları:** Ayrı dosyada saklanmakta, dosya rotasyonu (5 MB x 5 dosya) uygulanmaktadır.

### 4.4 Veritabanı Güvenliği

- PostgreSQL veritabanı kullanılmaktadır.
- Veritabanı erişimi yalnızca uygulama sunucusu üzerinden sağlanmakta, dış erişime kapatılmıştır.
- Veritabanı bağlantı bilgileri ortam değişkenleri (environment variables) ile yönetilmekte, kaynak kodda yer almamaktadır.

---

## 5. İLETİŞİM VE ONAY

Bu doküman, ParkNet Otopark Yönetim Sistemi'nin güvenlik yapısını özetlemekte olup, Halkbankası sanal POS entegrasyonu kapsamında sunulmaktadır.

Ek bilgi ve teknik detaylar için aşağıdaki yetkili kişi ile iletişime geçilebilir:

**Yetkili Kişi:**  
Ad Soyad: _________________________  
Unvan: _________________________  
Telefon: _________________________  
E-posta: _________________________  

**Kurum Onayı:**  
Ad Soyad: _________________________  
Unvan: _________________________  
Tarih: ___/___/2026  
İmza: _________________________  

---

*Bu doküman, ERTANSA / Erzurum Büyükşehir Belediyesi adına hazırlanmış olup, ParkNet sisteminin güvenlik politikasını içerir.*
