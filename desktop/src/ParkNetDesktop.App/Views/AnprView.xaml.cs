using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using ParkNetDesktop.Services;
using ParkNetDesktop.Services.Pos;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class AnprView : UserControl
{
    private readonly CameraService _cameraSvc;
    private readonly AnprViewModel _vm;
    private readonly IPosTerminal _pos;
    private readonly SyncService _sync;
    private readonly NotificationService _notify;
    private DispatcherTimer? _refreshTimer;
    private DispatcherTimer? _clockTimer;
    private DispatcherTimer? _statusTimer;
    private Models.CameraInfo? _entryCam;   // giriş kamerası/bariyeri (manuel bariyer aç butonu için)
    private Models.CameraInfo? _exitCam;    // çıkış kamerası/bariyeri

    public AnprView()
    {
        InitializeComponent();
        _cameraSvc = App.GetService<CameraService>();
        _vm = App.GetService<AnprViewModel>();
        _pos = App.GetService<IPosTerminal>();
        _sync = App.GetService<SyncService>();
        _notify = App.GetService<NotificationService>();
        DataContext = _vm;

        var appVer = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "—";
        AppVersionText.Text = $"ParkNet Desktop v{appVer}";

        // Şube + Kapı + POS etiketi
        var gate = App.GetService<GateContext>();
        var branchCtx = App.GetService<BranchContext>();
        var config = App.GetService<Microsoft.Extensions.Configuration.IConfiguration>();
        BranchNameRun.Text = branchCtx.CurrentBranchName ?? "—";
        GateNameRun.Text = gate.IsConfigured ? gate.DisplayName : "Tek Kapı";

        // POS cihazı — driver Mock ise "Mock POS", Halkbank ise "Halkbank @ IP:port"
        var driver = (config["Pos:Driver"] ?? "Mock").Trim();
        var posHost = config["Pos:Host"] ?? "";
        var posPort = config["Pos:Port"] ?? "";
        PosNameRun.Text = driver.Equals("Mock", StringComparison.OrdinalIgnoreCase)
            ? "Mock POS"
            : (string.IsNullOrEmpty(posHost) ? driver : $"{driver} {posHost}:{posPort}");
        PosDetailText.Text = $" ({_pos.Identifier})";

        _vm.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName is nameof(_vm.TotalParked) or nameof(_vm.TotalPaymentPending) or nameof(_vm.TotalExited) or nameof(_vm.TotalUnreadable))
            { UpdateOccupancy(); UpdateFilterChips(); }
        };

        Loaded += async (_, _) =>
        {
            _notify.Notified += OnNotified;
            await _cameraSvc.RefreshAsync();
            ApplyCameras();
            await _vm.LoadAsync();
            UpdateOccupancy();
            UpdateFilterChips();
            UpdateLastEntryExitPanels();
            UpdateLatestPlateBars();
            StartTimers();
        };

        Unloaded += (_, _) =>
        {
            _notify.Notified -= OnNotified;
            if (ToastPopup is not null) { ToastPopup.IsOpen = false; ToastHost.Children.Clear(); }
            _refreshTimer?.Stop();
            _clockTimer?.Stop();
            _statusTimer?.Stop();
        };
    }

    private void StartTimers()
    {
        _refreshTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        _refreshTimer.Tick += async (_, _) => { await _vm.LoadAsync(); UpdateLastEntryExitPanels(); UpdateLatestPlateBars(); };
        _refreshTimer.Start();

        _clockTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _clockTimer.Tick += (_, _) =>
        {
            var now = DateTime.Now;
            ClockText.Text = now.ToString("HH:mm:ss");
            DateText.Text = now.ToString("dd MMMM dddd", new System.Globalization.CultureInfo("tr-TR"));
        };
        _clockTimer.Start();
        ClockText.Text = DateTime.Now.ToString("HH:mm:ss");
        DateText.Text = DateTime.Now.ToString("dd MMMM dddd", new System.Globalization.CultureInfo("tr-TR"));

        // POS + backend canlı durum kontrolü (30 sn'de bir)
        _statusTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(30) };
        _statusTimer.Tick += async (_, _) => await RefreshStatusAsync();
        _statusTimer.Start();
        _ = RefreshStatusAsync();
    }

    private async Task RefreshStatusAsync()
    {
        // POS ping
        bool posOk = false;
        try { posOk = await _pos.PingAsync(); } catch { }
        PosStatusText.Text = posOk ? "Bağlı" : "Bağlantı yok";
        PosStatusText.Foreground = posOk
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e))
            : new SolidColorBrush(Color.FromRgb(0xef, 0x44, 0x44));

        // Backend (SyncService kendi periyodik ping yapıyor — anlık değer kullan)
        var apiOk = _sync.IsOnline;
        ApiStatusText.Text = apiOk ? "Çevrimiçi" : "Çevrimdışı";
        ApiStatusText.Foreground = apiOk
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e))
            : new SolidColorBrush(Color.FromRgb(0xfa, 0xcc, 0x15));
    }

    // ===== Operatör bildirim toast'ları =====
    private void OnNotified(object? sender, OperatorNotification n)
    {
        // Olay arka plan thread'inden gelebilir — UI thread'e marshal et
        if (!Dispatcher.CheckAccess()) { Dispatcher.Invoke(() => ShowToast(n)); return; }
        ShowToast(n);
    }

    private void ShowToast(OperatorNotification n)
    {
        if (ToastHost is null) return;

        var (bg, accent, icon) = n.Severity switch
        {
            NotificationSeverity.Error   => (Color.FromRgb(0x3a, 0x12, 0x12), Color.FromRgb(0xef, 0x44, 0x44), "⛔"),
            NotificationSeverity.Warning => (Color.FromRgb(0x3a, 0x2e, 0x12), Color.FromRgb(0xf5, 0x9e, 0x0b), "⚠"),
            _                            => (Color.FromRgb(0x10, 0x22, 0x33), Color.FromRgb(0x0e, 0xa5, 0xe9), "ℹ"),
        };

        var panel = new StackPanel();
        panel.Children.Add(new TextBlock
        {
            Text = $"{icon}  {n.Title}",
            FontWeight = FontWeights.Bold,
            FontSize = 13,
            Foreground = new SolidColorBrush(Color.FromRgb(0xf1, 0xf5, 0xf9)),
            TextWrapping = TextWrapping.Wrap,
        });
        if (!string.IsNullOrWhiteSpace(n.Detail))
            panel.Children.Add(new TextBlock
            {
                Text = n.Detail,
                FontSize = 11,
                Margin = new Thickness(0, 3, 0, 0),
                Foreground = new SolidColorBrush(Color.FromRgb(0xcb, 0xd5, 0xe1)),
                TextWrapping = TextWrapping.Wrap,
            });
        panel.Children.Add(new TextBlock
        {
            Text = n.Timestamp.ToString("HH:mm:ss"),
            FontSize = 10,
            Margin = new Thickness(0, 3, 0, 0),
            Foreground = new SolidColorBrush(Color.FromRgb(0x94, 0xa3, 0xb8)),
        });

        var toast = new Border
        {
            Background = new SolidColorBrush(bg),
            BorderBrush = new SolidColorBrush(accent),
            BorderThickness = new Thickness(4, 0, 0, 0),  // sol kenarda renk şeridi
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(12, 9, 12, 9),
            Margin = new Thickness(0, 0, 0, 8),
            Child = panel,
            Cursor = Cursors.Hand,
        };

        void Remove()
        {
            if (ToastHost.Children.Contains(toast)) ToastHost.Children.Remove(toast);
            if (ToastHost.Children.Count == 0) ToastPopup.IsOpen = false;
        }
        toast.MouseLeftButtonDown += (_, _) => Remove();  // tıklayınca hemen kapansın

        ToastHost.Children.Insert(0, toast);  // en yeni en üstte
        while (ToastHost.Children.Count > 4) ToastHost.Children.RemoveAt(ToastHost.Children.Count - 1);
        ToastPopup.IsOpen = true;

        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(6) };
        timer.Tick += (_, _) => { timer.Stop(); Remove(); };
        timer.Start();
    }

    private void UpdateFilterChips()
    {
        var totalInside = _vm.TotalParked + _vm.TotalPaymentPending;
        var totalAll = _vm.View.SourceCollection.OfType<Models.VehicleLogFull>().Count();
        FilterAll.Content        = $"Tümü ({totalAll})";
        FilterParked.Content     = $"İçeride ({_vm.TotalParked})";
        FilterPending.Content    = $"Bekleyen ({_vm.TotalPaymentPending})";
        FilterExited.Content     = $"Çıktı ({_vm.TotalExited})";
        FilterUnreadable.Content = $"Okunamadı ({_vm.TotalUnreadable})";
    }

    private void SetFilter(string status, System.Windows.Controls.Primitives.ToggleButton chosen)
    {
        _vm.StatusFilter = status;
        foreach (var t in new[] { FilterAll, FilterParked, FilterPending, FilterExited, FilterUnreadable })
            t.IsChecked = t == chosen;
    }

    private void FilterAll_Click(object s, RoutedEventArgs e)        => SetFilter("ALL", FilterAll);
    private void FilterParked_Click(object s, RoutedEventArgs e)     => SetFilter("PARKED", FilterParked);
    private void FilterPending_Click(object s, RoutedEventArgs e)    => SetFilter("PAYMENT_PENDING", FilterPending);
    private void FilterExited_Click(object s, RoutedEventArgs e)     => SetFilter("EXITED", FilterExited);
    private void FilterUnreadable_Click(object s, RoutedEventArgs e) => SetFilter("UNREADABLE", FilterUnreadable);

    private void UpdateOccupancy()
    {
        var total = _vm.TotalParked + _vm.TotalPaymentPending + _vm.TotalExited;
        var occupied = _vm.TotalParked + _vm.TotalPaymentPending;
        var pct = total > 0 ? Math.Round(100.0 * occupied / total) : 0;
        OccupancyBtn.Content = $"🅿  Doluluk %{pct}";
    }

    private void UpdateLatestPlateBars()
    {
        var lastEntry = _vm.View.SourceCollection.OfType<Models.VehicleLogFull>()
            .Where(v => !v.ExitTime.HasValue)
            .OrderByDescending(v => v.EntryTime).FirstOrDefault();
        var lastExit = _vm.View.SourceCollection.OfType<Models.VehicleLogFull>()
            .Where(v => v.ExitTime.HasValue)
            .OrderByDescending(v => v.ExitTime).FirstOrDefault();

        if (lastEntry is not null)
        {
            Cam1PlateRun.Text = FormatPlate(lastEntry.PlateNumber);
            Cam1TimeRun.Text = lastEntry.EntryTime.ToString("dd.MM.yyyy HH:mm:ss");
        }
        if (lastExit is not null)
        {
            Cam2PlateRun.Text = FormatPlate(lastExit.PlateNumber);
            Cam2AmountRun.Text = lastExit.Amount is null ? "—" : $"₺{lastExit.Amount:N0}";
            Cam2TimeRun.Text = (lastExit.ExitTime ?? lastExit.EntryTime).ToString("dd.MM.yyyy HH:mm:ss");
        }
    }

    private void UpdateLastEntryExitPanels()
    {
        var lastEntry = _vm.View.SourceCollection.OfType<Models.VehicleLogFull>()
            .Where(v => !v.ExitTime.HasValue)
            .OrderByDescending(v => v.EntryTime).FirstOrDefault();
        var lastExit = _vm.View.SourceCollection.OfType<Models.VehicleLogFull>()
            .Where(v => v.ExitTime.HasValue)
            .OrderByDescending(v => v.ExitTime).FirstOrDefault();

        if (lastEntry is not null)
        {
            LastEntryPlate.Text = FormatPlate(lastEntry.PlateNumber);
            LastEntryTime.Text = lastEntry.EntryTime.ToString("dd.MM.yyyy HH:mm:ss");
            LastEntryType.Text = $"{lastEntry.TypeLabel}  {lastEntry.TypeName}".Trim();
            LastEntryStatus.Text = lastEntry.StatusLabel;
            LastEntryImage.Source = LoadImage(lastEntry.FullPhotoUrl);
        }
        else { LastEntryPlate.Text = "—"; LastEntryTime.Text = LastEntryType.Text = LastEntryStatus.Text = "—"; LastEntryImage.Source = null; }

        if (lastExit is not null)
        {
            LastExitPlate.Text = FormatPlate(lastExit.PlateNumber);
            LastExitTime.Text = (lastExit.ExitTime ?? lastExit.EntryTime).ToString("dd.MM.yyyy HH:mm:ss");
            LastExitDuration.Text = lastExit.Duration is null ? "—" : $"{lastExit.Duration} dakika";
            LastExitAmount.Text = lastExit.Amount is null ? "—" : $"₺{lastExit.Amount:N2}";
            LastExitImage.Source = LoadImage(lastExit.FullPhotoUrl);
        }
        else { LastExitPlate.Text = "—"; LastExitTime.Text = LastExitDuration.Text = LastExitAmount.Text = "—"; LastExitImage.Source = null; }
    }

    private static BitmapImage? LoadImage(string? url)
    {
        if (string.IsNullOrEmpty(url)) return null;
        try
        {
            var bmp = new BitmapImage();
            bmp.BeginInit();
            bmp.CacheOption = BitmapCacheOption.OnLoad;
            bmp.UriSource = new Uri(url, UriKind.Absolute);
            bmp.EndInit();
            bmp.Freeze();
            return bmp;
        }
        catch { return null; }
    }

    private static string FormatPlate(string plate)
    {
        if (string.IsNullOrEmpty(plate) || plate == "OKUNAMADI") return plate;
        var clean = new string(plate.Where(char.IsLetterOrDigit).ToArray());
        if (clean.Length < 4) return clean;
        int i = 0;
        while (i < clean.Length && i < 2 && char.IsDigit(clean[i])) i++;
        var sb = new System.Text.StringBuilder();
        sb.Append(clean.Substring(0, i));
        int lc = 0;
        while (i < clean.Length && lc < 3 && char.IsLetter(clean[i])) { if (lc == 0) sb.Append(' '); sb.Append(clean[i]); i++; lc++; }
        if (i < clean.Length) { sb.Append(' '); sb.Append(clean.Substring(i)); }
        return sb.ToString();
    }

    private void ApplyCameras()
    {
        _entryCam = _cameraSvc.Cameras.FirstOrDefault(c => c.Type is "ENTRY" or "BOTH");
        _exitCam  = _cameraSvc.Cameras.FirstOrDefault(c => c.Type is "EXIT" or "BOTH");

        if (_entryCam is not null) { Camera1.Url = _entryCam.RtspSubUrl; Camera1.LabelText = _entryCam.Name; }
        if (_exitCam is not null)  { Camera2.Url = _exitCam.RtspSubUrl;  Camera2.LabelText = _exitCam.Name; }

        // Bariyer butonları yalnızca ilgili kamera/bariyer tanımlıysa aktif.
        EntryBarrierBtn.IsEnabled = _entryCam is not null;
        ExitBarrierBtn.IsEnabled  = _exitCam is not null;
    }

    // ===== Manuel bariyer açma (kamera başlıklarındaki butonlar) =====
    private async void EntryBarrier_Click(object sender, RoutedEventArgs e)
        => await OpenBarrierAsync(_entryCam, "Giriş", EntryBarrierBtn);

    private async void ExitBarrier_Click(object sender, RoutedEventArgs e)
        => await OpenBarrierAsync(_exitCam, "Çıkış", ExitBarrierBtn);

    private async Task OpenBarrierAsync(Models.CameraInfo? cam, string label, Button btn)
    {
        if (cam is null)
        {
            _notify.Warning("Bariyer açılamadı", $"{label} kamerası/bariyeri tanımlı değil (Ayarlar → Kameralar).");
            return;
        }
        btn.IsEnabled = false;   // çift tıklamayı engelle
        try
        {
            var ok = await _cameraSvc.OpenBarrierAsync(cam);
            if (ok)
            {
                _notify.Info($"🚧 {label} bariyeri açıldı", cam.IpAddress);
                Serilog.Log.Information("[Bariyer] Manuel açma: {label} ({ip})", label, cam.IpAddress);
            }
            // Başarısızlıkta CameraService zaten _notify.Error gösteriyor.
        }
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[Bariyer] {label} manuel açma hatası", label);
            _notify.Error("Bariyer açılamadı", ex.Message);
        }
        finally { btn.IsEnabled = true; }
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e)
    {
        await _vm.LoadAsync();
        UpdateLastEntryExitPanels();
        UpdateLatestPlateBars();
    }

    // Manuel giriş/çıkış modalları
    private async void ManualEntry_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new ManualEntryDialog(ManualEntryDialog.Mode.Entry) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true)
        {
            // Operatör girişi onayladı → giriş bariyerini aç (ANPR otomatik akışıyla aynı; manuelde de açılsın).
            await OpenBarrierAsync(_entryCam, "Giriş", EntryBarrierBtn);

            await _vm.LoadAsync();
            UpdateLastEntryExitPanels();
            UpdateLatestPlateBars();

            // Bilgi modalı (3sn) — manuel giriş
            var plate = dlg.PlateResult;
            if (!string.IsNullOrWhiteSpace(plate))
            {
                var db = App.GetService<LocalDb>();
                var bid = App.GetService<BranchContext>().CurrentBranchId ?? "";
                // Ödeme kapalı şubede abone/ücretsiz plaka KONTROL EDİLMEZ → rozetsiz modal.
                if (await db.GetBranchPaymentEnabledAsync(bid))
                {
                    var (kind, label, detail) = await db.GetPlateInfoAsync(plate);
                    VehicleInfoDialog.ShowFor(plate, isEntry: true, kind, label, detail);
                }
                else
                {
                    VehicleInfoDialog.ShowFor(plate, isEntry: true, ParkNetDesktop.Models.PlateKind.None, null, null);
                }
            }
        }
    }

    private async void ManualExit_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new ManualEntryDialog(ManualEntryDialog.Mode.Exit) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() != true) return;

        await _vm.LoadAsync();
        UpdateLastEntryExitPanels();
        UpdateLatestPlateBars();

        // Ödeme gerekiyorsa POS-only modalı aç (validator devreye girmez)
        if (dlg.ExitVehicleLogId is { Length: > 0 } vid && dlg.ExitRequiresPayment && (dlg.ExitAmount ?? 0) > 0)
        {
            var wait = new PaymentWaitDialog(
                vid,
                dlg.PlateResult ?? "",
                dlg.ExitAmount!.Value,
                dlg.ExitAmountsByCode,
                dlg.ExitExemptionTypes,
                dlg.ExitDurationMinutes ?? 0) { Owner = Window.GetWindow(this) };
            wait.ShowDialog();

            // Ödeme tamamlandıysa çıkış bariyerini aç (başarısız/iptalde açma — kayıt PAYMENT_PENDING kalır).
            if (wait.PaymentCompleted)
                await OpenBarrierAsync(_exitCam, "Çıkış", ExitBarrierBtn);

            // Kara liste: ödeme başarılıysa seçilen geçmiş borçları kapat (EXITED + ₺0 COMPLETED payment)
            if (wait.PaymentCompleted && dlg.ExitPastDebtIds.Count > 0)
            {
                var db = App.GetService<LocalDb>();
                var gate = App.GetService<GateContext>();
                var branchId = App.GetService<BranchContext>().CurrentBranchId;
                var dnow = DateTime.Now;
                foreach (var debtId in dlg.ExitPastDebtIds)
                {
                    await db.UpdateVehicleLogStatusAsync(debtId, "EXITED", exitTime: dnow, amount: 0,
                        appendNote: $"Geçmiş borç tahsil edildi — kara liste çıkışı {vid} ile kapatıldı");
                    await db.SavePaymentAsync(new ParkNetDesktop.Models.Payment
                    {
                        VehicleLogId = debtId, BranchId = branchId, GateId = gate.Id,
                        Amount = 0, PaymentMethod = "FREE", Status = "COMPLETED", PaidAt = dnow, Synced = false,
                    });
                }
            }

            await _vm.LoadAsync();
            UpdateLastEntryExitPanels();
            UpdateLatestPlateBars();
        }
        else if (dlg.ExitAmount.HasValue && dlg.ExitAmount.Value <= 0)
        {
            // Ücretsiz / abone / ödeme-kapalı çıkış (EXITED yapıldı) → çıkış bariyerini aç.
            await OpenBarrierAsync(_exitCam, "Çıkış", ExitBarrierBtn);

            // Bilgi modalı (3sn) — manuel abone/ücretsiz çıkış (eski MessageBox yerine)
            var plate = dlg.PlateResult ?? "";
            var (kind, label, detail) = await App.GetService<LocalDb>().GetPlateInfoAsync(plate);
            VehicleInfoDialog.ShowFor(plate, isEntry: false, kind, label, detail);
        }
    }

    // Fotoğraf önizleme — Göster butonu
    private void ShowPhoto_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.Button btn || btn.Tag is not Models.VehicleLogFull v) return;
        var dlg = new PhotoPreviewDialog(v) { Owner = Window.GetWindow(this) };
        dlg.Show();
    }

    // Plaka düzenle butonu — satır içinden
    private async void EditPlate_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not System.Windows.Controls.Button btn || btn.Tag is not Models.VehicleLogFull v) return;
        var dlg = new PlateEditDialog(v.Id, v.PlateNumber, v.EntryImageUrl, v.EntryImagePath) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true)
        {
            await _vm.LoadAsync();
            UpdateLastEntryExitPanels();
            UpdateLatestPlateBars();
        }
    }

    // Üst aksiyon butonları — modal pencere olarak aç
    private void Quick_FreePlates(object s, RoutedEventArgs e)  => ShowModule(new FreePlatesView(), "Ücretsiz Plakalar");

    private void ShowModule(System.Windows.Controls.UserControl view, string title)
    {
        var win = new ModalHostWindow(view, title) { Owner = Window.GetWindow(this) };
        win.ShowDialog();
    }

    private void Quick_Help(object s, RoutedEventArgs e)
    {
        var ver = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "—";
        var help =
            "ParkNet Desktop — Yardım\n\n" +
            "ÜST BAR\n" +
            "• Aboneler / Kara Liste: ilgili ekrana gider\n" +
            "• Ayarlar: şube, kamera, POS ve sync ayarları\n" +
            "• Doluluk: anlık doluluk oranı (gösterge)\n" +
            "• Acil Durum: onayla → TÜM bariyerleri açar (tahliye)\n" +
            "• Oturumu Kapat: güvenli çıkış, giriş ekranına döner\n\n" +
            "GİRİŞ / ÇIKIŞ\n" +
            "• Manuel Giriş / Manuel Çıkış: alt panellerdeki butonlar\n" +
            "• İçeride kaydı olmayan araç çıkışında geriye dönük çıkış otomatik açılır\n" +
            "• Foto önizleme: tekerlek=yakınlaştır, sürükle=gez, çift tık=sıfırla\n\n" +
            "KISAYOLLAR (diyaloglarda)\n" +
            "• Enter: onayla   •   Esc: kapat\n\n" +
            $"Sürüm: {ver}\n" +
            "Destek: sistem yöneticinize başvurun.";
        MessageBox.Show(help, "Yardım", MessageBoxButton.OK, MessageBoxImage.Information);
    }

    private void Quick_Settings(object s, RoutedEventArgs e)
    {
        var dlg = new SettingsWindow { Owner = Window.GetWindow(this) };
        dlg.ShowDialog();
    }

    private async void EmergencyClick(object s, RoutedEventArgs e)
    {
        var r = MessageBox.Show("ACİL DURUM — TÜM bariyerler açılacak. Emin misin?", "Acil Durum",
            MessageBoxButton.YesNo, MessageBoxImage.Warning);
        if (r != MessageBoxResult.Yes) return;

        var cams = _cameraSvc.Cameras.ToList();
        if (cams.Count == 0)
        {
            MessageBox.Show("Aktif kamera/bariyer bulunamadı.", "Acil Durum", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        int ok = 0;
        foreach (var c in cams)
        {
            try { if (await _cameraSvc.OpenBarrierAsync(c)) ok++; }
            catch (Exception ex) { Serilog.Log.Error(ex, "[Acil] Bariyer açma hatası {ip}", c.IpAddress); }
        }
        Serilog.Log.Warning("[Acil] ACİL DURUM — {ok}/{n} bariyer açıldı", ok, cams.Count);
        MessageBox.Show($"{ok}/{cams.Count} bariyer açıldı.", "Acil Durum",
            MessageBoxButton.OK, ok == cams.Count ? MessageBoxImage.Information : MessageBoxImage.Warning);
    }


    private void LogoutClick(object s, RoutedEventArgs e)
    {
        var main = Window.GetWindow(this) as MainWindow;
        main?.InvokeLogout();
    }

    private void GoNav(string target)
    {
        var main = Window.GetWindow(this) as MainWindow;
        main?.NavigateTo(target);
    }
}
