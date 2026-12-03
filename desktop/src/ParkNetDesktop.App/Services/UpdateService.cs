using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Velopack;

namespace ParkNetDesktop.Services;

/// <summary>
/// Velopack tabanlı güncelleme — KENDİLİĞİNDEN GÜNCELLEMEZ. Arka planda yalnızca yeni sürüm var mı diye bakar
/// (açılışta + periyodik); varsa <see cref="AvailableVersion"/> dolar ve ana ekranda "Yeni versiyon mevcut" butonu çıkar.
/// İndirme + kurulum + yeniden başlatma yalnız kullanıcı butona basınca yapılır (<see cref="UpdateAndRestartAsync"/>).
/// Feed URL appsettings "Update:FeedUrl"den gelir (boşsa güncelleme kontrolü kapalı).
/// Geliştirme/portable ortamda (Velopack ile kurulu değilse) sessizce atlar.
/// </summary>
public class UpdateService
{
    private static readonly TimeSpan CheckInterval = TimeSpan.FromMinutes(30);

    private readonly ILogger<UpdateService> _log;
    private readonly string _feedUrl;
    private readonly SemaphoreSlim _gate = new(1, 1);

    private UpdateManager? _mgr;
    private UpdateInfo? _available;
    private bool _loopStarted;

    public UpdateService(IConfiguration config, ILogger<UpdateService> log)
    {
        _log = log;
        _feedUrl = (config["Update:FeedUrl"] ?? "").Trim();
    }

    /// <summary>Kurulabilir yeni sürüm (ör. "0.1.59"); yoksa null.</summary>
    public string? AvailableVersion => _available?.TargetFullRelease.Version.ToString();

    /// <summary><see cref="AvailableVersion"/> değişince tetiklenir (arka plan thread'inden gelebilir).</summary>
    public event EventHandler? AvailabilityChanged;

    /// <summary>Açılışta bir kez çağrılır: hemen kontrol eder, sonra periyodik olarak tekrarlar (uygulama günlerce açık kalır).</summary>
    public void StartBackgroundChecks()
    {
        if (_loopStarted) return;
        _loopStarted = true;
        _ = Task.Run(async () =>
        {
            while (true)
            {
                await CheckAsync();
                await Task.Delay(CheckInterval);
            }
        });
    }

    /// <summary>Yeni sürüm var mı diye bakar — İNDİRMEZ, kurmaz.</summary>
    public async Task CheckAsync()
    {
        if (string.IsNullOrWhiteSpace(_feedUrl))
        {
            _log.LogDebug("[Update] Update:FeedUrl tanımsız — güncelleme kontrolü kapalı");
            return;
        }
        if (!await _gate.WaitAsync(0)) return;   // kontrol veya kurulum zaten sürüyor
        try
        {
            _mgr ??= new UpdateManager(_feedUrl);
            if (!_mgr.IsInstalled)
            {
                _log.LogDebug("[Update] Velopack ile kurulu değil (geliştirme/portable) — atlandı");
                return;
            }
            var before = AvailableVersion;
            _available = await _mgr.CheckForUpdatesAsync();
            if (AvailableVersion != before)
            {
                if (_available is null) _log.LogInformation("[Update] Güncel sürüm kullanılıyor");
                else _log.LogInformation("[Update] Yeni sürüm {v} mevcut — kullanıcı onayı bekleniyor", AvailableVersion);
                AvailabilityChanged?.Invoke(this, EventArgs.Empty);
            }
        }
        catch (Exception ex)
        {
            _log.LogDebug("[Update] Kontrol hatası (offline?): {msg}", ex.Message);
        }
        finally { _gate.Release(); }
    }

    /// <summary>
    /// Kullanıcı "Yeni versiyon mevcut" butonuna bastı: indir (ilerleme penceresiyle) → kur → uygulamayı yeniden başlat.
    /// Başarılıysa geri dönmez (süreç kapanır). Hata olursa exception fırlatır; uygulama eski sürümle çalışmaya devam eder.
    /// </summary>
    public async Task UpdateAndRestartAsync()
    {
        await _gate.WaitAsync();
        try
        {
            if (_mgr is null || _available is null)
                throw new InvalidOperationException("Kurulacak yeni sürüm bulunamadı.");

            var info = _available;
            var ver = info.TargetFullRelease.Version.ToString();
            _log.LogInformation("[Update] Kullanıcı onayladı — {v} indiriliyor", ver);

            var progress = Views.UpdateProgressWindow.ShowFor(ver);
            try
            {
                await _mgr.DownloadUpdatesAsync(info, p => progress.SetProgress(p));

                _log.LogInformation("[Update] {v} indirildi — uygulanıp yeniden başlatılıyor", ver);
                progress.Complete();
                await Task.Delay(900);   // çubuğun %100'e dolduğu görülsün
                _mgr.ApplyUpdatesAndRestart(info);   // süreç burada kapanır; ilerleme penceresi o ana dek açık kalır
            }
            catch
            {
                progress.Done();
                throw;
            }
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Update] Güncelleme başarısız");
            throw;
        }
        finally { _gate.Release(); }
    }
}
