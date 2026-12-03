# Lokal-first İstisna / Kısmi Muafiyet Desteği — Tasarım

**Tarih:** 2026-06-01
**Durum:** Onaylandı (uygulama planı bekliyor)
**Kapsam:** ParkNetDesktop.App — çıkış ücreti istisna/muafiyetinin offline (backend olmadan) hesaplanması ve kaydı

---

## 1. Problem

Çıkış ücreti istisnaları (tam muafiyet / "ilk N dk ücretsiz" kısmi muafiyet) bugün **tamamen backend'e bağlı**:

- İstisna tipleri `/api/exemption-types` veya backend `exit-preview`/`retroactive-preview` yanıtından gelir.
- İndirimli tutarları backend hesaplar (`AmountsByCode`).
- `ExceptionPickerDialog` → `ApiClient.ApplyExemptionAsync` (backend autoCharge iptal + yeni tutar/EXITED).

Uygulamanın geri kalanı **local-first** (operasyonel yazmalar LocalDb'ye gider, sync gece push eder). İstisna bu prensibe aykırı ve internet kesikken hiç çalışmıyor: içerideki araç manuel çıkışında `ManualEntryDialog` `amountsByCode`/`exemptionTypes`'ı `null` geçiyor; lokal `PricingCalculator` istisnayı bilmiyor.

## 2. Hedef

İstisna/kısmi muafiyet üç çıkış akışında da **lokal** (offline dahil) çalışsın: tutar lokal hesaplansın, kayıt LocalDb'ye yazılsın, istisna bilgisi sync push'una eklensin.

## 3. Onaylanan Kararlar

1. **Birleşik local-first.** Online/offline fark etmez: istisna hep lokal hesaplanır, kayıt hep LocalDb'ye yazılır, gece sync push eder. Backend `ApplyExemptionAsync` artık bu akışlarda kullanılmaz.
2. **Kısmi muafiyet semantiği** ("ilk N dk ücretsiz"): `billable = max(0, durationMinutes − FreeMinutes)`, sonra kademeli/flat hesap. `billable ≤ 0 → ₺0`. Tam muafiyet (`FreeMinutes ≤ 0`) → ₺0. (Kademe = toplam tutar modeliyle birlikte; bkz. `PricingCalculator.CalculateFromBrackets`.)
3. **Üç akış da** kapsanır: manuel çıkış (içerideki araç), ANPR otomatik çıkış, geriye dönük çıkış.
4. **Sync payload**'ına `exemptionType` (kod) + `exemptionNote` eklenir (forward-compatible; backend bilinmeyen alanı yok sayarsa zararsız).

### Kısmi muafiyet doğrulama tablosu ("ilk 60 dk ücretsiz", mevcut bracket'ler)

| Süre | billable | Tutar |
|---|---|---|
| 45 dk | 0 | ₺0 |
| 90 dk | 30 | ₺40 |
| 120 dk | 60 | ₺40 |
| 200 dk | 140 | ₺60 |
| 800 dk | 740 | ₺320 |

## 4. Bileşen Tasarımı

### 4.1 Veri katmanı — `Services/LocalDb.cs`

- **Yeni tablo** (`Initialize` içinde):
  ```sql
  CREATE TABLE IF NOT EXISTS exemption_types_cache (
      code TEXT PRIMARY KEY,
      label TEXT,
      free_minutes INTEGER DEFAULT 0,
      cached_at TEXT NOT NULL
  );
  ```
- **Yeni metotlar:**
  - `Task UpsertExemptionTypesAsync(IEnumerable<ExemptionTypeRef> list)` — DELETE-then-INSERT (subscribers/free_plates deseni).
  - `Task<List<ExemptionTypeRef>> GetExemptionTypesAsync()` — cache'ten okur.
- `ResetMasterCacheAsync`'e `DELETE FROM exemption_types_cache;` eklenir (şube değişiminde temizlenir).
- **`vehicle_logs` sütun ekleme** (in-place, `TryAddColumn`): `exemption_type TEXT`, `exemption_note TEXT`.
- `UpdateVehicleLogStatusAsync` imzasına opsiyonel `string? exemptionType = null`, `string? exemptionNote = null` eklenir; `COALESCE` ile yazılır (mevcut alanları null'da ezmez).
- **Yeni** `Task DeleteVehicleLogAsync(string id)` — *lokal* silme (`DELETE FROM vehicle_logs WHERE id=@id`). Geriye dönük çıkışta POS iptalinde sentetik log'u silmek için. (Not: `ApiClient.DeleteVehicleLogAsync` backend'i siler; bu ayrı bir lokal metottur.)

### 4.2 Sync — `Services/SyncService.cs`

- `PullMasterDataAsync`: tarife pull'undan sonra
  ```csharp
  var exemptions = await _api.GetExemptionTypesAsync(ct);
  await _db.UpsertExemptionTypesAsync(exemptions);
  _log.LogInformation("[Sync] {n} istisna tipi cache'e kaydedildi", exemptions.Count);
  ```
  (İlk pull online olmalı; sonra offline cache'ten okunur. `GetExemptionTypesAsync` zaten try/catch ile boş döner.)
- `PushTransactionsAsync`: `type == "exit"` transaction nesnesine `exemptionType = log.ExemptionType` ve `exemptionNote = log.ExemptionNote` eklenir. (VehicleLog modeline `ExemptionType`/`ExemptionNote` property'leri eklenir; SELECT'lerde okunur.)

### 4.3 Fiyat katmanı — `Services/PricingCalculator.cs`

- **Refactor:** `CalculateAmount` içindeki "minutes hesaplandıktan sonraki" gövde `static decimal CalculateForMinutes(int minutes, TariffDto tariff)` olarak ayrılır (bracket-veya-flat kararı tek yerde). `CalculateAmount` minutes'ı hesaplayıp `CalculateForMinutes` çağırır.
- **Yeni:**
  ```csharp
  public static decimal CalculateWithExemption(int durationMinutes, TariffDto tariff, ExemptionTypeRef ex)
  {
      if (ex.FreeMinutes <= 0) return 0;                 // tam muafiyet
      var billable = Math.Max(0, durationMinutes - ex.FreeMinutes);
      return billable <= 0 ? 0 : CalculateForMinutes(billable, tariff);
  }
  ```
- **`PreviewAsync` zenginleştirilir:** cache'li istisna tiplerini çeker; her tip için `AmountsByCode[code] = CalculateWithExemption(duration, tariff, type)` doldurur, `ExemptionTypes` listesini döner. Tarife null ise tüm tutarlar 0; istisna listesi boşsa `AmountsByCode` boş.
- `LocalExitPreview` kaydına eklenir:
  ```csharp
  public record LocalExitPreview(
      int DurationMinutes, decimal Amount, bool IsSubscriber, bool HasFreePlate, bool AlreadyFree,
      IReadOnlyList<ExemptionTypeRef> ExemptionTypes, IReadOnlyDictionary<string, decimal> AmountsByCode);
  ```

### 4.4 UI — `Views/ExceptionPickerDialog.xaml.cs` (saf seçiciye dönüşür)

- Backend çağrıları (`GetExitPreviewAsync`, `ApplyExemptionAsync`) **kaldırılır**.
- Constructor: `(string vehicleLogId, string plate, decimal currentAmount, Dictionary<string,decimal> amountsByCode, List<ExemptionTypeRef> exemptionTypes, int durationMinutes)` — veriler çağırandan hazır gelir; opsiyonel operatör notu (`NoteBox`) korunur.
- "Uygula" → backend'e gitmez, lokal DB yazmaz; yalnızca seçimi döner:
  - `Applied = true`, `SelectedCode`, `ExemptionLabel`, `NewAmount` (= `amountsByCode[code]` veya tam muafiyette 0), `Note` (NoteBox), `NewStatus = NewAmount <= 0 ? "EXITED" : null`.
- **Kayıt sorumluluğu çağırana taşınır** (PaymentWaitDialog / RetroactiveExitDialog).

### 4.5 UI — `Views/PaymentWaitDialog.xaml.cs` (tek kaydedici)

- Constructor zaten `amountsByCode` + `exemptionTypes` alıyor; artık dolu gelir. Ek olarak `durationMinutes` taşınır (kayıt için).
- `Intervene_Click` lokal akış:
  - **Tam muafiyet** (`NewAmount ≤ 0`): lokal `UpdateVehicleLogStatusAsync(EXITED, amount:0, duration, exemptionType, exemptionNote)` + `SavePaymentAsync(FREE, COMPLETED)` → `ShowResult(success)`. (Eskiden backend yapıyordu.)
  - **Kısmi muafiyet** (`NewAmount > 0`): `_activeExemptionCode/_activeExemptionLabel/_activeExemptionNote` set + `UpdateAmount(NewAmount)` → `StartPosAsync()` tekrar.
- POS başarı kaydı (mevcut `StartPosAsync` içindeki blok) `exemptionType` + `exemptionNote` alanlarını da yazacak şekilde genişletilir (aktif istisna varsa).
- **Expose edilen public property'ler:** `FinalAmount`, `AppliedExemptionCode`, `AppliedExemptionLabel`, `AppliedExemptionNote` (çağıranın bariyer/log ihtiyacı için).

### 4.6 ANPR akışı — `Services/AnprEventProcessor.cs`

- `HandleExitAsync`: `PaymentWaitDialog` artık `preview.AmountsByCode` + `preview.ExemptionTypes` + `preview.DurationMinutes` ile açılır (istisna ANPR'da da çalışır).
- **`dlg.Closed` içindeki tekrar `UpdateVehicleLogStatusAsync(..., amount: preview.Amount, ...)` çağrısı kaldırılır** (clobber + çift-yazma bug'ı giderir). Kayıt tek yerde: `PaymentWaitDialog`. `dlg.Closed` yalnızca: `if (dlg.PaymentCompleted)` → bariyer aç + çıkış snapshot + log (snapshot path'i `UpdateVehicleLogImagePathAsync` ile yazılır; bu status yazmaz).

### 4.7 Geriye dönük çıkış — `Views/RetroactiveExitDialog.xaml.cs` (en büyük parça)

- Backend bağımlılıkları (`GetRetroactivePreviewAsync`, `ManualPlateActionAsync`) yerine lokal:
  - **Preview:** `PricingCalculator.PreviewAsync(branchId, plate, now − selectedMinutes, now)` → süre + tutar + `AmountsByCode` + `ExemptionTypes` (mevcut combobox aynı veriyle dolar).
  - **Uygula:** `EntryTime = now − selectedMinutes` olan lokal `VehicleLog` (Synced=false, GateId) oluşturulur:
    - **tutar ≤ 0** (ücretsiz/abone/tam muafiyet): log `EXITED`, amount 0, duration, `SavePaymentAsync(FREE)`, exemption alanları, not "Geriye dönük çıkış — {kapı}". Biter.
    - **tutar > 0**: log önce `PAYMENT_PENDING` olarak kaydedilir → `PaymentWaitDialog(logId, plate, amount, amountsByCode, exemptionTypes, duration)` açılır (aynı tek-kaydedici). POS başarılı → PaymentWaitDialog `EXITED` + Payment yazar. POS iptal/başarısız (`PaymentCompleted == false`) → sentetik log **silinir** (yeni `LocalDb.DeleteVehicleLogAsync(logId)`; araç zaten çıkmış, yarım kayıt bırakılmaz).
  - `CameraService`'ten aktif kamera ile bariyer açma korunur (POS başarısı sonrası).

## 5. Sınır Durumları

- **İlk-run offline:** `exemption_types_cache` boş → picker "istisna tanımlı değil" gösterir; sadece normal tahsilat. İlk başarılı pull'dan sonra dolu.
- **Abone / ücretsiz plaka:** tutar zaten 0 (`AlreadyFree`); istisna seçimi mootur ama picker yine açılabilir, sonuç 0.
- **Kademe sınırı + freeMinutes:** `billable` ceil'lenmiş `durationMinutes`'tan düşülür; bracket eşleştirme `CalculateForMinutes` ile aynı sınır kuralını kullanır.
- **>24 saat + istisna:** `billable` üzerinden `CalculateForMinutes` çağrıldığı için günlük rollover (gün × günlük + kalan) doğal olarak uygulanır.

## 6. Test

- **Birim (saf statik):** `CalculateForMinutes` ve `CalculateWithExemption` için tablo-bazlı doğrulama — bracket × freeMinutes kombinasyonları, `billable ≤ 0`, tam muafiyet, >24s+istisna. (Bölüm 3 tablosu referans.)
- **Manuel doğrulama matrisi:** üç akış (manuel-içerideki, ANPR, retro) × {POS başarı, POS iptal, tam muafiyet, kısmi muafiyet} — kaydedilen tutar/`exemption_type`/`exemption_note` ve bariyer davranışı kontrol edilir; çift-kayıt olmadığı doğrulanır.

## 7. Kapsam Dışı / Notlar

- `ApiClient.ApplyExemptionAsync` ve `GetExitPreviewAsync` bu akışlardan sonra **dead code** olur (başka kullanan yok). Temizlik olarak silinmesi önerilir; kapsamı şişirmemek için ayrı bir adımda yapılabilir.
- Backend `/api/sync/transactions`'ın yeni `exemptionType`/`exemptionNote` alanlarını yapısal olarak kaydetmesi backend tarafında küçük bir değişiklik gerektirebilir; desktop tarafı forward-compatible gönderir.
- Repo şu an git altında değil; tasarım dosyası diske yazılır (commit atlanır).
