using System.Windows;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;
using ParkNetDesktop.Views;

namespace ParkNetDesktop.Services;

/// <summary>
/// HikvisionCallbackServer'dan gelen ANPR event'lerini lokal olarak işler.
/// Self-sufficient mod: backend erişimi olmasa da giriş/çıkış kaydı oluşturur,
/// bariyeri açar. Girişte izinli plaka otomatik geçer; diğerleri (okunamayan dahil) operatör onayına düşer.
/// Çıkışta bariyer her durumda açılır. SyncService kayıtları backend'e push eder.
/// </summary>
public class AnprEventProcessor
{
    private readonly HikvisionCallbackServer _callback;
    private readonly HikvisionAlertStreamClient _alertStream;
    private readonly CameraService _cameras;
    private readonly LocalDb _db;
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

    // Giriş onay modalı: aynı anda yalnız BİR tane açık olsun (üst üste birikmesin).
    private readonly SemaphoreSlim _entryApprovalGate = new(1, 1);
    // Onay modalı oto-kapanış süresi (sn) — operatör karar vermezse reddet. appsettings "Anpr:EntryApprovalTimeoutSeconds", default 30.
    private readonly int _entryApprovalTimeoutSec;

    public AnprEventProcessor(
        HikvisionCallbackServer callback,
        HikvisionAlertStreamClient alertStream,
        CameraService cameras,
        LocalDb db,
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
        var branchId = _branchId;

        // Kara liste — web gibi belirgin modal; bariyeri operatör kararına bağla.
        var bl = await _db.IsBlacklistedAsync(branchId, plate);
        bool blOverride = true;
        if (bl is not null)
        {
            _log.LogWarning("[AnprProcessor] KARA LİSTE girişi: {p} — {r}", plate, bl.Reason);
            _notify.Error("⚠ Kara liste aracı", $"{plate} kara listede: {bl.Reason}");
            blOverride = await ShowBlacklistDialogAsync(plate, bl, isExit: false);
        }

        // Zaten içeride mi?
        var existing = await _db.FindParkedByPlateAsync(branchId, plate);
        if (existing is not null)
        {
            _log.LogInformation("[AnprProcessor] {p} zaten içeride, giriş atlandı", plate);
            // Kayıt içeride görünse de fiilen dışarıda olabilir: izinli plaka değilse bariyer için operatör onayı iste.
            if (blOverride && bl is null)
            {
                var exInfo = await _db.GetPlateInfoAsync(branchId, plate);
                if (!exInfo.IsFreePlate && !await RequestEntryApprovalAsync(plate))
                {
                    _log.LogInformation("[AnprProcessor] {p} içeride görünüyor, izinli değil — operatör onaylamadı, bariyer açılmadı", plate);
                    _notify.Info("Giriş reddedildi", $"{plate} — izinli plaka değil, operatör izin vermedi/süre doldu (bariyer açılmadı)");
                    return;
                }
            }
            // Kara liste reddedildiyse açma
            if (blOverride) await _cameras.OpenBarrierAsync(camera);
            return;
        }

        // İzinli plaka mı? (aktif şubenin izinli plaka cache'i)
        var info = await _db.GetPlateInfoAsync(branchId, plate);

        // Kayıt Id'sini ŞİMDİ üret ve fotoğrafı HEMEN al. Olaya gömülü tanıma karesi varsa o kullanılır
        // (anında + araç tam karede); yoksa canlı snapshot'a düşülür. Onay modalı beklenirken arka planda tamamlanır.
        var logId = Guid.NewGuid().ToString();
        var snapshotTask = CapturePhotoAsync(camera, image, logId, "entry");

        // İzinli plaka DEĞİL → otomatik açma YOK; operatör onayı iste.
        // (Kara liste diyaloğu zaten gösterildiyse operatör kararını verdi → tekrar sorma.)
        if (blOverride && bl is null && !info.IsFreePlate)
        {
            if (!await RequestEntryApprovalAsync(plate))
            {
                _log.LogInformation("[AnprProcessor] GİRİŞ reddedildi (izinli plaka değil): {p}", plate);
                _notify.Info("Giriş reddedildi", $"{plate} — operatör izin vermedi/süre doldu (bariyer açılmadı, kayıt yok)");
                _ = snapshotTask;  // çekilmiş olabilir (sahipsiz dosya) — zararsız, kayıt yok
                return;   // kayıt YOK, bariyer YOK
            }
            _log.LogInformation("[AnprProcessor] GİRİŞ operatör onayı ile: {p}", plate);
        }

        var now = DateTime.Now;
        var note = $"Lokal giriş — Kapı: {_gate.DisplayName} (kamera {camera.IpAddress})";
        if (info.IsFreePlate) note += " [İzinli plaka]";
        else if (bl is null) note += " [Operatör onayı]";
        if (bl is not null) note += blOverride ? " [KARA LİSTE — manuel açıldı]" : " [KARA LİSTE — reddedildi, bariyer açılmadı]";
        var log = new VehicleLog
        {
            Id = logId,
            BranchId = branchId,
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
            VehicleInfoDialog.ShowFor(plate, isEntry: true, info);
    }

    /// <summary>
    /// Girişte plaka okunamadı (OKUNAMADI) → operatör onayı; onaylanırsa PARKED kaydı + giriş fotoğrafı + bariyer.
    /// Operatör AnprView'da fotoğrafa bakıp plakayı düzeltir (✏ → PlateEditDialog → lokal kayıt güncellenir).
    /// Dedup YOK: her okunamayan araç ayrı kayıt (aksi halde hepsi tek "OKUNAMADI"da birikirdi).
    /// </summary>
    private async Task HandleUnreadableEntryAsync(CameraInfo camera, byte[]? image)
    {
        var branchId = _branchId;
        var logId = Guid.NewGuid().ToString();
        // Fotoğrafı HEMEN çek (operatör bununla plakayı okuyup düzeltecek) — onay beklenirken arka planda tamamlanır.
        var snapshotTask = CapturePhotoAsync(camera, image, logId, "entry");

        // Okunamayan plaka izinli plaka olarak tanınamaz → OTOMATİK AÇMA YOK; operatör onayı iste.
        if (!await RequestEntryApprovalAsync("OKUNAMADI"))
        {
            _log.LogInformation("[AnprProcessor] GİRİŞ (OKUNAMADI) reddedildi — bariyer/kayıt YOK");
            _notify.Info("Giriş reddedildi", "Plaka okunamadı — operatör izin vermedi/süre doldu (bariyer açılmadı, kayıt yok)");
            _ = snapshotTask;  // sahipsiz dosya — zararsız
            return;
        }
        _log.LogInformation("[AnprProcessor] GİRİŞ (OKUNAMADI) operatör onayı ile");

        var now = DateTime.Now;
        var log = new VehicleLog
        {
            Id = logId,
            BranchId = branchId,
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

    /// <summary>
    /// Giriş onay modalı — aynı anda tek modal: başka bir onay açıksa bu araç reddedilir (modallar üst üste birikmesin;
    /// araç gerçekten girecekse kamera tekrar okur). Operatör karar vermezse modal süre sonunda otomatik reddeder.
    /// </summary>
    private async Task<bool> RequestEntryApprovalAsync(string plate)
    {
        if (!await _entryApprovalGate.WaitAsync(0))
        {
            _log.LogInformation("[AnprProcessor] GİRİŞ onay modalı meşgul — {p} reddedildi (üst üste açma yok)", plate);
            return false;
        }
        try { return await ShowEntryApprovalAsync(plate, _entryApprovalTimeoutSec); }
        finally { _entryApprovalGate.Release(); }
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

    /// <summary>İzinli plaka olmayan araç için giriş onayı modali (timeoutSec sonra oto-reddet).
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

    /// <summary>Çıkış: PARKED kayıt varsa EXITED (çıkış zamanı + süre) yapılır ve çıkış fotoğrafı alınır;
    /// kayıt yoksa yalnız bariyer açılır (giriş kaydı zorunlu değil).</summary>
    private async Task HandleExitAsync(string plate, CameraInfo camera, byte[]? image)
    {
        var branchId = _branchId;
        var parked = await _db.FindParkedByPlateAsync(branchId, plate);
        var t = DateTime.Now;
        if (parked is not null)
        {
            var dur = (int)Math.Round((t - parked.EntryTime).TotalMinutes);
            await _db.UpdateVehicleLogStatusAsync(parked.Id, "EXITED",
                exitTime: t, duration: dur,
                appendNote: $"Kapı: {_gate.DisplayName} — Çıkış");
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
        _log.LogInformation("[AnprProcessor] ÇIKIŞ: {p} (kayıt={k})", plate, parked is not null);
        var info = await _db.GetPlateInfoAsync(branchId, plate);
        VehicleInfoDialog.ShowFor(plate, isEntry: false, info);
    }

    private static string Normalize(string p) =>
        (p ?? "").Replace(" ", "").ToUpperInvariant();
}
