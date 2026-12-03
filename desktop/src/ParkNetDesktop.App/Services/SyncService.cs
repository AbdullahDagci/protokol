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
    // Bu PC'de tanımlı şubeler — yalnız bunlara ait lokal kayıtlar push edilir.
    private readonly HashSet<string> _configBranchIds;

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
        _configBranchIds = new HashSet<string>(
            config.GetSection("Branches").GetChildren().Select(s => s["Id"] ?? "").Where(id => !string.IsNullOrWhiteSpace(id)),
            StringComparer.OrdinalIgnoreCase);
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
    /// Cloud → local (aktif şube): izinli plakalar, kara liste, kullanıcılar. Kameralar CameraService.SyncFromBackendAsync ile çekilir.
    /// Her adım bağımsızdır — biri başarısız olursa diğerleri yine çalışır.
    /// </summary>
    public async Task PullMasterDataAsync(CancellationToken ct = default)
    {
        if (!IsOnline) { _log.LogDebug("[Sync] Offline — master data pull atlandı"); return; }
        // Şube id'si pull başında sabitlenir: pull sürerken şube değişse bile veri doğru şubeye yazılır.
        if (_branchCtx.CurrentBranchId is not { Length: > 0 } bid) { _log.LogDebug("[Sync] Aktif şube yok — master pull atlandı"); return; }

        var ok = true;

        // İzinli plakalar (şube bazlı cache — giriş kararı buna göre verilir)
        try
        {
            var freePlates = await _api.GetFreePlatesForCacheAsync(bid, ct);
            await _db.UpsertFreePlatesAsync(bid, freePlates);
            _log.LogInformation("[Sync] {n} izinli plaka cache'e kaydedildi", freePlates.Count);
        }
        catch (Exception ex) { ok = false; _log.LogError(ex, "[Sync] İzinli plaka pull hatası"); }

        // Kara liste cache (lokal-first; ANPR girişte uyarı + offline erişim).
        try
        {
            var blacklist = await _api.GetBlacklistForCacheAsync(bid, ct);
            await _db.UpsertBlacklistAsync(bid, blacklist);
            _log.LogInformation("[Sync] {n} kara liste plakası cache'e kaydedildi", blacklist.Count);
        }
        catch (Exception ex) { ok = false; _log.LogError(ex, "[Sync] Kara liste pull hatası"); }

        // Kullanıcılar (offline login için users_local'a yaz — atanmış şubeler dahil). Web'de eklenen kullanıcı,
        // o PC'de hiç giriş yapmadan insin; web'deki şifre/şube değişikliği de yansısın. Endpoint yoksa boş döner.
        try
        {
            var users = await _api.GetUsersForCacheAsync(bid, ct);
            if (users.Count > 0)
            {
                var n = await _db.UpsertUsersFromBackendAsync(users);
                _log.LogInformation("[Sync] {n} kullanıcı cache'e yazıldı (offline login)", n);
                // Bu şubeden çıkarılmış kullanıcıların lokal şube yetkisini de kaldır
                var revoked = await _db.RevokeBranchFromMissingUsersAsync(bid, users.Select(u => u.Email));
                if (revoked > 0) _log.LogInformation("[Sync] {n} kullanıcının bu şube yetkisi kaldırıldı (web'de şubeden çıkarılmış)", revoked);
            }
        }
        catch (Exception ex) { ok = false; _log.LogError(ex, "[Sync] Kullanıcı pull hatası"); }

        if (ok) LastMasterPull = DateTime.UtcNow;
    }

    /// <summary>
    /// Local → cloud: offline biriken giriş/çıkış kayıtlarını gönderir (her kayıt kendi şubesiyle).
    /// Cron: varsayılan her dakika (Sync:TransactionPushCron).
    /// </summary>
    public async Task PushTransactionsAsync(CancellationToken ct = default)
    {
        if (!IsOnline) { _log.LogWarning("[Sync] Offline — transactions push atlandı"); return; }

        // Lokal yönetilen kara listeyi de push et (transaction olmasa bile).
        await PushLocalBlacklistAsync(ct);

        try
        {
            var logs = await _db.GetUnsyncedVehicleLogsAsync();
            if (logs.Count == 0)
                _log.LogDebug("[Sync] Yeni işlem yok — yalnız foto backfill kontrol edilecek");

            // Cloud sync API formatı: { type: 'entry'|'exit', plateNumber, originalPlateNumber, entryTime, exitTime, duration, ... }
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

            int totalCreated = 0, totalSent = 0;
            // Kayıtlar AİT OLDUKLARI şubeyle gönderilir (aktif şube değil) — şube değişiminde karışmasın.
            foreach (var group in logs.GroupBy(l => l.BranchId, StringComparer.OrdinalIgnoreCase))
            {
                var branchId = group.Key;
                if (string.IsNullOrWhiteSpace(branchId) || (_configBranchIds.Count > 0 && !_configBranchIds.Contains(branchId)))
                {
                    _log.LogWarning("[Sync] {n} kayıt bu PC'de tanımlı olmayan şubeye ait ({b}) — gönderilmedi", group.Count(), branchId);
                    continue;
                }

                // (log, tx, size) — size: tahmini payload byte'ı (boyuta göre batch'leme için).
                var items = new List<(VehicleLog log, object tx, int size)>();
                foreach (var log in group)
                {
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
                // (~6MB hedef). Batch başarılıysa o batch'in log'larını synced işaretle (yarıda kesilirse kalan sonra denenir).
                const long MaxBatchBytes = 6L * 1024 * 1024;
                const int MaxBatchCount = 30;
                int idx = 0;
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

                    var result = await _api.PushTransactionsAsync(branchId, batch.Select(x => x.tx), ct);
                    totalCreated += result.Created;
                    totalSent += batch.Count;
                    foreach (var (log, _, _) in batch)
                    {
                        await _db.MarkVehicleLogSyncedAsync(log.Id);
                        // Fotoğraf da bu transaction'da gitti → backfill tekrar göndermesin.
                        await _db.MarkImageSyncedAsync(log.Id);
                    }
                    _log.LogInformation("[Sync] Batch: {c} işlem (~{mb:F1} MB) gönderildi (şube {b})",
                        batch.Count, batchBytes / 1024.0 / 1024.0, branchId);
                }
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
    /// entry/exitImageUrl'i (boşsa) doldurur. Şube bazında, boyuta göre batch'lenir; her batch sonrası image_synced=1.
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

            foreach (var group in logs.GroupBy(l => l.BranchId, StringComparer.OrdinalIgnoreCase))
            {
                var branchId = group.Key;
                if (string.IsNullOrWhiteSpace(branchId) || (_configBranchIds.Count > 0 && !_configBranchIds.Contains(branchId)))
                    continue;

                // (log, img-payload, size) — sadece diskte gerçekten foto'su olanları gönder.
                var items = new List<(VehicleLog log, object img, int size)>();
                foreach (var log in group)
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
                if (items.Count == 0) continue;

                _log.LogInformation("[Sync] Foto backfill: {n} kayıt için geriye dönük fotoğraf gönderilecek (şube {b})", items.Count, branchId);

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

                    var ok = await _api.PushImageBackfillAsync(branchId, batch.Select(x => x.img), ct);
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
            }
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Sync] Foto backfill hatası");
        }
    }

    /// <summary>Aktif şubenin lokal yönetilen kara liste kayıtlarını (synced=0) backend'e push eder — best-effort.</summary>
    private async Task PushLocalBlacklistAsync(CancellationToken ct = default)
    {
        if (_branchCtx.CurrentBranchId is not { Length: > 0 } bid) return;
        try
        {
            var items = await _db.GetUnsyncedLocalBlacklistAsync(bid);
            if (items.Count == 0) return;

            var payload = items.Select(b => (object)new
            {
                id = b.Id,
                plateNumber = b.PlateNumber,
                reason = b.Reason,
                notes = b.Notes,
                isActive = b.IsActive,
            }).ToList();

            if (await _api.PushBlacklistAsync(bid, payload, ct))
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
