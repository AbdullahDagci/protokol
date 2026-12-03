using System.Net.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Kamera bilgilerini cache'ler ve snapshot/RTSP URL'lerini üretir.
/// Canlı görüntü için CameraView control LibVLCSharp ile RTSP'i çalar.
/// </summary>
public class CameraService
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly GateContext _gate;
    private readonly BranchContext _branchCtx;
    private readonly ILogger<CameraService> _log;
    private readonly NotificationService _notify;
    private List<CameraInfo> _cameras = new();
    private DateTime _lastFetch = DateTime.MinValue;
    // Kamera senkronunu seri kıl: eşzamanlı master pull'lar (çift tetik) yinelenen kamera ekleyemesin.
    private readonly SemaphoreSlim _syncLock = new(1, 1);
    // Bariyer rölesinin bağlı olduğu kamera çıkış kanalı. appsettings "Camera:BarrierOutputId" ile override, default 1.
    private readonly int _barrierOutputId;
    // Bariyer rölesinin bağlı olduğu kameranın IP'si. Saha kablajında bariyer rölesi plakayı okuyan
    // kameranın (giriş/çıkış) KENDİ IO çıkışında olmayabilir; tek bir kameranın rölesine bağlı olabilir
    // (örn. .14 girişi okur ama bariyer rölesi .15'e bağlı). Tanımlıysa TÜM bariyer tetikleri bu kameranın
    // rölesine gider; boş/bulunamazsa tetik, çağrıda verilen kameraya gider (eski davranış).
    // appsettings "Camera:BarrierIp" ile ayarlanır (boş = eski davranış).
    private readonly string _barrierIp;
    // Bariyer rölesi açık tutma süresi (ms): high → bekle → low. appsettings "Camera:BarrierHoldMs" ile override, default 2000 (2 sn).
    private readonly int _barrierHoldMs;
    // Röle IP'si → bekleyen otomatik kapanış. Aynı röleye yeni tetik gelince bekleyen kapanış iptal edilip
    // süre baştan başlar; böylece mükerrer okuma bariyeri kapatıp yeniden açmak yerine AÇIK TUTAR.
    private readonly Dictionary<string, CancellationTokenSource> _pendingClose = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _closeLock = new();
    // Snapshot sıkıştırma: maks genişlik (px) — bundan büyük kareler ölçeklenir. appsettings "Camera:SnapshotMaxWidth", default 1280. 0=ölçekleme yok.
    private readonly int _snapshotMaxWidth;
    // Snapshot JPEG kalitesi (1-100). appsettings "Camera:SnapshotJpegQuality", default 70.
    private readonly int _snapshotJpegQuality;
    // Lokal fotoğraf saklama süresi (gün) — bundan eski snapshot'lar günlük temizlikte silinir. appsettings "Camera:PhotoRetentionDays", default 30.
    private readonly int _photoRetentionDays;

    private string _branchId => _branchCtx.CurrentBranchId ?? "";

    public CameraService(ApiClient api, LocalDb db, GateContext gate, BranchContext branchCtx, NotificationService notify, ILogger<CameraService> log, IConfiguration config)
    {
        _api = api;
        _db = db;
        _gate = gate;
        _branchCtx = branchCtx;
        _notify = notify;
        _log = log;
        _barrierOutputId = int.TryParse(config["Camera:BarrierOutputId"], out var b) && b > 0 ? b : 1;     // output 1; appsettings ile override
        _barrierIp       = config["Camera:BarrierIp"]?.Trim() ?? "";                                        // boş = tetik çağrıdaki kameraya gider
        _barrierHoldMs   = int.TryParse(config["Camera:BarrierHoldMs"], out var h) && h >= 0 ? h : 2000;   // 2 sn; appsettings ile override
        _snapshotMaxWidth   = int.TryParse(config["Camera:SnapshotMaxWidth"], out var w) && w >= 0 ? w : 1280;       // 1280px; appsettings ile override
        _snapshotJpegQuality = int.TryParse(config["Camera:SnapshotJpegQuality"], out var q) && q is > 0 and <= 100 ? q : 70; // %70; appsettings ile override
        _photoRetentionDays  = int.TryParse(config["Camera:PhotoRetentionDays"], out var rd) && rd > 0 ? rd : 30;             // 30 gün; appsettings ile override
    }

    /// <summary>Saklama süresinden (varsayılan 30 gün) eski lokal snapshot dosyalarını siler — disk birikmesini önler.
    /// Günlük çağrılır (CronScheduler). Silinen dosya sayısını döner.</summary>
    public int CleanupOldPhotos()
    {
        try
        {
            var dir = System.IO.Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "ParkNetDesktop", "photos");
            if (!System.IO.Directory.Exists(dir)) return 0;

            var cutoff = DateTime.Now.AddDays(-_photoRetentionDays);
            int deleted = 0;
            foreach (var f in System.IO.Directory.EnumerateFiles(dir, "*.jpg"))
            {
                try
                {
                    if (System.IO.File.GetLastWriteTime(f) < cutoff) { System.IO.File.Delete(f); deleted++; }
                }
                catch { /* dosya kilitli/erişilemez → atla */ }
            }
            if (deleted > 0)
                _log.LogInformation("[Camera] {n} eski fotoğraf silindi (>{d} gün)", deleted, _photoRetentionDays);
            return deleted;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Camera] Eski foto temizleme hatası");
            return 0;
        }
    }

    /// <summary>Kameradan gelen JPEG'i yeniden boyutlandırıp (maks genişlik) daha düşük kalitede sıkıştırır.
    /// Disk + sync (base64) yükünü azaltır. Çözme/kodlama başarısızsa orijinal byte'ları döndürür (asla veri kaybı yok).</summary>
    private byte[] CompressJpeg(byte[] original)
    {
        try
        {
            using var inStream = new System.IO.MemoryStream(original);
            var decoder = System.Windows.Media.Imaging.BitmapDecoder.Create(
                inStream,
                System.Windows.Media.Imaging.BitmapCreateOptions.PreservePixelFormat,
                System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
            System.Windows.Media.Imaging.BitmapSource src = decoder.Frames[0];

            if (_snapshotMaxWidth > 0 && src.PixelWidth > _snapshotMaxWidth)
            {
                double scale = (double)_snapshotMaxWidth / src.PixelWidth;
                src = new System.Windows.Media.Imaging.TransformedBitmap(
                    src, new System.Windows.Media.ScaleTransform(scale, scale));
            }
            src.Freeze();

            var encoder = new System.Windows.Media.Imaging.JpegBitmapEncoder { QualityLevel = _snapshotJpegQuality };
            encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(src));
            using var outStream = new System.IO.MemoryStream();
            encoder.Save(outStream);
            var result = outStream.ToArray();
            // Sıkıştırma büyütürse (zaten küçük/optimize JPEG) orijinali tut.
            return result.Length > 0 && result.Length < original.Length ? result : original;
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Camera] JPEG sıkıştırma başarısız, orijinal kaydediliyor: {msg}", ex.Message);
            return original;
        }
    }

    public IReadOnlyList<CameraInfo> Cameras => _cameras;

    /// <summary>
    /// Kameraları LocalDb'den yükler. LocalDb boşsa (ilk kurulum) backend'den seed eder.
    /// Settings UI'dan ekleme/silme yapıldığında bu method'u tekrar çağırarak cache yenile.
    /// </summary>
    public async Task<IReadOnlyList<CameraInfo>> RefreshAsync(CancellationToken ct = default)
    {
        try
        {
            var local = await _db.GetCamerasAsync(_branchId);

            // LocalDb boşsa backend'den ilk seed — idempotent/kilitli reconcile yolundan geçir
            // (çift tetikte yinelenen kamera oluşmasın; ayrıca IP ile eşleştirme + mirror garantisi).
            if (local.Count == 0)
            {
                _log.LogInformation("[Camera] LocalDb boş — backend'den initial seed");
                try
                {
                    await SyncFromBackendAsync(ct);
                    local = await _db.GetCamerasAsync(_branchId);
                    _log.LogInformation("[Camera] {n} kamera backend'den seed edildi", local.Count);
                }
                catch (Exception ex)
                {
                    _log.LogWarning(ex, "[Camera] Backend seed başarısız (offline?) — LocalDb boş kalıyor");
                }
            }

            // Gate.CameraIps tanımlıysa sadece bu kapının kameralarını tut
            if (_gate.CameraIps.Count > 0)
            {
                var whitelist = new HashSet<string>(_gate.CameraIps, StringComparer.OrdinalIgnoreCase);
                _cameras = local.Where(c => whitelist.Contains(c.IpAddress)).ToList();
                var dropped = local.Count - _cameras.Count;
                _log.LogInformation("[Camera] {kept}/{total} kamera yüklendi ({drop} farklı kapıya ait, atlandı) — Kapı: {g}",
                    _cameras.Count, local.Count, dropped, _gate.DisplayName);
            }
            else
            {
                _cameras = local;
                _log.LogInformation("[Camera] {n} kamera yüklendi (gate filtresi yok, tüm şube)", _cameras.Count);
            }

            _lastFetch = DateTime.UtcNow;
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Camera] Yükleme hatası");
        }
        return _cameras;
    }

    /// <summary>Operatörce eklenen/düzenlenen kamera mı? Bunlar backend sync'inde korunur (silinmez/üzerine yazılmaz).</summary>
    private static bool IsBackendSourced(string? source)
        => !string.Equals(source, "local", StringComparison.OrdinalIgnoreCase)
           && !string.Equals(source, "edited", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Cloud → local kamera senkronizasyonu: LocalDb'yi backend'in AYNASI yapar (backend-kaynaklı kameralar için).
    /// IP ile eşleştirir: ekler / değişeni günceller / backend'de OLMAYANI siler / aynı-IP yinelenenleri temizler.
    /// Operatörce eklenenlere (source 'local'/'edited') DOKUNMAZ. Eşzamanlı çağrılar _syncLock ile serileştirilir
    /// (çift master-pull yinelenen kamera ekleyemez). Değişiklik olduysa true döner (çağıran RefreshAsync ile yeniler).
    /// </summary>
    public async Task<bool> SyncFromBackendAsync(CancellationToken ct = default)
    {
        await _syncLock.WaitAsync(ct);
        try
        {
            var remote = await _api.GetCamerasAsync(ct);
            if (remote.Count == 0) return false;  // boş/şüpheli yanıt → koruma amaçlı hiç dokunma (silme dahil)

            var remoteIps = new HashSet<string>(remote.Select(r => r.IpAddress), StringComparer.OrdinalIgnoreCase);
            var localFull = await _db.GetCamerasFullAsync(_branchId);
            bool changed = false;

            // 1) Aynı IP'den birden fazla backend-kaynaklı satır varsa fazlalıkları sil (geçmiş çift-pull artıkları).
            var seenIps = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var l in localFull.Where(l => IsBackendSourced(l.Source)).OrderBy(l => l.UpdatedAt))
            {
                if (!seenIps.Add(l.IpAddress))
                {
                    await _db.DeleteCameraAsync(l.Id);
                    changed = true;
                    _log.LogInformation("[Camera] Yinelenen kamera lokalden silindi: {ip}", l.IpAddress);
                }
            }
            if (changed) localFull = await _db.GetCamerasFullAsync(_branchId);

            // 2) Backend'deki her kamerayı IP ile eşleştirip ekle/güncelle.
            foreach (var r in remote)
            {
                var match = localFull.FirstOrDefault(l =>
                    string.Equals(l.IpAddress, r.IpAddress, StringComparison.OrdinalIgnoreCase));

                if (match is null)
                {
                    // Yeni backend kamerası → ekle
                    await _db.UpsertCameraAsync(new CameraRecord
                    {
                        Id = Guid.NewGuid().ToString(),
                        BranchId = _branchId,
                        Name = $"{r.Type} - {r.IpAddress}",
                        IpAddress = r.IpAddress,
                        Port = 80,
                        Username = r.Username,
                        Password = r.Password,
                        Type = r.Type,
                        OutputId = r.OutputId,
                        IsActive = true,
                        Source = "backend",
                        Synced = true,
                    });
                    changed = true;
                    _log.LogInformation("[Camera] Backend'den yeni kamera eklendi: {ip} ({t})", r.IpAddress, r.Type);
                }
                else if (IsBackendSourced(match.Source))
                {
                    // Backend-kaynaklı mevcut kamera → değişen alan varsa güncelle (Name/Port operatöre ait, korunur)
                    bool diff = match.Username != r.Username
                             || match.Password != r.Password
                             || !string.Equals(match.Type, r.Type, StringComparison.OrdinalIgnoreCase)
                             || match.OutputId != r.OutputId;
                    if (diff)
                    {
                        match.Username = r.Username;
                        match.Password = r.Password;
                        match.Type = r.Type;
                        match.OutputId = r.OutputId;
                        match.Source = "backend";
                        match.Synced = true;
                        await _db.UpsertCameraAsync(match);
                        changed = true;
                        _log.LogInformation("[Camera] Backend kamerası güncellendi: {ip}", r.IpAddress);
                    }
                }
            }

            // 3) MIRROR: backend'den KALDIRILMIŞ backend-kaynaklı kameraları lokalden sil (operatör-eklenenlere dokunma).
            //    Web'de 2 kamera varsa desktop'ta da tam 2 backend kamerası kalır — bayat IP'ler birikmez.
            foreach (var l in localFull.Where(l => IsBackendSourced(l.Source) && !remoteIps.Contains(l.IpAddress)))
            {
                await _db.DeleteCameraAsync(l.Id);
                changed = true;
                _log.LogInformation("[Camera] Backend'de olmayan kamera lokalden silindi: {ip}", l.IpAddress);
            }

            return changed;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Camera] Backend sync hatası (offline?)");
            return false;
        }
        finally { _syncLock.Release(); }
    }

    public CameraInfo? FindByIp(string ip) =>
        _cameras.FirstOrDefault(c => c.IpAddress == ip);

    /// <summary>
    /// Kameranın ISAPI snapshot endpoint'inden JPEG çeker ve disk'e yazar.
    /// Hedef: %APPDATA%/ParkNetDesktop/photos/{vehicleLogId}_(entry|exit).jpg
    /// Başarılıysa lokal path'i döner, başarısızsa null.
    /// </summary>
    public async Task<string?> CaptureSnapshotAsync(CameraInfo camera, string vehicleLogId, string suffix, CancellationToken ct = default)
    {
        try
        {
            using var handler = new HttpClientHandler
            {
                Credentials = new System.Net.NetworkCredential(camera.Username, camera.Password),
                ServerCertificateCustomValidationCallback = (_, _, _, _) => true,
            };
            using var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(5) };

            var url = camera.SnapshotUrl; // http://ip:port/ISAPI/Streaming/channels/101/picture
            var raw = await http.GetByteArrayAsync(url, ct);
            if (raw.Length == 0)
            {
                _log.LogWarning("[Camera] Snapshot boş döndü ({ip})", camera.IpAddress);
                _notify.Warning("Fotoğraf alınamadı", $"Kamera {camera.IpAddress}: boş yanıt");
                return null;
            }

            return await WriteSnapshotAsync(raw, vehicleLogId, suffix, ct);
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Camera] Snapshot başarısız ({ip}): {msg}", camera.IpAddress, ex.Message);
            _notify.Warning("Fotoğraf alınamadı", $"Kamera {camera.IpAddress}: {ex.Message}");
            return null;
        }
    }

    /// <summary>ANPR olayına gömülü (tanıma anı) JPEG'i sıkıştırıp diske yazar — canlı snapshot'a gerek kalmadan,
    /// anında ve doğru kareli. Başarılıysa lokal path, başarısızsa null.</summary>
    public async Task<string?> SaveEmbeddedImageAsync(byte[] jpeg, string vehicleLogId, string suffix, CancellationToken ct = default)
    {
        try
        {
            if (jpeg is null || jpeg.Length < 100) return null;
            return await WriteSnapshotAsync(jpeg, vehicleLogId, suffix, ct);
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Camera] Gömülü foto yazılamadı: {msg}", ex.Message);
            return null;
        }
    }

    /// <summary>Ham JPEG'i sıkıştırıp %APPDATA%/ParkNetDesktop/photos/{logId}_{suffix}.jpg olarak yazar.</summary>
    private async Task<string?> WriteSnapshotAsync(byte[] raw, string vehicleLogId, string suffix, CancellationToken ct)
    {
        // Diske yazmadan önce sıkıştır (yeniden boyutlandır + düşük kalite) — disk + gece sync (base64) yükünü azaltır.
        var bytes = CompressJpeg(raw);
        var dir = System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "ParkNetDesktop", "photos");
        System.IO.Directory.CreateDirectory(dir);
        var fileName = $"{vehicleLogId}_{suffix}.jpg";
        var fullPath = System.IO.Path.Combine(dir, fileName);
        await System.IO.File.WriteAllBytesAsync(fullPath, bytes, ct);
        _log.LogInformation("[Camera] Foto kaydedildi: {file} ({n} KB, ham {r} KB)", fileName, bytes.Length / 1024, raw.Length / 1024);
        return fullPath;
    }

    /// <summary>
    /// Hikvision ISAPI relay (alarm output) tetiği:
    /// <c>outputState=high</c> gönder → çağrıyı bekletmeden dön → _barrierHoldMs (varsayılan 2 sn) sonra otomatik
    /// <c>outputState=low</c> (fire-and-forget auto-close). Kanal = _barrierOutputId (default 1).
    /// KRİTİK: IOPortData gövdesi namespace'li (version="2.0"/xmlns) olmalı — bu kameralarda namespace'siz
    /// gövde firmware'de 200 döner AMA röleyi uygulamaz. Auth: handler.Credentials ile Digest.
    /// </summary>
    /// <summary>Bariyer rölesinin bağlı olduğu kamerayı çözer: "Camera:BarrierIp" tanımlı ve listede varsa
    /// o kamera, değilse çağrıda verilen kamera (eski davranış).</summary>
    private CameraInfo ResolveBarrierCamera(CameraInfo requested)
    {
        if (string.IsNullOrWhiteSpace(_barrierIp)) return requested;
        if (string.Equals(_barrierIp, requested.IpAddress, StringComparison.OrdinalIgnoreCase)) return requested;
        var relay = FindByIp(_barrierIp);
        if (relay is null)
        {
            _log.LogWarning("[Camera] BarrierIp={ip} kamera listesinde yok — bariyer tetiği {fb} kamerasına gönderiliyor",
                _barrierIp, requested.IpAddress);
            return requested;
        }
        _log.LogInformation("[Camera] Bariyer tetiği {fb} yerine {relay} rölesine yönlendirildi (BarrierIp)",
            requested.IpAddress, relay.IpAddress);
        return relay;
    }

    /// <summary>Bu kameranın bariyer tetiğinin gideceği rölenin kimliği (IP). Mükerrer filtresi BU anahtara
    /// bağlanmalıdır: tek bariyeri paylaşan giriş/çıkış kameraları aynı anahtarı üretir.</summary>
    public string BarrierKeyFor(CameraInfo camera) => ResolveBarrierCamera(camera).IpAddress;

    public async Task<bool> OpenBarrierAsync(CameraInfo requestedCamera, CancellationToken ct = default)
    {
        // Tüm bariyer tetikleri tek bir röle kamerasına (Camera:BarrierIp) yönlendirilebilir — saha kablajı
        // bariyeri tek kameranın IO çıkışına bağlamış olabilir (örn. her zaman .15).
        var camera = ResolveBarrierCamera(requestedCamera);
        try
        {
            var url = $"http://{camera.IpAddress}:{camera.Port}/ISAPI/System/IO/outputs/{_barrierOutputId}/trigger";

            // Bekleyen otomatik kapanışı İPTAL et. Aksi halde önceki tetiğin kapanışı araç hâlâ geçerken
            // röleyi low'a çeker ve bariyer aç-kapa-aç-kapa yapar. Artık son tetikten _barrierHoldMs sonra kapanır.
            CancelPendingClose(camera.IpAddress);

            var high = await SetOutputStateAsync(url, "high", camera, ct);
            if (!high)
            {
                _notify.Error("Bariyer açılamadı", $"Kamera {camera.IpAddress}: röle tetiklenemedi");
                return false;
            }
            _log.LogInformation("[Camera] Bariyer aç {ip} kanal={ch} → high (oto-kapanış {ms}ms)",
                camera.IpAddress, _barrierOutputId, _barrierHoldMs);
            ScheduleClose(url, camera);   // fire-and-forget; aynı röleye yeni tetik gelirse iptal edilir
            return true;
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Camera] Bariyer açma hatası ({ip})", camera.IpAddress);
            _notify.Error("Bariyer açılamadı", $"Kamera {camera.IpAddress}: {ex.Message}");
            return false;
        }
    }

    /// <summary>Bu röle için bekleyen otomatik kapanışı iptal eder. CTS'i dispose ETMEZ — bekleyen görev
    /// kendi finally'sinde dispose eder, aksi halde Task.Delay ile yarış oluşur.</summary>
    private void CancelPendingClose(string relayIp)
    {
        CancellationTokenSource? pending = null;
        lock (_closeLock)
        {
            if (_pendingClose.TryGetValue(relayIp, out var cts))
            {
                pending = cts;
                _pendingClose.Remove(relayIp);
            }
        }
        if (pending is null) return;
        try { pending.Cancel(); } catch { }
        _log.LogDebug("[Camera] {ip} bekleyen bariyer kapanışı iptal edildi — yeni tetik, süre baştan", relayIp);
    }

    /// <summary>_barrierHoldMs sonra röleyi low'a çekecek görevi kurar. Çağrıyı bekletmez.</summary>
    private void ScheduleClose(string url, CameraInfo camera)
    {
        var cts = new CancellationTokenSource();
        lock (_closeLock) { _pendingClose[camera.IpAddress] = cts; }
        _ = AutoCloseAsync(url, camera, cts);
    }

    /// <summary>_barrierHoldMs (varsayılan 2 sn) sonra röleyi low'a çek. Bu süre içinde aynı röleye yeni tetik
    /// gelirse iptal edilir ve kapatma YAPILMAZ; yeni tetiğin kendi kapanışı süreyi baştan başlatır.</summary>
    private async Task AutoCloseAsync(string url, CameraInfo camera, CancellationTokenSource cts)
    {
        try
        {
            try { await Task.Delay(_barrierHoldMs, cts.Token); }
            catch (OperationCanceledException) { return; }   // yeni tetik geldi → röle açık kalsın

            try { await SetOutputStateAsync(url, "low", camera, CancellationToken.None); }
            catch (Exception ex) { _log.LogWarning(ex, "[Camera] Bariyer oto-kapanış hatası ({ip})", camera.IpAddress); }
        }
        finally
        {
            lock (_closeLock)
            {
                if (_pendingClose.TryGetValue(camera.IpAddress, out var cur) && ReferenceEquals(cur, cts))
                    _pendingClose.Remove(camera.IpAddress);
            }
            cts.Dispose();
        }
    }

    /// <summary>Tek bir ISAPI output state (high/low) gönderir. Kendi HttpClient'ını oluşturur (gecikmeli
    /// auto-close çağrısı bağımsız çalışsın diye). namespace'li IOPortData gövdesi (bu kameraların gereği).</summary>
    private async Task<bool> SetOutputStateAsync(string url, string state, CameraInfo camera, CancellationToken ct)
    {
        using var handler = new HttpClientHandler
        {
            // Cihazın istediği şemaya (Digest/Basic) göre challenge-response — Digest'i otomatik yapar.
            Credentials = new System.Net.NetworkCredential(camera.Username, camera.Password),
            ServerCertificateCustomValidationCallback = (_, _, _, _) => true,
        };
        using var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(5) };

        var xml =
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>" +
            "<IOPortData version=\"2.0\" xmlns=\"http://www.hikvision.com/ver20/XMLSchema\">" +
            $"<outputState>{state}</outputState>" +
            "</IOPortData>";
        using var req = new HttpRequestMessage(HttpMethod.Put, url)
        {
            Content = new StringContent(xml, System.Text.Encoding.UTF8, "application/xml"),
        };
        using var resp = await http.SendAsync(req, ct);
        if (resp.IsSuccessStatusCode) return true;
        string body = "";
        try { body = await resp.Content.ReadAsStringAsync(ct); } catch { }
        _log.LogWarning("[Camera] Bariyer {state} {ip} kanal={ch} → HTTP {status} {body}",
            state, camera.IpAddress, _barrierOutputId, (int)resp.StatusCode, body);
        return false;
    }
}
