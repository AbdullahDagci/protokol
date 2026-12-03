using System.Windows;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Velopack;

namespace ParkNetDesktop.Services;

/// <summary>
/// Velopack tabanlı otomatik güncelleme. Açılışta arka planda yeni sürümü kontrol edip indirir;
/// indirilen güncelleme uygulamanın bir sonraki KAPANIŞINDA uygulanır (operasyonu bölmeden, yeniden
/// başlatma zorlamadan). Feed URL appsettings "Update:FeedUrl"den gelir (boşsa otomatik güncelleme kapalı).
/// Geliştirme/portable ortamda (Velopack ile kurulu değilse) sessizce atlar.
/// </summary>
public class UpdateService
{
    private readonly ILogger<UpdateService> _log;
    private readonly NotificationService _notify;
    private readonly string _feedUrl;

    private UpdateManager? _mgr;
    private UpdateInfo? _pending;

    public UpdateService(IConfiguration config, NotificationService notify, ILogger<UpdateService> log)
    {
        _log = log;
        _notify = notify;
        _feedUrl = (config["Update:FeedUrl"] ?? "").Trim();
    }

    /// <summary>Açılışta (arka planda): yeni sürüm varsa indir, kapanışta uygulanmak üzere beklet.</summary>
    public async Task CheckAndDownloadAsync()
    {
        if (string.IsNullOrWhiteSpace(_feedUrl))
        {
            _log.LogDebug("[Update] Update:FeedUrl tanımsız — otomatik güncelleme kapalı");
            return;
        }
        try
        {
            _mgr = new UpdateManager(_feedUrl);
            if (!_mgr.IsInstalled)
            {
                _log.LogDebug("[Update] Velopack ile kurulu değil (geliştirme/portable) — atlandı");
                return;
            }
            var info = await _mgr.CheckForUpdatesAsync();
            if (info is null)
            {
                _log.LogInformation("[Update] Güncel sürüm kullanılıyor");
                return;
            }
            var ver = info.TargetFullRelease.Version.ToString();
            _log.LogInformation("[Update] Yeni sürüm {v} bulundu — indiriliyor", ver);
            _notify.Info("Yeni sürüm mevcut", $"v{ver} indiriliyor…");
            var progress = Views.UpdateProgressWindow.ShowFor(ver);
            try
            {
                await _mgr.DownloadUpdatesAsync(info, p => progress.SetProgress(p));
            }
            finally
            {
                progress.Done();
            }
            _pending = info;
            // İndirme bitti → KAPATILAMAYAN restart modalı; kullanıcı yeniden başlatana kadar açık kalır.
            var mgr = _mgr;
            Application.Current?.Dispatcher.Invoke(() =>
            {
                var dlg = new Views.UpdateRestartDialog(ver, () =>
                {
                    _pending = null;                    // OnExit'te tekrar uygulamayı önle
                    mgr!.ApplyUpdatesAndRestart(info);  // uygular + yeniden başlatır
                });
                try { if (Application.Current.MainWindow is { IsVisible: true } mw) dlg.Owner = mw; } catch { }
                dlg.ShowDialog();
            });
            _log.LogInformation("[Update] {v} indirildi — kapanışta uygulanacak", ver);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Update] Kontrol/indirme hatası (offline?)");
        }
    }

    /// <summary>
    /// Uygulama kapanırken indirilmiş güncelleme varsa uygula: Velopack updater süreci bizim çıkışımızı
    /// bekleyip dosyaları değiştirir (restart yok — operatör kapatıyor, sonraki açılış yeni sürüm).
    /// OnExit'in EN BAŞINDA, Host durdurulmadan önce çağrılmalı.
    /// </summary>
    public void ApplyPendingOnExit()
    {
        if (_mgr is null || _pending is null) return;
        try
        {
            _log.LogInformation("[Update] Kapanışta {v} uygulanıyor", _pending.TargetFullRelease.Version);
            _mgr.WaitExitThenApplyUpdates(_pending, silent: true, restart: false);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Update] Kapanışta uygulama hatası");
        }
    }
}
