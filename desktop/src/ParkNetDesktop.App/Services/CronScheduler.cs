using Cronos;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services;

/// <summary>
/// Background scheduler:
///   - Her 30sn: online/offline kontrolü
///   - Her 2dk: master data pull (cloud → local cache) + kamera cloud→local sync
///   - Cron (varsayılan her dakika, Sync:TransactionPushCron): transactions push (local → cloud)
///   - Açılışta: callback server + camera service başlatma
/// </summary>
public class CronScheduler : BackgroundService
{
    private readonly SyncService _sync;
    private readonly HikvisionCallbackServer _callbackServer;
    private readonly HikvisionAlertStreamClient _alertStream;
    private readonly CameraService _cameras;
    private readonly AnprEventProcessor _anprProcessor;
    private readonly BranchContext _branchCtx;
    private readonly ILogger<CronScheduler> _log;
    private readonly IConfiguration _config;
    private CronExpression _pushCron;
    private string _pushCronRaw;
    private readonly TimeSpan _masterPullInterval;

    public CronScheduler(
        SyncService sync,
        HikvisionCallbackServer callbackServer,
        HikvisionAlertStreamClient alertStream,
        CameraService cameras,
        AnprEventProcessor anprProcessor,
        BranchContext branchCtx,
        IConfiguration config,
        ILogger<CronScheduler> log)
    {
        _sync = sync;
        _callbackServer = callbackServer;
        _alertStream = alertStream;
        _cameras = cameras;
        _anprProcessor = anprProcessor;
        _branchCtx = branchCtx;
        _log = log;
        _config = config;
        _pushCronRaw = (config["Sync:TransactionPushCron"] ?? "* * * * *").Trim();
        _pushCron = ParseCronSafe(_pushCronRaw, log);
        _masterPullInterval = TimeSpan.FromMinutes(int.Parse(config["Sync:MasterPullIntervalMinutes"] ?? "2"));
    }

    private static CronExpression ParseCronSafe(string expr, ILogger log)
    {
        try { return CronExpression.Parse(expr); }
        catch (Exception ex)
        {
            log.LogWarning(ex, "[Cron] Geçersiz cron '{expr}' — varsayılan '* * * * *' kullanılıyor", expr);
            return CronExpression.Parse("* * * * *");
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Login-bağımsız servisler hemen başlar
        _callbackServer.Start();
        _anprProcessor.Start();  // event handler şube aktif değilken sessiz geçiyor

        await _sync.CheckOnlineAsync(stoppingToken);

        // Branch aktif olunca ilk pull'u tetikle
        _branchCtx.BranchChanged += async (_, b) =>
        {
            if (b is null) return;
            _log.LogInformation("[Cron] Şube değişti ({n}) — master data pull tetikleniyor", b.Name);
            // Önce kameraları backend'in AYNASI yap (bayat/kaldırılmış IP'ler temizlensin), sonra in-memory listeyi yükle.
            try { await _cameras.SyncFromBackendAsync(); } catch (Exception ex) { _log.LogWarning(ex, "[Cron] Kamera sync hatası"); }
            try { await _cameras.RefreshAsync(); } catch (Exception ex) { _log.LogWarning(ex, "[Cron] Kamera refresh hatası"); }
            try { await _sync.PullMasterDataAsync(); } catch (Exception ex) { _log.LogWarning(ex, "[Cron] Master pull hatası"); }
            // Kameralar yüklendi — ISAPI alertStream'i (yeniden) başlat
            try { _alertStream.Restart(); } catch (Exception ex) { _log.LogWarning(ex, "[Cron] AlertStream start hatası"); }
        };

        var lastMasterPull = DateTime.MinValue;
        DateTime? nextCron = _pushCron.GetNextOccurrence(DateTime.UtcNow);
        _log.LogInformation("[Cron] Transactions push cron: '{cron}' — sonraki çalışma: {next:HH:mm:ss} UTC", _pushCronRaw, nextCron);

        // Eski fotoğraf temizliği: açılışta bir kez, sonra günde bir (disk birikmesini önle).
        try { _cameras.CleanupOldPhotos(); } catch (Exception ex) { _log.LogWarning(ex, "[Cron] Foto temizleme hatası"); }
        var lastPhotoCleanup = DateTime.UtcNow;

        while (!stoppingToken.IsCancellationRequested)
        {
            await Task.Delay(TimeSpan.FromSeconds(30), stoppingToken);

            await _sync.CheckOnlineAsync(stoppingToken);

            // Günde bir eski fotoğrafları sil
            if (DateTime.UtcNow - lastPhotoCleanup > TimeSpan.FromHours(24))
            {
                try { _cameras.CleanupOldPhotos(); } catch (Exception ex) { _log.LogWarning(ex, "[Cron] Foto temizleme hatası"); }
                lastPhotoCleanup = DateTime.UtcNow;
            }

            // Periyodik master pull SADECE şube aktifken
            if (_branchCtx.IsActive && DateTime.UtcNow - lastMasterPull > _masterPullInterval)
            {
                await _sync.PullMasterDataAsync(stoppingToken);

                // Kamera cloud→local sync (web'de IP/kimlik/tip/outputId değişirse yansısın)
                if (_sync.IsOnline)
                {
                    try
                    {
                        if (await _cameras.SyncFromBackendAsync(stoppingToken))
                        {
                            await _cameras.RefreshAsync(stoppingToken);
                            try { _alertStream.Restart(); }
                            catch (Exception ex) { _log.LogWarning(ex, "[Cron] Kamera değişimi sonrası AlertStream restart hatası"); }
                            _log.LogInformation("[Cron] Kamera cache güncellendi (backend değişikliği) — yeniden yüklendi");
                        }
                    }
                    catch (Exception ex) { _log.LogWarning(ex, "[Cron] Kamera sync hatası"); }
                }

                lastMasterPull = DateTime.UtcNow;
            }

            // Config'teki cron değiştiyse (reloadOnChange) canlı yeniden planla — restart gerekmesin
            var cronRaw = (_config["Sync:TransactionPushCron"] ?? "* * * * *").Trim();
            if (cronRaw != _pushCronRaw)
            {
                _pushCronRaw = cronRaw;
                _pushCron = ParseCronSafe(cronRaw, _log);
                nextCron = _pushCron.GetNextOccurrence(DateTime.UtcNow);
                _log.LogInformation("[Cron] Push cron güncellendi: '{cron}' — sonraki çalışma: {next:HH:mm:ss} UTC", cronRaw, nextCron);
            }

            if (_branchCtx.IsActive && nextCron.HasValue && DateTime.UtcNow >= nextCron.Value)
            {
                _log.LogDebug("[Cron] Zamanlanmış transactions push tetiklendi");
                await _sync.PushTransactionsAsync(stoppingToken);
                nextCron = _pushCron.GetNextOccurrence(DateTime.UtcNow);
            }
        }

        _anprProcessor.Stop();
        _callbackServer.Stop();
    }
}
