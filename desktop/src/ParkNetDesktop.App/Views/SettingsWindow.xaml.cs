using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class SettingsWindow : Window
{
    private readonly AppSettingsService _settings;
    private readonly LocalDb _db;
    private readonly SyncService _sync;
    private readonly BranchContext _branchCtxRef;
    private readonly AuthService _auth;
    private readonly string _branchId;
    private bool _changesNeedRestart;
    private List<BranchOption> _branchList = new();

    private class BranchRow
    {
        public BranchOption Option { get; set; } = default!;
        public string Id => Option.Id;
        public string Name => Option.Name;
        public bool IsActive { get; set; }
    }

    private class CameraRow
    {
        public CameraRecord Record { get; set; } = new();
        public string Id => Record.Id;
        public string Name => Record.Name;
        public string IpAddress => Record.IpAddress;
        public int Port => Record.Port;
        public int OutputId => Record.OutputId;
        public string Type => Record.Type;
        public string SourceLabel => Record.Source switch
        {
            "backend" => "cloud'dan",
            "local" => "lokal eklendi",
            "edited" => "düzenlendi · push bekliyor",
            _ => Record.Source ?? "",
        };
        public Brush TypeColor => Record.Type switch
        {
            "ENTRY" => new SolidColorBrush(Color.FromRgb(0x16, 0xa3, 0x4a)),
            "EXIT" => new SolidColorBrush(Color.FromRgb(0xdc, 0x26, 0x26)),
            _ => new SolidColorBrush(Color.FromRgb(0x60, 0xa5, 0xfa)),
        };
    }

    public SettingsWindow()
    {
        InitializeComponent();
        _settings = App.GetService<AppSettingsService>();
        _db = App.GetService<LocalDb>();
        _sync = App.GetService<SyncService>();
        _branchCtxRef = App.GetService<BranchContext>();
        _auth = App.GetService<AuthService>();
        _branchId = _branchCtxRef.CurrentBranchId ?? "";

        BranchSubtitle.Text = $"{_branchCtxRef.CurrentBranchName ?? "—"} · {_settings.GetString("Gate:Name") ?? "Tek Kapı"}";

        // Admin yetkisi: Şubeler tab'ı sadece ADMIN'e görünür
        if (IsAdmin)
            BranchesTab.Visibility = Visibility.Visible;

        LoadAll();
    }

    private void LoadAll()
    {
        // Genel — aktif şube BranchContext'ten (login esnasında belirlendi)
        var branchCtx = App.GetService<BranchContext>();
        BranchIdBox.Text = branchCtx.CurrentBranchId ?? "";
        BranchNameBox.Text = branchCtx.CurrentBranchName ?? "";
        BranchNameBox.IsReadOnly = true;
        BranchNameBox.Opacity = 0.7;
        GateIdBox.Text = _settings.GetString("Gate:Id") ?? "";
        GateNameBox.Text = _settings.GetString("Gate:Name") ?? "";
        GateCameraIpsBox.Text = string.Join(Environment.NewLine, _settings.GetStringArray("Gate:CameraIps"));

        // Cameras
        _ = LoadCamerasAsync();

        // Sync / System
        CloudBaseUrlBox.Text = _settings.GetString("Cloud:BaseUrl") ?? "";
        CloudApiKeyBox.Text = _settings.GetString("Cloud:SyncApiKey") ?? "";
        UpdateFeedUrlBox.Text = _settings.GetString("Update:FeedUrl") ?? "";
        PullIntervalBox.Text = (_settings.GetInt("Sync:MasterPullIntervalMinutes") ?? 5).ToString();
        PushCronBox.Text = _settings.GetString("Sync:TransactionPushCron") ?? "* * * * *";
        SettingsPathText.Text = $"Settings: {_settings.FilePath}";
        DbPathText.Text = $"DB: {_settings.GetString("Sync:DbPath") ?? "(default)"}";
        LogPathText.Text = $"Log: {_settings.GetString("Logging:LogPath") ?? "(default)"}";
        VersionText.Text = $"ParkNet Desktop v{System.Reflection.Assembly.GetExecutingAssembly().GetName().Version}";

        _ = RefreshSyncStatusAsync();

        // Şubeler tab'ını da yükle (admin değilse zaten görünmüyor)
        LoadBranches();
    }

    // ====== ŞUBELER (ADMIN) ======

    /// <summary>Şube yönetimi yalnız ADMIN'e açıktır (sekme gizli olsa bile her işlemde tekrar kontrol edilir).</summary>
    private bool IsAdmin => _auth.CurrentUser?.IsAdmin == true;

    private bool EnsureAdmin()
    {
        if (IsAdmin) return true;
        MessageBox.Show("Şube yönetimi yalnızca Admin kullanıcılarına açıktır.", "Yetki yok", MessageBoxButton.OK, MessageBoxImage.Warning);
        return false;
    }

    private void LoadBranches()
    {
        _branchList = IsAdmin ? _branchCtxRef.AllBranches.ToList() : new List<BranchOption>();
        RenderBranches();
    }

    private void RenderBranches()
    {
        var ui = _branchList.Select(b => new BranchRow
        {
            Option = b,
            IsActive = b.Id == _branchCtxRef.CurrentBranchId,
        }).ToList();
        BranchesList.ItemsSource = ui;
        BranchCountRun.Text = $" ({ui.Count})";
        BranchesEmptyText.Visibility = ui.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void AddBranch_Click(object sender, RoutedEventArgs e)
    {
        if (!EnsureAdmin()) return;
        var dlg = new BranchEditDialog(null) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Saved is not null)
        {
            _branchCtxRef.Reload();
            LoadBranches();
            ShowStatus($"✓ Şube eklendi: {dlg.Saved.Name}", success: true);
        }
    }

    private void EditBranch_Click(object sender, RoutedEventArgs e)
    {
        if (!EnsureAdmin()) return;
        if (sender is not Button btn || btn.Tag is not BranchRow row) return;
        var dlg = new BranchEditDialog(row.Option) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Saved is not null)
        {
            _branchCtxRef.Reload();
            LoadBranches();
            ShowStatus($"✓ Şube güncellendi: {dlg.Saved.Name}", success: true);
        }
    }

    private async void DeleteBranch_Click(object sender, RoutedEventArgs e)
    {
        if (!EnsureAdmin()) return;
        if (sender is not Button btn || btn.Tag is not BranchRow row) return;
        if (row.IsActive)
        {
            MessageBox.Show($"'{row.Name}' şu an aktif şube — önce başka bir şubeye geçin (logout) sonra silebilirsiniz.",
                "Aktif Şube", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }
        if (_branchList.Count == 1)
        {
            MessageBox.Show("Son şubeyi silemezsiniz — en az bir şube olmalı.",
                "Tek Şube", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        var r = MessageBox.Show(
            $"'{row.Name}' şubesi bu PC'nin listesinden silinecek.\n\nİnternet varsa backend'de de devre dışı bırakılacak.\nDevam edilsin mi?",
            "Şube Sil", MessageBoxButton.YesNo, MessageBoxImage.Warning);
        if (r != MessageBoxResult.Yes) return;

        // LocalDb'den soft delete (master kaynak)
        await _db.DeleteBranchAsync(row.Option.Id);

        // Backend'e best-effort delete
        await _sync.CheckOnlineAsync();
        if (_sync.IsOnline)
        {
            try
            {
                var api = App.GetService<ApiClient>();
                await api.DeleteBranchAsync(row.Option.Id);
            }
            catch (Exception ex) { Serilog.Log.Warning(ex, "[Branch] Backend delete hatası — lokal silindi"); }
        }

        _branchCtxRef.Reload();
        LoadBranches();
        ShowStatus($"✓ Şube silindi: {row.Name}", success: true);
    }

    // PersistBranches kaldırıldı — LocalDb artık master kaynak,
    // appsettings.json'a yazmaya gerek yok.

    private async Task RefreshSyncStatusAsync()
    {
        await _sync.CheckOnlineAsync();
        StatBackend.Text = _sync.IsOnline ? "✓ Çevrimiçi" : "✗ Çevrimdışı";
        StatBackend.Foreground = _sync.IsOnline
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e))
            : new SolidColorBrush(Color.FromRgb(0xfa, 0xcc, 0x15));
        StatLastPull.Text = _sync.LastMasterPull?.ToLocalTime().ToString("dd.MM.yyyy HH:mm:ss") ?? "Hiç yapılmadı";
        StatLastPush.Text = _sync.LastTransactionPush?.ToLocalTime().ToString("dd.MM.yyyy HH:mm:ss") ?? "Hiç yapılmadı";
        var unsynced = await _db.GetUnsyncedVehicleLogsAsync();
        StatPending.Text = $"{unsynced.Count} araç kaydı";
    }

    // ====== GENEL ======

    /// <summary>
    /// Şubeyi değiştir: Admin şifresi sunucuda doğrulanır, şube sunucudaki listeden seçilir, uygulama yeniden başlar.
    /// Gönderilmemiş geçiş kaydı varken izin verilmez — kayıtlar ait oldukları şubeyle gönderilir ve şube bu PC'den
    /// kalkınca gönderilemez hale gelir.
    /// </summary>
    private async void ChangeBranch_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn) btn.IsEnabled = false;
        try
        {
            ShowStatus("Gönderilmemiş kayıtlar kontrol ediliyor...", success: true);
            var pending = (await _db.GetUnsyncedVehicleLogsAsync()).Count;
            if (pending > 0)
            {
                await _sync.CheckOnlineAsync();
                await _sync.PushTransactionsAsync();
                pending = (await _db.GetUnsyncedVehicleLogsAsync()).Count;
            }
            if (pending > 0)
            {
                ShowStatus($"✗ Gönderilmemiş {pending} kayıt var — şube değiştirilemez", success: false);
                MessageBox.Show(this,
                    $"Merkeze gönderilmemiş {pending} geçiş kaydı var.\n\nŞube değiştirilirse bu kayıtlar gönderilemez. " +
                    "İnternet bağlantısını kontrol edin, kayıtlar gönderildikten sonra tekrar deneyin.",
                    "Şube değiştirilemez", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            ShowStatus("", success: true);

            var dlg = new BranchSetupWindow(App.GetService<BranchSetupService>(), _branchId) { Owner = this };
            if (dlg.ShowDialog() == true) App.Restart();
        }
        catch (Exception ex) { ShowStatus($"✗ Şube değiştirme hatası: {ex.Message}", success: false); }
        finally { if (sender is Button b) b.IsEnabled = true; }
    }

    private void SaveGeneral_Click(object sender, RoutedEventArgs e)
    {
        var ips = GateCameraIpsBox.Text
            .Split(new[] { '\n', ',', ';' }, StringSplitOptions.RemoveEmptyEntries)
            .Select(s => s.Trim()).Where(s => s.Length > 0).ToArray();

        var updates = new Dictionary<string, object?>
        {
            // Şube ismi BranchContext'te tutulur — bu ekranda read-only
            ["Gate:Id"] = GateIdBox.Text.Trim(),
            ["Gate:Name"] = GateNameBox.Text.Trim(),
            ["Gate:CameraIps"] = ips,
        };
        try
        {
            _settings.UpdateAndSave(updates);
            ShowStatus("✓ Genel ayarlar kaydedildi", success: true);
            MarkRestartNeeded();
        }
        catch (Exception ex) { ShowStatus($"✗ Kaydetme hatası: {ex.Message}", success: false); }
    }

    // ====== KAMERALAR ======
    private async Task LoadCamerasAsync()
    {
        var rows = await _db.GetCamerasFullAsync(_branchId);
        var ui = rows.Select(r => new CameraRow { Record = r }).ToList();
        CamerasList.ItemsSource = ui;
        CameraCountRun.Text = $" ({ui.Count})";
        CamerasEmptyText.Visibility = ui.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private async void ReloadCameras_Click(object sender, RoutedEventArgs e)
    {
        await LoadCamerasAsync();
        ShowStatus("Kamera listesi yenilendi", success: true);
    }

    private async void AddCamera_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new CameraEditDialog(null, _branchId) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Saved is not null)
        {
            await _db.UpsertCameraAsync(dlg.Saved);
            await LoadCamerasAsync();
            ShowStatus($"✓ Kamera eklendi: {dlg.Saved.Name}", success: true);
            MarkRestartNeeded();  // CameraService refresh için
        }
    }

    private async void EditCamera_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not CameraRow row) return;
        var dlg = new CameraEditDialog(row.Record, _branchId) { Owner = this };
        if (dlg.ShowDialog() == true && dlg.Saved is not null)
        {
            dlg.Saved.Source = "edited";
            dlg.Saved.Synced = false;
            await _db.UpsertCameraAsync(dlg.Saved);
            await LoadCamerasAsync();
            ShowStatus($"✓ Kamera güncellendi: {dlg.Saved.Name}", success: true);
            MarkRestartNeeded();
        }
    }

    private async void DeleteCamera_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not CameraRow row) return;
        var r = MessageBox.Show($"'{row.Name}' ({row.IpAddress}) kamerası silinsin mi?", "Kamera Sil",
            MessageBoxButton.YesNo, MessageBoxImage.Warning);
        if (r != MessageBoxResult.Yes) return;
        await _db.DeleteCameraAsync(row.Id);
        await LoadCamerasAsync();
        ShowStatus($"Kamera silindi: {row.Name}", success: true);
        MarkRestartNeeded();
    }

    private async void TestCamera_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not CameraRow row) return;
        btn.IsEnabled = false;
        btn.Content = "...";
        try
        {
            // Basit ping testi (HTTP isteği ISAPI'ye)
            using var handler = new System.Net.Http.HttpClientHandler
            {
                Credentials = new System.Net.NetworkCredential(row.Record.Username, row.Record.Password),
            };
            using var http = new System.Net.Http.HttpClient(handler) { Timeout = TimeSpan.FromSeconds(4) };
            var url = $"http://{row.IpAddress}:{row.Port}/ISAPI/System/deviceInfo";
            var resp = await http.GetAsync(url);
            if (resp.IsSuccessStatusCode)
                ShowStatus($"✓ {row.IpAddress} erişilebilir (deviceInfo OK)", success: true);
            else
                ShowStatus($"✗ {row.IpAddress} HTTP {(int)resp.StatusCode}", success: false);
        }
        catch (Exception ex)
        {
            ShowStatus($"✗ {row.IpAddress}: {ex.Message}", success: false);
        }
        finally { btn.IsEnabled = true; btn.Content = "🔍 Test"; }
    }

    // ====== SENKRONİZASYON ======
    private async void PullMaster_Click(object sender, RoutedEventArgs e)
    {
        ShowStatus("Master veriler çekiliyor...", success: true);
        await _sync.PullMasterDataAsync();

        // Kameraları da backend'den senkronla — manuel "çek" kamera kimlik bilgilerini de tazelesin.
        // (Backend-kaynaklı kameralar güncellenir; operatörce düzenlenen "edited"/"local" kameralara dokunulmaz.)
        try
        {
            var cams = App.GetService<CameraService>();
            await cams.SyncFromBackendAsync();
            await cams.RefreshAsync();
            await LoadCamerasAsync();   // Settings listesini tazele → Test butonu güncel şifreyi kullansın
        }
        catch (Exception ex)
        {
            Serilog.Log.Warning(ex, "[Settings] Manuel kamera senkron hatası");
        }

        await RefreshSyncStatusAsync();
        ShowStatus("✓ Master veriler + kameralar güncellendi", success: true);
    }

    private async void PushTransactions_Click(object sender, RoutedEventArgs e)
    {
        ShowStatus("Kayıtlar gönderiliyor...", success: true);
        await _sync.PushTransactionsAsync();
        await RefreshSyncStatusAsync();
        ShowStatus("✓ Kayıtlar gönderildi", success: true);
    }

    private void SaveSync_Click(object sender, RoutedEventArgs e)
    {
        var updates = new Dictionary<string, object?>
        {
            ["Cloud:BaseUrl"] = CloudBaseUrlBox.Text.Trim(),
            ["Cloud:SyncApiKey"] = CloudApiKeyBox.Text.Trim(),
            ["Update:FeedUrl"] = UpdateFeedUrlBox.Text.Trim(),
            ["Sync:MasterPullIntervalMinutes"] = int.TryParse(PullIntervalBox.Text, out var i) ? i : 5,
            ["Sync:TransactionPushCron"] = PushCronBox.Text.Trim(),
        };
        try
        {
            _settings.UpdateAndSave(updates);
            ShowStatus("✓ Senkronizasyon ayarları kaydedildi", success: true);
            MarkRestartNeeded();
        }
        catch (Exception ex) { ShowStatus($"✗ Kaydetme hatası: {ex.Message}", success: false); }
    }

    // ====== Genel yardımcılar ======
    private void ShowStatus(string text, bool success)
    {
        StatusText.Text = text;
        StatusText.Foreground = success
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e))
            : new SolidColorBrush(Color.FromRgb(0xef, 0x44, 0x44));
    }

    private void MarkRestartNeeded()
    {
        _changesNeedRestart = true;
        RestartButton.Visibility = Visibility.Visible;
    }

    private void Restart_Click(object sender, RoutedEventArgs e)
    {
        var exe = Process.GetCurrentProcess().MainModule?.FileName;
        if (string.IsNullOrEmpty(exe)) return;
        Process.Start(exe);
        Application.Current.Shutdown();
    }

    private void Close_Click(object sender, RoutedEventArgs e)
    {
        if (_changesNeedRestart)
        {
            var r = MessageBox.Show(
                "Bazı ayarların etkin olması için uygulama yeniden başlatılmalı. Şimdi başlatılsın mı?",
                "Yeniden Başlat", MessageBoxButton.YesNo, MessageBoxImage.Question);
            if (r == MessageBoxResult.Yes) { Restart_Click(sender, e); return; }
        }
        Close();
    }
}
