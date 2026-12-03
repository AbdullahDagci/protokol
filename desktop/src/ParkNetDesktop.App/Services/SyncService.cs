using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Master data download (cloud → local) + transactions upload (local → cloud).
/// Online ana DB master kaynak; bu service offline kuyruğunu drain eder.
/// </summary>
public class SyncService
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly BranchContext _branchCtx;
    private readonly ILogger<SyncService> _log;
    // Merkeze işlem push'unda ANPR fotoğraflarını base64 olarak gönder mi? appsettings "Sync:SendPhotos", varsayılan KAPALI.
    private readonly bool _sendPhotos;

    public bool IsOnline { get; private set; }
    public DateTime? LastMasterPull { get; private set; }
    public DateTime? LastTransactionPush { get; private set; }

    public event EventHandler<bool>? OnlineChanged;

    public SyncService(ApiClient api, LocalDb db, BranchContext branchCtx, ILogger<SyncService> log, IConfiguration config)
    {
        _api = api;
        _db = db;
        _branchCtx = branchCtx;
        _log = log;
        _sendPhotos = bool.TryParse(config["Sync:SendPhotos"], out var sp) && sp;   // varsayılan false
    }

    public async Task CheckOnlineAsync(CancellationToken ct = default)
    {
        var was = IsOnline;
        IsOnline = await _api.PingAsync(ct);
        if (was != IsOnline)
        {
            _log.LogInformation("[Sync] İnternet durumu: {state}", IsOnline ? "ÇEVRİMİÇİ" : "ÇEVRİMDIŞI");
            OnlineChanged?.Invoke(this, IsOnline);
        }
    }

    /// <summary>
    /// Cloud → local: aktif abone, ücretsiz plaka, tarife cache'le.
    /// Online'da ana DB'den okumayı tercih ederiz; bu cache yalnızca offline'da kullanılır.
    /// </summary>
    public async Task PullMasterDataAsync(CancellationToken ct = default)
    {
        if (!IsOnline) { _log.LogDebug("[Sync] Offline — master data pull atlandı"); return; }

        try
        {
            var subs = await _api.GetSubscribersForCacheAsync(ct);
            await _db.UpsertSubscribersAsync(subs);
            _log.LogInformation("[Sync] {n} abone cache'e kaydedildi", subs.Count);

            var freePlates = await _api.GetFreePlatesForCacheAsync(ct);
            await _db.UpsertFreePlatesAsync(freePlates);
            _log.LogInformation("[Sync] {n} ücretsiz plaka cache'e kaydedildi", freePlates.Count);

            // Tarife cache (lokal pricing için)
            var tariff = await _api.GetTariffAsync(ct);
            if (tariff is not null)
            {
                await _db.UpsertTariffAsync(tariff);
                _log.LogInformation("[Sync] Tariff cache'e kaydedildi (kademe={b}, ₺{p}/saat, ekstra ₺{e}, tavan ₺{m})",
                    tariff.Brackets?.Count ?? 0, tariff.FirstHourPrice ?? tariff.Price, tariff.ExtraHourPrice, tariff.MaxDailyPrice);
            }

            // Abonelik tarifeleri cache (operatör offline plan seçimi). Boşsa cache'i ezme (eski backend → endpoint yok).
            var subTariffs = await _api.GetSubscriptionTariffsAsync(ct);
            if (subTariffs.Count > 0)
            {
                await _db.UpsertSubscriptionTariffsAsync(subTariffs);
                _log.LogInformation("[Sync] {n} abonelik tarifesi cache'e kaydedildi", subTariffs.Count);
            }

            // İstisna tipleri cache (lokal-first istisna).
            // GetExemptionTypesAsync hata/boş durumunda boş döner; cache'i boşaltmamak için sadece doluysa yaz.
            var exemptions = await _api.GetExemptionTypesAsync(ct);
            if (exemptions.Count > 0)
            {
                await _db.UpsertExemptionTypesAsync(exemptions);
                _log.LogInformation("[Sync] {n} istisna tipi cache'e kaydedildi", exemptions.Count);
            }

            // Kara liste cache (lokal-first; ANPR girişte uyarı + offline erişim).
            var blacklist = await _api.GetBlacklistForCacheAsync(ct);
            await _db.UpsertBlacklistAsync(blacklist);
            _log.LogInformation("[Sync] {n} kara liste plakası cache'e kaydedildi", blacklist.Count);

            // Şube konfigürasyonu (ödeme aktif / fatura / KDV). paymentEnabled giriş/çıkış davranışını belirler;
            // eski backend'de endpoint yoksa null döner ve cache değişmez (varsayılan: ödeme açık).
            var branchCfg = await _api.GetBranchConfigAsync(ct);
            if (branchCfg is not null && _branchCtx.CurrentBranchId is { Length: > 0 } bid)
            {
                await _db.UpsertBranchConfigAsync(bid, branchCfg.PaymentEnabled, branchCfg.InvoiceEnabled, branchCfg.VatRate);
                _log.LogInformation("[Sync] Şube config cache'lendi (ödeme={pe}, fatura={ie}, KDV=%{v})",
                    branchCfg.PaymentEnabled, branchCfg.InvoiceEnabled, branchCfg.VatRate);
            }

            // Kullanıcılar (offline login için users_local'a yaz). Web'de eklenen kullanıcı, o PC'de hiç giriş
            // yapmadan insin; web'deki şifre değişikliği de hash ile yansısın. Eski backend'de endpoint yoksa boş döner.
            var users = await _api.GetUsersForCacheAsync(ct);
            if (users.Count > 0)
            {
                var n = await _db.UpsertUsersFromBackendAsync(users);
                _log.LogInformation("[Sync] {n} kullanıcı cache'e yazıldı (offline login)", n);
            }

            LastMasterPull = DateTime.UtcNow;
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Sync] Master data pull hatası");
        }
    }

    /// <summary>
    /// Local → cloud: offline biriken vehicleLog/payment'ları gönderir.
    /// Cron: varsayılan her dakika (Sync:TransactionPushCron).
    /// </summary>
    public async Task PushTransactionsAsync(CancellationToken ct = default)
    {
        if (!IsOnline) { _log.LogWarning("[Sync] Offline — transactions push atlandı"); return; }

        // Lokal yönetilen abone/kara listeyi de push et (transaction olmasa bile).
        // Finansal event'ler ÖNCE (abone+ödeme+tarife/bitiş otoritesi), sonra kimlik/fatura aynası.
        await PushSubscriberEventsAsync(ct);
        await PushLocalSubscribersAsync(ct);
        await PushLocalBlacklistAsync(ct);

        try
        {
            var logs = await _db.GetUnsyncedVehicleLogsAsync();
            // Log'u zaten gönderilmiş ama synced=0 kalmış ödemeleri uzlaştır (eski sürümde birikenler dahil).
            var reconciled = await _db.ReconcileSyncedPaymentsAsync();
            if (reconciled > 0) _log.LogInformation("[Sync] {n} eski ödeme synced işaretlendi (log zaten gönderilmişti)", reconciled);
            var payments = await _db.GetUnsyncedPaymentsAsync();
            if (logs.Count == 0 && payments.Count == 0)
                _log.LogDebug("[Sync] Yeni işlem yok — yalnız foto backfill kontrol edilecek");

            // Cloud sync API formatı: { type: 'entry'|'exit', plateNumber, entryTime, exitTime, amount, paymentMethod, ... }
            // SQLite'tan okuma Kind=Unspecified döndürüyor; biz lokal saat yazıyoruz.
            // Cloud için Local Kind belirleyip offset'li ISO olarak gönderelim (2026-06-01T14:15:56+03:00).
            static string Iso(DateTime dt) => DateTime.SpecifyKind(dt, DateTimeKind.Local).ToString("o");

            // ANPR fotoğrafını base64'e çevir (lokal disk → cloud). Sync:SendPhotos KAPALIYSA hiç gönderme (null).
            // Yoksa/okunamazsa da null (sync yine de geçer).
            string? B64(string? path)
            {
                if (!_sendPhotos) return null;
                try
                {
                    if (string.IsNullOrEmpty(path) || !System.IO.File.Exists(path)) return null;
                    var b = System.IO.File.ReadAllBytes(path);
                    return b.Length > 0 ? Convert.ToBase64String(b) : null;
                }
                catch { return null; }
            }

            // (log, tx, size) — size: tahmini payload byte'ı (boyuta göre batch'leme için). Log referansını
            // başarılı batch sonrası synced işaretlemek için saklıyoruz.
            var items = new List<(VehicleLog log, object tx, int size)>(logs.Count);
            foreach (var log in logs)
            {
                var matchingPayment = payments.FirstOrDefault(p => p.VehicleLogId == log.Id);
                if (log.ExitTime.HasValue)
                {
                    var eImg = B64(log.EntryImagePath);
                    var xImg = B64(log.ExitImagePath);
                    items.Add((log, new
                    {
                        type = "exit",
                        plateNumber = log.PlateNumber,
                        originalPlateNumber = log.OriginalPlateNumber,
                        entryTime = Iso(log.EntryTime),
                        exitTime = Iso(log.ExitTime.Value),
                        duration = log.Duration ?? 0,
                        amount = log.Amount ?? 0,
                        paymentMethod = matchingPayment?.PaymentMethod ?? "FREE",
                        cardNumber = matchingPayment?.CardNumber,
                        transactionId = matchingPayment?.TransactionNumber,
                        exemptionType = log.ExemptionType,
                        exemptionNote = log.ExemptionNote,
                        createdAt = Iso(log.CreatedAt),
                        entryImageBase64 = eImg,
                        exitImageBase64 = xImg,
                    }, (eImg?.Length ?? 0) + (xImg?.Length ?? 0) + 500));
                }
                else
                {
                    var eImg = B64(log.EntryImagePath);
                    items.Add((log, new
                    {
                        type = "entry",
                        plateNumber = log.PlateNumber,
                        originalPlateNumber = log.OriginalPlateNumber,
                        entryTime = Iso(log.EntryTime),
                        createdAt = Iso(log.CreatedAt),
                        entryImageBase64 = eImg,
                    }, (eImg?.Length ?? 0) + 300));
                }
            }

            // Fotoğraflar payload'ı büyütür (base64 ~1.33x); backend Express limiti 10mb. BOYUTA göre batch'le
            // (~6MB hedef): eski sıkıştırılmamış fotoğraflar büyük (~600KB) olduğundan sabit adet 413 verir.
            // Batch başarılıysa o batch'in log'larını synced işaretle (yarıda kesilirse kalan gece tekrar denenir).
            const long MaxBatchBytes = 6L * 1024 * 1024;
            const int MaxBatchCount = 30;
            int totalCreated = 0, totalSent = 0, idx = 0;
            while (idx < items.Count)
            {
                var batch = new List<(VehicleLog log, object tx, int size)>();
                long batchBytes = 0;
                // En az 1 öğe al (tek başına büyük olsa bile); sonra boyut/adet sınırına kadar doldur.
                while (idx < items.Count && batch.Count < MaxBatchCount
                       && (batch.Count == 0 || batchBytes + items[idx].size <= MaxBatchBytes))
                {
                    batch.Add(items[idx]);
                    batchBytes += items[idx].size;
                    idx++;
                }

                var result = await _api.PushTransactionsAsync(batch.Select(x => x.tx), ct);
                totalCreated += result.Created;
                totalSent += batch.Count;
                foreach (var (log, _, _) in batch)
                {
                    await _db.MarkVehicleLogSyncedAsync(log.Id);
                    // Ödeme verisi çıkış transaction'ına gömülü gitti → ilgili ödeme(ler)i de synced işaretle
                    // (yoksa kuyrukta "N ödeme" olarak sonsuza dek birikir).
                    await _db.MarkPaymentSyncedByLogAsync(log.Id);
                    // Fotoğraf da bu transaction'da gitti → backfill tekrar göndermesin.
                    await _db.MarkImageSyncedAsync(log.Id);
                }
                _log.LogInformation("[Sync] Batch: {c} işlem (~{mb:F1} MB) gönderildi ({a}/{b})",
                    batch.Count, batchBytes / 1024.0 / 1024.0, totalSent, items.Count);
            }
            if (totalSent > 0)
                _log.LogInformation("[Sync] {created}/{total} işlem cloud'a gönderildi (fotoğraf: {ph})", totalCreated, totalSent, _sendPhotos ? "dahil" : "HARİÇ");

            // Eski kayıtların (zaten gönderilmiş ama fotoğrafsız) fotoğraflarını geriye dönük gönder.
            await PushImageBackfillAsync(ct);

            LastTransactionPush = DateTime.UtcNow;
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Sync] Transactions push hatası");
        }
    }

    /// <summary>
    /// Geriye dönük foto gönderimi: merkeze gitmiş (synced=1) ama fotoğrafı gönderilmemiş (image_synced=0)
    /// kayıtların lokal fotoğraflarını backend'e yükler. Backend plaka+giriş zamanıyla eşleştirip
    /// entry/exitImageUrl'i (boşsa) doldurur. Boyuta göre batch'lenir; her batch sonrası image_synced=1.
    /// </summary>
    public async Task PushImageBackfillAsync(CancellationToken ct = default)
    {
        if (!_sendPhotos) return;   // Sync:SendPhotos kapalı → geriye dönük foto da gönderme
        try
        {
            var logs = await _db.GetLogsNeedingImageBackfillAsync();
            if (logs.Count == 0) return;

            static string Iso(DateTime dt) => DateTime.SpecifyKind(dt, DateTimeKind.Local).ToString("o");
            static string? B64(string? path)
            {
                try
                {
                    if (string.IsNullOrEmpty(path) || !System.IO.File.Exists(path)) return null;
                    var b = System.IO.File.ReadAllBytes(path);
                    return b.Length > 0 ? Convert.ToBase64String(b) : null;
                }
                catch { return null; }
            }

            // (log, img-payload, size) — sadece diskte gerçekten foto'su olanları gönder.
            var items = new List<(VehicleLog log, object img, int size)>(logs.Count);
            foreach (var log in logs)
            {
                var eImg = B64(log.EntryImagePath);
                var xImg = B64(log.ExitImagePath);
                if (eImg is null && xImg is null)
                {
                    // Foto path'i var ama dosya yok (silinmiş) → tekrar denenmesin, işaretle ve geç.
                    await _db.MarkImageSyncedAsync(log.Id);
                    continue;
                }
                items.Add((log, new
                {
                    plateNumber = log.PlateNumber,
                    entryTime = Iso(log.EntryTime),
                    exitTime = log.ExitTime.HasValue ? Iso(log.ExitTime.Value) : null,
                    entryImageBase64 = eImg,
                    exitImageBase64 = xImg,
                }, (eImg?.Length ?? 0) + (xImg?.Length ?? 0) + 500));
            }
            if (items.Count == 0) return;

            _log.LogInformation("[Sync] Foto backfill: {n} kayıt için geriye dönük fotoğraf gönderilecek", items.Count);

            const long MaxBatchBytes = 6L * 1024 * 1024;
            const int MaxBatchCount = 30;
            int sent = 0, idx = 0;
            while (idx < items.Count)
            {
                var batch = new List<(VehicleLog log, object img, int size)>();
                long batchBytes = 0;
                while (idx < items.Count && batch.Count < MaxBatchCount
                       && (batch.Count == 0 || batchBytes + items[idx].size <= MaxBatchBytes))
                {
                    batch.Add(items[idx]);
                    batchBytes += items[idx].size;
                    idx++;
                }

                var ok = await _api.PushImageBackfillAsync(batch.Select(x => x.img), ct);
                if (!ok)
                {
                    _log.LogWarning("[Sync] Foto backfill batch başarısız (backend /api/sync/backfill-images yok?) — kalan iptal");
                    return;  // image_synced=0 kalır → sonraki sync tekrar dener
                }
                foreach (var (log, _, _) in batch)
                    await _db.MarkImageSyncedAsync(log.Id);
                sent += batch.Count;
                _log.LogInformation("[Sync] Foto backfill batch: {c} kayıt (~{mb:F1} MB) gönderildi ({a}/{b})",
                    batch.Count, batchBytes / 1024.0 / 1024.0, sent, items.Count);
            }
            _log.LogInformation("[Sync] Foto backfill tamam: {n} kayıt", sent);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Sync] Foto backfill hatası");
        }
    }

    /// <summary>
    /// Abonelik tarifelerini döner; cache boşsa VE online'sak canlı çekip cache'ler (deploy/ilk açılış sonrası
    /// 2 dk'lık master pull'u beklemeden plan listesi dolu gelsin). Offline'da yalnız cache döner.
    /// </summary>
    public async Task<List<SubscriptionTariff>> GetSubscriptionTariffsEnsuredAsync(CancellationToken ct = default)
    {
        var cached = await _db.GetSubscriptionTariffsAsync();
        if (cached.Count > 0) return cached;

        if (!IsOnline) await CheckOnlineAsync(ct);
        if (!IsOnline) return cached;

        var live = await _api.GetSubscriptionTariffsAsync(ct);
        if (live.Count > 0)
        {
            await _db.UpsertSubscriptionTariffsAsync(live);
            _log.LogInformation("[Sync] {n} abonelik tarifesi canlı çekildi (cache boştu)", live.Count);
            return live;
        }
        return cached;
    }

    /// <summary>
    /// Abone değişikliklerini ANINDA merkeze iletir (operatör kayıt/yenileme/düzenleme sonrası çağırır).
    /// Önce finansal event'ler, sonra kimlik/fatura aynası. Başarısız/offline olanlar synced=0 kalır → 23:00 push süpürür.
    /// Offline ise (IsOnline=false) hiç denemez; 23:00 fallback devreye girer. Etkilenen kaydı sync etti mi döner.
    /// </summary>
    public async Task<bool> FlushSubscribersNowAsync(CancellationToken ct = default)
    {
        if (!IsOnline) await CheckOnlineAsync(ct);   // bayrak bayatsa tazele (operatör henüz ping olmadan kaydedebilir)
        if (!IsOnline)
        {
            _log.LogInformation("[Sync] Offline — abone anında iletim atlandı (23:00 fallback)");
            return false;
        }
        var ev = await PushSubscriberEventsAsync(ct);
        var mir = await PushLocalSubscribersAsync(ct);
        return ev || mir;
    }

    /// <summary>Abone finansal işlemlerini (subscription_events_local, synced=0) backend'e push eder — best-effort.
    /// Idempotent (transactionId UNIQUE). Başarılıysa synced=1; değilse synced=0 kalır (23:00 fallback). Push denendi+başarılı mı döner.</summary>
    private async Task<bool> PushSubscriberEventsAsync(CancellationToken ct = default)
    {
        try
        {
            var events = await _db.GetUnsyncedSubscriptionEventsAsync();
            if (events.Count == 0) return false;

            static string? Iso(DateTime? dt) => dt.HasValue ? DateTime.SpecifyKind(dt.Value, DateTimeKind.Local).ToString("o") : null;
            var locals = await _db.GetLocalSubscribersAsync();
            var bySubId = locals.ToDictionary(l => l.Id, l => l);

            var payload = events.Select(e =>
            {
                bySubId.TryGetValue(e.SubscriberId, out var s);
                return (object)new
                {
                    id = e.Id,
                    kind = e.Kind,
                    plateNumber = e.PlateNumber,
                    name = s?.Name,
                    phone = s?.Phone,
                    tcNo = s?.TcNo,
                    invoiceType = s?.InvoiceType,
                    companyName = s?.CompanyName,
                    taxNo = s?.TaxNo,
                    taxOffice = s?.TaxOffice,
                    companyAddress = s?.CompanyAddress,
                    vehicleType = s?.VehicleType,
                    isStaff = s?.IsStaff ?? false,
                    tariffId = e.TariffId,
                    startDate = Iso(e.StartDate),
                    validUntil = Iso(e.NewValidUntil),
                    payment = e.Amount > 0 && !string.IsNullOrEmpty(e.TransactionId) ? new
                    {
                        amount = e.Amount,
                        paymentMethod = e.PaymentMethod,
                        transactionId = e.TransactionId,
                        cardLast4 = e.CardLast4,
                        paidAt = Iso(e.PaidAt),
                    } : null,
                };
            }).ToList();

            // Per-event onay: yalnız backend'in ok:true döndürdüğü event'leri synced=1 yap. Reddedilenler (ok:false)
            // ve transport hatası (null) → synced=0 kalır → 23:00 toplu push tekrar dener (finansal kayıt düşmez).
            var okIds = await _api.PushSubscriberEventsAsync(payload, ct);
            if (okIds is null)
            {
                _log.LogWarning("[Sync] Abone event push edilemedi (transport/endpoint) — synced=0 kalıyor (23:00 fallback)");
                return false;
            }
            var okSet = new HashSet<string>(okIds);
            int n = 0;
            foreach (var e in events)
                if (okSet.Contains(e.Id)) { await _db.MarkSubscriptionEventSyncedAsync(e.Id); n++; }
            if (n < events.Count)
                _log.LogWarning("[Sync] {r} abone işlemi backend'ce işlenemedi — synced=0 kalıyor (23:00 tekrar denenecek)", events.Count - n);
            if (n > 0) _log.LogInformation("[Sync] {n} abone işlemi (event) backend'e push edildi", n);
            return n > 0;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Sync] Abone event push hatası");
            return false;
        }
    }

    /// <summary>Lokal yönetilen aboneleri (kimlik/fatura aynası, synced=0) backend'e push eder — best-effort (endpoint yoksa synced=0 kalır).</summary>
    private async Task<bool> PushLocalSubscribersAsync(CancellationToken ct = default)
    {
        try
        {
            var subs = await _db.GetUnsyncedLocalSubscribersAsync();
            if (subs.Count == 0) return false;

            static string? Iso(DateTime? dt) => dt.HasValue ? DateTime.SpecifyKind(dt.Value, DateTimeKind.Local).ToString("o") : null;
            var payload = subs.Select(s => (object)new
            {
                id = s.Id,
                plateNumber = s.PlateNumber,
                name = s.Name,
                phone = s.Phone,
                validUntil = Iso(s.ValidUntil),
                isStaff = s.IsStaff,
                isActive = s.IsActive,
                vehicleType = s.VehicleType,
                invoiceType = s.InvoiceType,
                tcNo = s.TcNo,
                companyName = s.CompanyName,
                taxNo = s.TaxNo,
                taxOffice = s.TaxOffice,
                companyAddress = s.CompanyAddress,
            }).ToList();

            if (await _api.PushSubscribersAsync(payload, ct))
            {
                foreach (var s in subs) await _db.MarkLocalSubscriberSyncedAsync(s.Id);
                _log.LogInformation("[Sync] {n} lokal abone backend'e push edildi", subs.Count);
                return true;
            }
            _log.LogWarning("[Sync] Lokal abone push edilemedi (backend /api/sync/subscribers yok?) — synced=0 kalıyor");
            return false;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Sync] Lokal abone push hatası");
            return false;
        }
    }

    /// <summary>Lokal yönetilen kara liste kayıtlarını (synced=0) backend'e push eder — best-effort.</summary>
    private async Task PushLocalBlacklistAsync(CancellationToken ct = default)
    {
        try
        {
            var items = await _db.GetUnsyncedLocalBlacklistAsync();
            if (items.Count == 0) return;

            var payload = items.Select(b => (object)new
            {
                id = b.Id,
                plateNumber = b.PlateNumber,
                reason = b.Reason,
                notes = b.Notes,
                isActive = b.IsActive,
            }).ToList();

            if (await _api.PushBlacklistAsync(payload, ct))
            {
                foreach (var b in items) await _db.MarkLocalBlacklistSyncedAsync(b.Id);
                _log.LogInformation("[Sync] {n} lokal kara liste kaydı backend'e push edildi", items.Count);
            }
            else
            {
                _log.LogWarning("[Sync] Lokal kara liste push edilemedi (backend /api/sync/blacklist yok?) — synced=0 kalıyor");
            }
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Sync] Lokal kara liste push hatası");
        }
    }
}
