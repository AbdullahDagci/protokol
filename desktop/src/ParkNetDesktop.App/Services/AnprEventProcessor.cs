using System.Windows;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;
using ParkNetDesktop.Views;

namespace ParkNetDesktop.Services;

/// <summary>
/// HikvisionCallbackServer'dan gelen ANPR event'lerini lokal olarak işler.
/// Self-sufficient mod: backend erişimi olmasa da giriş/çıkış kaydı oluşturur,
/// bariyeri açar, çıkışlarda POS PaymentWaitDialog'unu otomatik tetikler.
/// SyncService daha sonra backend'e push eder (gece 23:00 veya manuel).
/// </summary>
public class AnprEventProcessor
{
    private readonly HikvisionCallbackServer _callback;
    private readonly HikvisionAlertStreamClient _alertStream;
    private readonly CameraService _cameras;
    private readonly LocalDb _db;
    private readonly PricingCalculator _pricing;
    private readonly GateContext _gate;
    private readonly BranchContext _branchCtx;
    private readonly NotificationService _notify;
    private readonly ILogger<AnprEventProcessor> _log;

    private string _branchId =>
        _branchCtx.CurrentBranchId
        ?? throw new InvalidOperationException("Aktif şube yok");

    // Mükerrer event filtresi. ANAHTAR = bariyer rölesi + plaka (kamera DEĞİL): tek bariyeri giriş ve çıkış
    // kamerası paylaştığında araç geçerken ikisi de plakayı okur. Kamera bazlı anahtar iki ayrı olay üretip
    // bariyeri iki kez açıyordu (aç-kapa-aç-kapa).
    private readonly Dictionary<string, DateTime> _recentEvents = new();
    // Gerçek plakalar için pencere. appsettings "Anpr:DedupeWindowSeconds", default 10 sn.
    // DİKKAT: büyütülmemeli — giriş yapıp hemen geri dönen araç çıkışta engellenir; çıkış her durumda açmalı.
    private readonly TimeSpan _dedupeWindow;
    // OKUNAMADI için kısa pencere korunur: her okunamayan araç ayrı kayıt olmalı, aksi halde birbirlerini yutar.
    private static readonly TimeSpan UnreadableDedupeWindow = TimeSpan.FromSeconds(5);

    // Aynı plaka için POS modalı zaten açıksa tekrar açma
    private readonly HashSet<string> _activeExitDialogs = new();

    // Geriye dönük çıkış diyalogu bekleyen/açık plakalar — tekrar tetiklemeyi önler
    private readonly HashSet<string> _pendingRetro = new();
    // Çıkış event'i girişten saniyeler önce gelebildiği için kısa bekleme (sonra tekrar kontrol)
    private static readonly TimeSpan RetroGrace = TimeSpan.FromSeconds(4);

    // Giriş onay modalı: aynı anda yalnız BİR tane açık olsun (üst üste birikmesin).
    private readonly SemaphoreSlim _entryApprovalGate = new(1, 1);
    // Onay modalı oto-kapanış süresi (sn) — operatör karar vermezse reddet. appsettings "Anpr:EntryApprovalTimeoutSeconds", default 30.
    private readonly int _entryApprovalTimeoutSec;

    public AnprEventProcessor(
        HikvisionCallbackServer callback,
        HikvisionAlertStreamClient alertStream,
        CameraService cameras,
        LocalDb db,
        PricingCalculator pricing,
        GateContext gate,
        BranchContext branchCtx,
        NotificationService notify,
        IConfiguration config,
        ILogger<AnprEventProcessor> log)
    {
        _callback = callback;
        _alertStream = alertStream;
        _cameras = cameras;
        _db = db;
        _pricing = pricing;
        _gate = gate;
        _branchCtx = branchCtx;
        _notify = notify;
        _log = log;
        _entryApprovalTimeoutSec = int.TryParse(config["Anpr:EntryApprovalTimeoutSeconds"], out var t) && t > 0 ? t : 30;
        _dedupeWindow = TimeSpan.FromSeconds(int.TryParse(config["Anpr:DedupeWindowSeconds"], out var dw) && dw > 0 ? dw : 10);
    }

    public void Start()
    {
        _callback.AnprDetected += OnAnprDetected;
        _alertStream.AnprDetected += OnAnprDetected;
        _log.LogInformation("[AnprProcessor] ANPR event dinleyicisi aktif (HTTP push + ISAPI alertStream)");
    }

    public void Stop()
    {
        _callback.AnprDetected -= OnAnprDetected;
        _alertStream.AnprDetected -= OnAnprDetected;
    }

    private async void OnAnprDetected(object? sender, AnprEventArgs e)
    {
        // Şube aktif değilse (login yapılmamış) event'i sessizce yut
        if (!_branchCtx.IsActive)
        {
            _log.LogDebug("[AnprProcessor] Şube aktif değil — event atlanıyor ({plate})", e.Plate);
            return;
        }
        try
        {
            var plate = Normalize(e.Plate);
            if (plate.Length < 3) { _log.LogDebug("[AnprProcessor] Plaka kısa, atlanıyor: {p}", plate); return; }

            // Kamera bilgisi (yön/tip VE bariyer rölesi için) — mükerrer filtresinden ÖNCE gerekli.
            var camera = _cameras.FindByIp(e.SourceIp);
            if (camera is null)
            {
                _log.LogWarning("[AnprProcessor] Kamera bulunamadı IP={ip} — event işlenmiyor", e.SourceIp);
                return;
            }

            // Mükerrer filtresi: anahtar BARİYER RÖLESİ + plaka. Aynı bariyeri paylaşan giriş/çıkış
            // kameralarının aynı aracı okuması böylece tek olaya indirilir (önceden kamera IP'si kullanılıyordu
            // ve iki kamera iki ayrı anahtar ürettiği için bariyer iki kez açılıyordu).
            var isUnreadable = plate.Equals("OKUNAMADI", StringComparison.OrdinalIgnoreCase);
            var window = isUnreadable ? UnreadableDedupeWindow : _dedupeWindow;
            var barrierKey = _cameras.BarrierKeyFor(camera);
            var key = $"{barrierKey}|{plate}";
            lock (_recentEvents)
            {
                if (_recentEvents.TryGetValue(key, out var last) && (DateTime.UtcNow - last) < window)
                {
                    _log.LogInformation("[AnprProcessor] Mükerrer atlandı — {p} (kamera {ip}, bariyer {b}, pencere {s}sn)",
                        plate, e.SourceIp, barrierKey, (int)window.TotalSeconds);
                    return;
                }
                _recentEvents[key] = DateTime.UtcNow;
                // Eski kayıtları temizle
                var stale = _recentEvents.Where(kv => (DateTime.UtcNow - kv.Value) > TimeSpan.FromMinutes(2)).Select(kv => kv.Key).ToList();
                foreach (var s in stale) _recentEvents.Remove(s);
            }

            // Yön kararı: camera.Type öncelikli, fallback direction parametresi
            var isExit = camera.Type.Equals("EXIT", StringComparison.OrdinalIgnoreCase)
                      || (camera.Type.Equals("BOTH", StringComparison.OrdinalIgnoreCase)
                          && (e.Direction == "reverse" || e.Direction == "out"));

            if (plate.Equals("OKUNAMADI", StringComparison.OrdinalIgnoreCase))
            {
                if (isExit)
                {
                    // Çıkışta okunamayan plaka — PARKED kaydıyla eşleştirilemez; uyar ve geç.
                    _log.LogWarning("[AnprProcessor] Plaka okunamadı (ÇIKIŞ) — {ip} dir={d}", e.SourceIp, e.Direction);
                    _notify.Warning("Plaka okunamadı", $"Kamera {e.SourceIp} — çıkışta plaka tanınamadı, manuel işlem gerekebilir");
                    return;
                }
                // Girişte okunamayan plaka → yine de OKUNAMADI kaydı + fotoğraf; operatör fotoğraftan düzeltir.
                await HandleUnreadableEntryAsync(camera, e.Image);
                return;
            }

            if (isExit)
                await HandleExitAsync(plate, camera, e.Image);
            else
                await HandleEntryAsync(plate, camera, e.Image);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[AnprProcessor] Event işleme hatası ({plate} {ip})", e.Plate, e.SourceIp);
        }
    }

    /// <summary>Fotoğraf kaynağı: olaya gömülü tanıma karesi varsa onu (anında + doğru), yoksa canlı snapshot (yedek).</summary>
    private Task<string?> CapturePhotoAsync(CameraInfo camera, byte[]? image, string logId, string suffix)
        => image is { Length: > 0 }
            ? _cameras.SaveEmbeddedImageAsync(image, logId, suffix)
            : _cameras.CaptureSnapshotAsync(camera, logId, suffix);

    private async Task HandleEntryAsync(string plate, CameraInfo camera, byte[]? image)
    {
        // Kara liste — web gibi belirgin modal; bariyeri operatör kararına bağla.
        var bl = await _db.IsBlacklistedAsync(plate);
        bool blOverride = true;
        if (bl is not null)
        {
            _log.LogWarning("[AnprProcessor] KARA LİSTE girişi: {p} — {r}", plate, bl.Reason);
            _notify.Error("⚠ Kara liste aracı", $"{plate} kara listede: {bl.Reason}");
            blOverride = await ShowBlacklistDialogAsync(plate, bl, isExit: false);
        }

        // Zaten içeride mi?
        var existing = await _db.FindParkedByPlateAsync(_branchId, plate);
        if (existing is not null)
        {
            _log.LogInformation("[AnprProcessor] {p} zaten içeride, giriş atlandı", plate);
            // Yine de bariyer açılabilir (operatör tekrar geçiriyor) — kara liste reddedildiyse açma
            if (blOverride) await _cameras.OpenBarrierAsync(camera);
            return;
        }

        // Plaka kategorisi (abone / ücretsiz plaka) — ödeme-kapalı onay kararı + bilgi modalı için.
        var (kind, label, detail) = await _db.GetPlateInfoAsync(plate);

        // Kayıt Id'sini ŞİMDİ üret ve fotoğrafı HEMEN al. Olaya gömülü tanıma karesi varsa o kullanılır
        // (anında + araç tam karede); yoksa canlı snapshot'a düşülür. Onay modalı beklenirken arka planda tamamlanır.
        var logId = Guid.NewGuid().ToString();
        var snapshotTask = CapturePhotoAsync(camera, image, logId, "entry");

        // ÖDEME KAPALI + abone DEĞİL + ücretsiz DEĞİL → otomatik açma YOK; operatör onayı iste.
        // (Kara liste diyaloğu zaten gösterildiyse operatör kararını verdi → tekrar sorma.)
        if (blOverride && bl is null && kind == PlateKind.None
            && !await _db.GetBranchPaymentEnabledAsync(_branchId))
        {
            // Aynı anda tek onay modalı — başka bir onay açıksa bu aracı reddet (modallar üst üste birikmesin;
            // araç gerçekten girecekse kamera tekrar okur). Operatör karar vermezse modal {sn} sonra otomatik reddeder.
            if (!await _entryApprovalGate.WaitAsync(0))
            {
                _log.LogInformation("[AnprProcessor] GİRİŞ onay modalı meşgul — {p} reddedildi (üst üste açma yok)", plate);
                _ = snapshotTask;
                return;
            }
            bool approved;
            try { approved = await ShowEntryApprovalAsync(plate, _entryApprovalTimeoutSec); }
            finally { _entryApprovalGate.Release(); }

            if (!approved)
            {
                _log.LogInformation("[AnprProcessor] GİRİŞ reddedildi (ödeme kapalı, abone/ücretsiz değil): {p}", plate);
                _notify.Info("Giriş reddedildi", $"{plate} — operatör izin vermedi/süre doldu (bariyer açılmadı, kayıt yok)");
                _ = snapshotTask;  // çekilmiş olabilir (sahipsiz dosya) — zararsız, kayıt yok
                return;   // kayıt YOK, bariyer YOK
            }
            _log.LogInformation("[AnprProcessor] GİRİŞ operatör onayı ile (ödeme kapalı): {p}", plate);
        }

        var now = DateTime.Now;
        var note = $"Lokal giriş — Kapı: {_gate.DisplayName} (kamera {camera.IpAddress})";
        if (bl is not null) note += blOverride ? " [KARA LİSTE — manuel açıldı]" : " [KARA LİSTE — reddedildi, bariyer açılmadı]";
        var log = new VehicleLog
        {
            Id = logId,
            BranchId = _branchId,
            GateId = _gate.Id,
            PlateNumber = plate,
            EntryTime = now,
            Status = "PARKED",
            Notes = note,
            CreatedAt = now,
            UpdatedAt = now,
            Synced = false,
        };
        await _db.SaveVehicleLogAsync(log);
        _log.LogInformation("[AnprProcessor] GİRİŞ: {p} (Lokal kayıt {id}){bl}", plate, log.Id, bl is not null && !blOverride ? " [KARA LİSTE RED]" : "");

        // Bariyer yalnızca override edildiyse (kara liste reddinde kapalı kalır); fotoğraf zaten algılama anında başladı.
        if (blOverride)
            await _cameras.OpenBarrierAsync(camera);
        var imagePath = await snapshotTask;
        if (!string.IsNullOrEmpty(imagePath))
            await _db.UpdateVehicleLogImagePathAsync(log.Id, entryImagePath: imagePath);

        // Bilgi modalı (3sn, otomatik kapanır) — yalnız araç gerçekten girdiyse (kara liste reddinde gösterme).
        if (blOverride)
            VehicleInfoDialog.ShowFor(plate, isEntry: true, kind, label, detail);
    }

    /// <summary>
    /// Girişte plaka okunamadı (OKUNAMADI) → yine de PARKED kaydı + giriş fotoğrafı + bariyer.
    /// Operatör AnprView'da fotoğrafa bakıp plakayı düzeltir (✏ → PlateEditDialog → lokal kayıt güncellenir).
    /// Dedup YOK: her okunamayan araç ayrı kayıt (aksi halde hepsi tek "OKUNAMADI"da birikirdi).
    /// </summary>
    private async Task HandleUnreadableEntryAsync(CameraInfo camera, byte[]? image)
    {
        var now = DateTime.Now;
        var logId = Guid.NewGuid().ToString();
        // Fotoğrafı HEMEN çek (operatör bununla plakayı okuyup düzeltecek) — onay beklenirken arka planda tamamlanır.
        var snapshotTask = CapturePhotoAsync(camera, image, logId, "entry");

        // ÖDEME KAPALI → okunamayan plaka için OTOMATİK AÇMA YOK; operatör onayı iste (tanımsız araçla aynı gate).
        if (!await _db.GetBranchPaymentEnabledAsync(_branchId))
        {
            if (!await _entryApprovalGate.WaitAsync(0))
            {
                _log.LogInformation("[AnprProcessor] GİRİŞ onay modalı meşgul — OKUNAMADI reddedildi (üst üste açma yok)");
                _ = snapshotTask;
                return;
            }
            bool approved;
            try { approved = await ShowEntryApprovalAsync("OKUNAMADI", _entryApprovalTimeoutSec); }
            finally { _entryApprovalGate.Release(); }

            if (!approved)
            {
                _log.LogInformation("[AnprProcessor] GİRİŞ (OKUNAMADI) reddedildi (ödeme kapalı) — bariyer/kayıt YOK");
                _notify.Info("Giriş reddedildi", "Plaka okunamadı — operatör izin vermedi/süre doldu (bariyer açılmadı, kayıt yok)");
                _ = snapshotTask;  // sahipsiz dosya — zararsız
                return;
            }
            _log.LogInformation("[AnprProcessor] GİRİŞ (OKUNAMADI) operatör onayı ile (ödeme kapalı)");
        }

        var log = new VehicleLog
        {
            Id = logId,
            BranchId = _branchId,
            GateId = _gate.Id,
            PlateNumber = "OKUNAMADI",
            EntryTime = now,
            Status = "PARKED",
            Notes = $"Lokal giriş — PLAKA OKUNAMADI (kamera {camera.IpAddress}) — operatör fotoğraftan düzeltmeli",
            CreatedAt = now,
            UpdatedAt = now,
            Synced = false,
        };
        await _db.SaveVehicleLogAsync(log);
        _log.LogWarning("[AnprProcessor] GİRİŞ (OKUNAMADI): kayıt {id} oluşturuldu — operatör düzeltmeli", log.Id);
        _notify.Warning("Plaka okunamadı", $"Giriş kaydı oluşturuldu ({camera.IpAddress}) — fotoğraftan plakayı düzeltin");

        // Bariyer aç (araç girsin) + giriş fotoğrafı (operatör bununla plakayı okuyup düzeltir)
        var barrierTask = _cameras.OpenBarrierAsync(camera);
        await Task.WhenAll(barrierTask, snapshotTask);
        var imagePath = await snapshotTask;
        if (!string.IsNullOrEmpty(imagePath))
            await _db.UpdateVehicleLogImagePathAsync(log.Id, entryImagePath: imagePath);
    }

    /// <summary>Kara liste alarm modalini UI thread'de aç ve operatör kararını döndür (true: devam/aç, false: reddet/iptal).</summary>
    private static async Task<bool> ShowBlacklistDialogAsync(string plate, BlacklistMatch bl, bool isExit)
    {
        return await Application.Current.Dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dlg = new BlacklistAlertDialog(plate, bl, isExit) { Owner = Application.Current.MainWindow };
                dlg.ShowDialog();
                return dlg.Override;
            }
            catch
            {
                return true; // modal açılamazsa işlemi engelleme (varsayılan: devam)
            }
        }).Task;
    }

    /// <summary>Ödeme kapalı + abone/ücretsiz değil: giriş için operatör onayı modali (timeoutSec sonra oto-reddet).
    /// true=izin ver, false=reddet/süre doldu.</summary>
    private static async Task<bool> ShowEntryApprovalAsync(string plate, int timeoutSec)
    {
        return await Application.Current.Dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dlg = new EntryApprovalDialog(plate, timeoutSec) { Owner = Application.Current.MainWindow };
                dlg.ShowDialog();
                return dlg.Approved;
            }
            catch
            {
                return false; // modal açılamazsa GÜVENLİ taraf: reddet (otomatik açma yok)
            }
        }).Task;
    }

    private async Task HandleExitAsync(string plate, CameraInfo camera, byte[]? image)
    {
        // Ödeme kapalı şube → çıkışta ücret/abone/ücretsiz/retroaktif/POS KONTROLÜ YOK; sadece bariyer.
        if (!await _db.GetBranchPaymentEnabledAsync(_branchId))
        {
            await FreeModeExitAsync(plate, camera, image);
            return;
        }

        // PARKED kaydı bul
        var parked = await _db.FindParkedByPlateAsync(_branchId, plate);
        if (parked is null)
        {
            _log.LogWarning("[AnprProcessor] ÇIKIŞ: {p} için PARKED kaydı bulunamadı (geçmişte giriş yok mu?)", plate);

            // Aynı plaka için bekleyen/açık geriye dönük diyalog varsa tekrar tetikleme
            lock (_pendingRetro)
            {
                if (!_pendingRetro.Add(plate)) return;
            }

            // Çıkış event'i girişten saniyeler önce gelebiliyor (kamera yön/zamanlama).
            // Kısa bekle; bu arada giriş kaydı oluştuysa bu bir yanlış-çıkış (araç giriyor) demektir → vazgeç.
            await Task.Delay(RetroGrace);
            var recheck = await _db.FindParkedByPlateAsync(_branchId, plate);
            if (recheck is not null)
            {
                lock (_pendingRetro) _pendingRetro.Remove(plate);
                _log.LogInformation("[AnprProcessor] {p} için giriş bu arada oluştu — geriye dönük çıkış iptal (yanlış-çıkış)", plate);
                return;
            }

            _notify.Warning("Çıkışta giriş kaydı yok", $"{plate} için içeride kayıt yok — geriye dönük çıkış açılıyor");

            // Geriye Dönük Çıkış diyalogu (plaka dolu) — UI thread, modal
            await Application.Current.Dispatcher.InvokeAsync(() =>
            {
                try
                {
                    var dlg = new RetroactiveExitDialog(plate) { Owner = Application.Current.MainWindow };
                    dlg.ShowDialog();
                }
                catch (Exception ex)
                {
                    _log.LogError(ex, "[AnprProcessor] RetroactiveExitDialog açma hatası: {p}", plate);
                }
                finally
                {
                    lock (_pendingRetro) _pendingRetro.Remove(plate);
                }
            });
            return;
        }

        var now = DateTime.Now;
        var preview = await _pricing.PreviewAsync(_branchId, plate, parked.EntryTime, now);

        // Kara liste çıkışı — web gibi: geçmiş borç toplama + ödeme onayı (modal). Vazgeçilirse PARKED kalır.
        var blx = await _db.IsBlacklistedAsync(plate);
        decimal exitAmount = preview.Amount;
        List<string> settleDebtIds = new();
        if (blx is not null)
        {
            _log.LogWarning("[AnprProcessor] KARA LİSTE çıkışı: {p} — {r}", plate, blx.Reason);
            _notify.Error("⚠ Kara liste aracı (çıkış)", $"{plate} kara listede: {blx.Reason}");
            var debts = await _db.GetPaymentPendingDebtsForPlateAsync(_branchId, plate, parked.Id);
            var res = await ShowBlacklistExitDialogAsync(plate, blx, preview.Amount, preview.DurationMinutes, parked.EntryTime, debts);
            if (!res.proceed)
            {
                _log.LogInformation("[AnprProcessor] {p} çıkış operatörce iptal (kara liste) — PARKED kalıyor", plate);
                return;
            }
            exitAmount = res.total;
            settleDebtIds = res.ids;
        }

        // Ücretsiz / abone (ve kara liste borcu yoksa) → direkt çıkış, POS yok
        if (exitAmount <= 0)
        {
            await _db.UpdateVehicleLogStatusAsync(
                parked.Id, "EXITED",
                exitTime: now, amount: 0, duration: preview.DurationMinutes,
                appendNote: $"Kapı: {_gate.DisplayName} — " + (preview.IsSubscriber ? "Abone çıkışı" : (preview.HasFreePlate ? "Ücretsiz plaka çıkışı" : "Ücret 0")));
            await _db.SavePaymentAsync(new Payment
            {
                VehicleLogId = parked.Id,
                BranchId = _branchId,
                GateId = _gate.Id,
                Amount = 0,
                PaymentMethod = "FREE",
                Status = "COMPLETED",
                PaidAt = now,
            });
            // Bariyer + çıkış snapshot paralel
            var barrierTask = _cameras.OpenBarrierAsync(camera);
            var snapTask = CapturePhotoAsync(camera, image, parked.Id, "exit");
            await Task.WhenAll(barrierTask, snapTask);
            var snapPath = await snapTask;
            if (!string.IsNullOrEmpty(snapPath))
                await _db.UpdateVehicleLogImagePathAsync(parked.Id, exitImagePath: snapPath);
            _log.LogInformation("[AnprProcessor] ÇIKIŞ (ücretsiz): {p}", plate);

            // Bilgi modalı (3sn) — abone/ücretsiz çıkış (ücretli çıkışta POS modalı zaten gösteriyor).
            var (kindX, labelX, detailX) = await _db.GetPlateInfoAsync(plate);
            VehicleInfoDialog.ShowFor(plate, isEntry: false, kindX, labelX, detailX);
            return;
        }

        // Tutar var → PaymentWaitDialog (POS auto-trigger) — UI thread
        var dialogKey = parked.Id;
        lock (_activeExitDialogs)
        {
            if (_activeExitDialogs.Contains(dialogKey))
            {
                _log.LogDebug("[AnprProcessor] {p} için modal zaten açık", plate);
                return;
            }
            _activeExitDialogs.Add(dialogKey);
        }

        // Plaka okundu + ücret var → kaydı "Ödeme Bekliyor" (PAYMENT_PENDING) statüsüne çek (exit_time YOK, araç hâlâ içeride).
        // Ödeme tamamlanınca PaymentWaitDialog EXITED yapar; iptal/başarısızsa PAYMENT_PENDING kalır (operatör sonra tahsil eder).
        if (parked.Status != "PAYMENT_PENDING")
            await _db.UpdateVehicleLogStatusAsync(parked.Id, "PAYMENT_PENDING", amount: exitAmount, duration: preview.DurationMinutes);

        await Application.Current.Dispatcher.InvokeAsync(async () =>
        {
            try
            {
                var dlg = new PaymentWaitDialog(parked.Id, plate, exitAmount,
                    new Dictionary<string, decimal>(preview.AmountsByCode),
                    new List<ExemptionTypeRef>(preview.ExemptionTypes),
                    preview.DurationMinutes)
                {
                    Owner = Application.Current.MainWindow,
                };
                dlg.Show(); // modal olmasın, non-blocking — operatör paralel iş yapabilsin
                dlg.Closed += async (_, _) =>
                {
                    lock (_activeExitDialogs) _activeExitDialogs.Remove(dialogKey);

                    if (dlg.PaymentCompleted)
                    {
                        // Kara liste geçmiş borçlarını kapat (varsa) — ödeme tek seferde toplandı, çift sayım yok
                        foreach (var debtId in settleDebtIds)
                            await SettlePastDebtAsync(debtId, parked.Id);

                        // Kayıt (EXITED + Payment + final tutar/istisna) PaymentWaitDialog tarafından yapıldı.
                        // Burada yalnızca bariyer aç + çıkış snapshot — tutarı TEKRAR yazma (clobber'ı önler).
                        var bTask = _cameras.OpenBarrierAsync(camera);
                        var sTask = CapturePhotoAsync(camera, image, parked.Id, "exit");
                        await Task.WhenAll(bTask, sTask);
                        var sPath = await sTask;
                        if (!string.IsNullOrEmpty(sPath))
                            await _db.UpdateVehicleLogImagePathAsync(parked.Id, exitImagePath: sPath);
                        _log.LogInformation("[AnprProcessor] ÇIKIŞ (POS): {p} ₺{a} istisna={ex} borçKapatıldı={d}", plate, dlg.FinalAmount, dlg.AppliedExemptionCode ?? "-", settleDebtIds.Count);
                    }
                    else
                    {
                        // Operatör iptal etti veya POS başarısız — kayıt ÖDEME BEKLİYOR (PAYMENT_PENDING) kalır;
                        // operatör tablodan "Ödeme Al" ile sonra tahsil edebilir, bariyer açılmadı.
                        _log.LogWarning("[AnprProcessor] ÇIKIŞ iptal/başarısız: {p} (Ödeme Bekliyor kalıyor)", plate);
                    }
                };
            }
            catch (Exception ex)
            {
                lock (_activeExitDialogs) _activeExitDialogs.Remove(dialogKey);
                _log.LogError(ex, "[AnprProcessor] PaymentWaitDialog açma hatası: {p}", plate);
            }
        });
    }

    /// <summary>Ödeme kapalı şube: çıkışta hiçbir ücret/abone/ücretsiz/retroaktif/POS kontrolü yapmadan bariyeri aç.
    /// PARKED kayıt varsa EXITED(0) kapat; yoksa yalnız bariyer (free lot — giriş kaydı zorunlu değil).</summary>
    private async Task FreeModeExitAsync(string plate, CameraInfo camera, byte[]? image)
    {
        var parked = await _db.FindParkedByPlateAsync(_branchId, plate);
        var t = DateTime.Now;
        if (parked is not null)
        {
            var dur = (int)Math.Round((t - parked.EntryTime).TotalMinutes);
            await _db.UpdateVehicleLogStatusAsync(parked.Id, "EXITED",
                exitTime: t, amount: 0, duration: dur,
                appendNote: $"Kapı: {_gate.DisplayName} — Çıkış (ödeme kapalı şube)");
            await _db.SavePaymentAsync(new Payment
            {
                VehicleLogId = parked.Id, BranchId = _branchId, GateId = _gate.Id,
                Amount = 0, PaymentMethod = "FREE", Status = "COMPLETED", PaidAt = t,
            });
            var b = _cameras.OpenBarrierAsync(camera);
            var s = CapturePhotoAsync(camera, image, parked.Id, "exit");
            await Task.WhenAll(b, s);
            var sp = await s;
            if (!string.IsNullOrEmpty(sp)) await _db.UpdateVehicleLogImagePathAsync(parked.Id, exitImagePath: sp);
        }
        else
        {
            await _cameras.OpenBarrierAsync(camera);   // giriş kaydı yok → sadece bariyer
        }
        _log.LogInformation("[AnprProcessor] ÇIKIŞ (ödeme kapalı şube): {p} (kayıt={k})", plate, parked is not null);
        VehicleInfoDialog.ShowFor(plate, isEntry: false, PlateKind.None, null, null);
    }

    /// <summary>Kara liste çıkış modalini (geçmiş borç toplama) UI thread'de aç; (proceed, total, ids) döndür.</summary>
    private async Task<(bool proceed, decimal total, List<string> ids)> ShowBlacklistExitDialogAsync(
        string plate, BlacklistMatch bl, decimal currentAmount, int durationMinutes, DateTime entryTime, List<PastDebt> debts)
    {
        return await Application.Current.Dispatcher.InvokeAsync(() =>
        {
            try
            {
                var dlg = new BlacklistExitDialog(plate, bl, currentAmount, durationMinutes, entryTime, debts)
                {
                    Owner = Application.Current.MainWindow,
                };
                dlg.ShowDialog();
                return (dlg.Proceed, dlg.TotalAmount, dlg.SelectedDebtIds);
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "[AnprProcessor] BlacklistExitDialog hatası");
                return (true, currentAmount, new List<string>()); // hata → normal tutarla devam, borç toplamadan
            }
        }).Task;
    }

    /// <summary>Geçmiş borcu kapat: EXITED + amount 0 + ₺0 COMPLETED payment (ödeme çıkış tutarında toplandı).</summary>
    private async Task SettlePastDebtAsync(string debtLogId, string coveredByLogId)
    {
        try
        {
            var now = DateTime.Now;
            await _db.UpdateVehicleLogStatusAsync(
                debtLogId, "EXITED",
                exitTime: now, amount: 0,
                appendNote: $"Geçmiş borç tahsil edildi — kara liste çıkışı {coveredByLogId} ile kapatıldı");
            await _db.SavePaymentAsync(new Payment
            {
                VehicleLogId = debtLogId,
                BranchId = _branchId,
                GateId = _gate.Id,
                Amount = 0,
                PaymentMethod = "FREE",
                Status = "COMPLETED",
                PaidAt = now,
                Synced = false,
            });
            _log.LogInformation("[AnprProcessor] Geçmiş borç kapatıldı: {id} (çıkış {c})", debtLogId, coveredByLogId);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[AnprProcessor] Geçmiş borç kapatma hatası: {id}", debtLogId);
        }
    }

    private static string Normalize(string p) =>
        (p ?? "").Replace(" ", "").ToUpperInvariant();
}
