# Lokal-first İstisna — Uygulama Planı

Spec: `docs/superpowers/specs/2026-06-01-local-exemption-design.md`

Sıra bağımlılığa göre. Her faz sonunda `dotnet build -t:Compile` ile derleme doğrulanır (uygulama açıksa tam build `.exe` kilidine takılır; `Compile` hedefi bin'e kopyalamaz).

---

## Faz 1 — Veri + model temeli (davranış değişikliği yok)

**`Models/Models.cs`**
- `VehicleLog`'a: `public string? ExemptionType { get; set; }`, `public string? ExemptionNote { get; set; }`.

**`Services/LocalDb.cs`**
- `Initialize`: `exemption_types_cache (code PK, label, free_minutes, cached_at)` tablosu.
- `TryAddColumn(vehicle_logs, exemption_type, TEXT)`, `TryAddColumn(vehicle_logs, exemption_note, TEXT)`.
- Yeni: `UpsertExemptionTypesAsync(IEnumerable<ExemptionTypeRef>)` (DELETE+INSERT), `GetExemptionTypesAsync()`.
- Yeni: `DeleteVehicleLogAsync(string id)` (lokal `DELETE`).
- `UpdateVehicleLogStatusAsync`: `string? exemptionType=null, string? exemptionNote=null` parametreleri + `COALESCE` yazımı.
- `SaveVehicleLogAsync` INSERT/UPDATE ve `FindParkedByPlateAsync` / `GetRecentVehicleLogsAsync` SELECT'lerine `exemption_type`/`exemption_note` eklenir (sync push'ta okunabilsin).

**Doğrulama:** Compile temiz.

## Faz 2 — Fiyat hesabı

**`Services/PricingCalculator.cs`**
- Refactor: `CalculateAmount`'ın minutes-sonrası gövdesi → `static decimal CalculateForMinutes(int minutes, TariffDto)`.
- Yeni: `CalculateWithExemption(int durationMinutes, TariffDto, ExemptionTypeRef)` (spec §4.3).
- `PreviewAsync`: `_db.GetExemptionTypesAsync()` çek; `AmountsByCode` + `ExemptionTypes` doldur.
- `LocalExitPreview` kaydını genişlet.

**Doğrulama:** Compile + bracket×freeMinutes tablo-trace (spec §3 tablosu) PowerShell ile yeniden üretilir.

## Faz 3 — Sync

**`Services/SyncService.cs`**
- `PullMasterDataAsync`: istisna tiplerini çek + cache'le (+ log).
- `PushTransactionsAsync`: exit transaction'a `exemptionType`/`exemptionNote`.

**Doğrulama:** Compile temiz.

## Faz 4 — ExceptionPickerDialog (saf seçici)

**`Views/ExceptionPickerDialog.xaml.cs`**
- Backend çağrılarını kaldır; constructor `(vehicleLogId, plate, currentAmount, amountsByCode, exemptionTypes, durationMinutes)`.
- Combobox `amountsByCode`/`exemptionTypes`'tan dolar; "Uygula" seçimi döner (`SelectedCode/ExemptionLabel/NewAmount/Note/NewStatus`), DB yazmaz.

**Doğrulama:** Compile temiz.

## Faz 5 — PaymentWaitDialog (tek kaydedici + lokal istisna)

**`Views/PaymentWaitDialog.xaml.cs`**
- Constructor'a `durationMinutes` taşı.
- `Intervene_Click`: tam muafiyet → lokal `EXITED` + `FREE` Payment + `ShowResult`; kısmi → `UpdateAmount` + POS retry (aktif istisna kodu/notu sakla).
- POS-başarı kaydı `exemptionType`/`exemptionNote` yazsın.
- Public: `FinalAmount`, `AppliedExemptionCode/Label/Note`.

**Doğrulama:** Compile temiz.

## Faz 6 — Manuel + ANPR bağlama

**`Views/ManualEntryDialog.xaml.cs`**
- Exit modunda tutar>0 dalında `ExitAmountsByCode = preview.AmountsByCode`, `ExitExemptionTypes = preview.ExemptionTypes`, duration taşı (null bırakma kaldırılır).

**`Views/AnprView.xaml.cs`**
- `PaymentWaitDialog`'a `durationMinutes` geçir (amountsByCode/types zaten geçiyor).

**`Services/AnprEventProcessor.cs`**
- `PaymentWaitDialog`'u `preview.AmountsByCode` + `preview.ExemptionTypes` + duration ile aç.
- `dlg.Closed` içindeki **tekrar `UpdateVehicleLogStatusAsync` kaldırılır**; yalnız bariyer + snapshot + (path) log.

**Doğrulama:** Compile temiz.

## Faz 7 — Geriye dönük çıkış (lokal)

**`Views/RetroactiveExitDialog.xaml.cs`**
- DI: `LocalDb`, `PricingCalculator`, `BranchContext`, `GateContext`, `CameraService`.
- Preview: `PricingCalculator.PreviewAsync(branch, plate, now−minutes, now)`.
- Uygula: sentetik `VehicleLog (EntryTime=now−minutes)`:
  - tutar≤0 → `EXITED`+`FREE`+exemption alanları, biter.
  - tutar>0 → `PAYMENT_PENDING` kaydet → `PaymentWaitDialog` → başarı PaymentWaitDialog yazar; iptal → `DeleteVehicleLogAsync`.
- `ManualPlateActionAsync`/`GetRetroactivePreviewAsync` çağrıları kaldırılır.

**Doğrulama:** Compile temiz.

## Faz 8 — Doğrulama + temizlik

- Manuel test matrisi (spec §6): 3 akış × {POS başarı, POS iptal, tam muafiyet, kısmi muafiyet} — tutar/`exemption_type`/`exemption_note`/bariyer + çift-kayıt yok.
- Opsiyonel temizlik: `ApiClient.ApplyExemptionAsync` + `GetExitPreviewAsync` (artık dead code) kaldır.
- Tam build + uygulamayı yeniden başlat (kapatılması gerekir).

---

### Riskler / dikkat
- **ANPR çift-kayıt** (Faz 6) en yüksek değerli bug düzeltmesi; mevcut davranışı bozmamak için POS-başarı kaydının tek yerde olduğu test edilmeli.
- **Geriye dönük** (Faz 7) en büyük yüzey; sentetik log'un yaşam döngüsü (PAYMENT_PENDING → EXITED veya silme) net izlenmeli.
- Backend `/api/sync/transactions` yeni alanları yapısal kaydetmek için backend değişikliği isteyebilir (desktop forward-compatible).
