using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class ManualEntryDialog : Window
{
    public enum Mode { Entry, Exit }
    private readonly Mode _mode;
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly BranchContext _branchCtx;
    private readonly PricingCalculator _pricing;
    private List<VehicleLogFull> _allVehicles = new();
    private List<MatchItem> _currentMatches = new();
    private bool _formatting;

    public class MatchItem : INotifyPropertyChanged
    {
        public VehicleLogFull Vehicle { get; set; } = default!;
        private bool _isSelected;
        public bool IsSelected
        {
            get => _isSelected;
            set { if (_isSelected != value) { _isSelected = value; OnPropertyChanged(); } }
        }
        public event PropertyChangedEventHandler? PropertyChanged;
        private void OnPropertyChanged([CallerMemberName] string? name = null) =>
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name ?? ""));
    }

    public string? PlateResult { get; private set; }
    public string? ExitVehicleLogId { get; private set; }
    public decimal? ExitAmount { get; private set; }
    public bool ExitRequiresPayment { get; private set; }
    public int? ExitDurationMinutes { get; private set; }
    /// <summary>İstisna kodu → indirimli tutar haritası (exit-preview'dan). PaymentWaitDialog'da kullanılır.</summary>
    public Dictionary<string, decimal>? ExitAmountsByCode { get; private set; }
    public List<ExemptionTypeRef>? ExitExemptionTypes { get; private set; }
    /// <summary>Kara liste çıkışında tahsil için seçilen geçmiş borç (PAYMENT_PENDING) log id'leri — ödeme sonrası kapatılır.</summary>
    public List<string> ExitPastDebtIds { get; private set; } = new();

    public ManualEntryDialog(Mode mode)
    {
        InitializeComponent();
        _mode = mode;
        _api = App.GetService<ApiClient>();
        _db = App.GetService<LocalDb>();
        _branchCtx = App.GetService<BranchContext>();
        _pricing = App.GetService<PricingCalculator>();

        if (mode == Mode.Entry)
        {
            HeaderIcon.Text = "📥";
            HeaderTitle.Text = "Manuel Giriş";
            HeaderTitle.Foreground = (Brush)FindResource("AccentGreen");
            HeaderBorder.Background = new SolidColorBrush(Color.FromArgb(0x18, 0x22, 0xc5, 0x5e));
            OkButton.Content = "GİRİŞ YAP";
            OkButton.Background = (Brush)FindResource("AccentGreen");
            MatchesPanel.Visibility = Visibility.Collapsed;
            EntryDatePanel.Visibility = Visibility.Visible;
            EntryDate.SelectedDate = DateTime.Today;
            EntryTime.Text = DateTime.Now.ToString("HH:mm");
            EntryDate.DisplayDateEnd = DateTime.Today;
            EntryDate.DisplayDateStart = DateTime.Today.AddDays(-1);
            // İçeride kontrol için listeyi de yükle
            _ = LoadInsideAsync();
        }
        else
        {
            HeaderIcon.Text = "📤";
            HeaderTitle.Text = "Manuel Çıkış";
            HeaderTitle.Foreground = (Brush)FindResource("AccentRed");
            HeaderBorder.Background = new SolidColorBrush(Color.FromArgb(0x18, 0xef, 0x44, 0x44));
            OkButton.Content = "ÇIKIŞ YAP";
            OkButton.Background = (Brush)FindResource("AccentRed");
            EntryDatePanel.Visibility = Visibility.Collapsed;
            _ = LoadInsideAsync();
        }

        Loaded += (_, _) => { PlateBox.Focus(); };
    }

    private async Task LoadInsideAsync()
    {
        // Lokal DB öncelikli — ANPR auto-entry zaten buraya yazıyor, sync henüz olmamış olabilir
        try
        {
            var branchId = _branchCtx.CurrentBranchId;
            if (!string.IsNullOrEmpty(branchId))
                _allVehicles = await _db.GetRecentVehicleLogsAsync(branchId, 48);
        }
        catch (Exception ex) { Serilog.Log.Warning("[ManualEntry] Lokal liste okunamadı: {msg}", ex.Message); }
    }

    private void PlateBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) { Ok_Click(sender, e); e.Handled = true; }
        else if (e.Key == Key.Escape) { Cancel_Click(sender, e); e.Handled = true; }
    }

    private void PlateBox_TextChanged(object sender, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (_formatting) return;
        _formatting = true;
        try
        {
            var caretAtEnd = PlateBox.CaretIndex >= PlateBox.Text.Length;
            var formatted = FormatPlate(PlateBox.Text);
            if (formatted != PlateBox.Text)
            {
                PlateBox.Text = formatted;
                PlateBox.CaretIndex = caretAtEnd ? formatted.Length : Math.Min(PlateBox.CaretIndex, formatted.Length);
            }
        }
        finally { _formatting = false; }

        if (_mode == Mode.Entry) CheckAlreadyInside();
        else RefreshMatches();
    }

    // Saat alanı: sadece rakam kabul et
    private void EntryTime_PreviewTextInput(object sender, TextCompositionEventArgs e)
    {
        if (!char.IsDigit(e.Text, 0)) e.Handled = true;
    }

    private bool _timeFormatting;
    // HH:mm — otomatik ":" ekleme + saat<=23, dakika<=59 sınırlama
    private void EntryTime_TextChanged(object sender, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (_timeFormatting) return;
        _timeFormatting = true;
        try
        {
            var raw = new string((EntryTime.Text ?? "").Where(char.IsDigit).ToArray());
            if (raw.Length > 4) raw = raw.Substring(0, 4);

            string h = raw.Length >= 1 ? raw.Substring(0, Math.Min(2, raw.Length)) : "";
            string m = raw.Length >= 3 ? raw.Substring(2) : "";

            // Saat üst sınırı 23
            if (h.Length == 2 && int.TryParse(h, out var hh) && hh > 23) h = "23";
            // İlk rakam 3-9 ise 0X olarak normalize et (örn "3" tek başına → "03")
            if (h.Length == 1 && int.TryParse(h, out var h1) && h1 > 2) h = "0" + h1;

            // Dakika üst sınırı 59
            if (m.Length == 2 && int.TryParse(m, out var mm) && mm > 59) m = "59";

            string formatted = m.Length > 0 ? $"{h}:{m}" : h;
            // Saat 2 hane tamamlandıysa ":" ekle (henüz dakika yazılmamış olabilir)
            if (m.Length == 0 && h.Length == 2) formatted = h + ":";

            if (formatted != EntryTime.Text)
            {
                EntryTime.Text = formatted;
                EntryTime.CaretIndex = formatted.Length;
            }
        }
        finally { _timeFormatting = false; }
    }

    private static string FormatPlate(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "";
        var clean = Regex.Replace(raw, "[^A-Za-z0-9]", "").ToUpperInvariant();
        if (clean.Length == 0) return "";
        var sb = new StringBuilder();
        int i = 0;
        while (i < clean.Length && i < 2 && char.IsDigit(clean[i])) { sb.Append(clean[i]); i++; }
        if (i < clean.Length && char.IsLetter(clean[i])) sb.Append(' ');
        int lc = 0;
        while (i < clean.Length && lc < 3 && char.IsLetter(clean[i])) { sb.Append(clean[i]); i++; lc++; }
        if (i < clean.Length && char.IsDigit(clean[i])) sb.Append(' ');
        int dc = 0;
        while (i < clean.Length && dc < 4 && char.IsDigit(clean[i])) { sb.Append(clean[i]); i++; dc++; }
        if (i < clean.Length) sb.Append(clean.Substring(i));
        return sb.ToString();
    }

    private static string Normalize(string p) =>
        Regex.Replace(p ?? "", "[^A-Z0-9]", "", RegexOptions.IgnoreCase).ToUpperInvariant();

    private void CheckAlreadyInside()
    {
        var q = Normalize(PlateBox.Text);
        if (q.Length < 5) { AlreadyInsideBox.Visibility = Visibility.Collapsed; return; }
        var inside = new[] { "PARKED", "PAYMENT_PENDING", "EXITING", "ENTRY_PENDING" };
        var match = _allVehicles.FirstOrDefault(v => inside.Contains(v.Status) && Normalize(v.PlateNumber) == q);
        if (match is null) { AlreadyInsideBox.Visibility = Visibility.Collapsed; return; }
        AlreadyInsideBox.Visibility = Visibility.Visible;
        AlreadyInsideTitle.Text = $"{match.PlateNumber} zaten içeride";
        AlreadyInsideDetail.Text = $"Giriş: {match.EntryTime:dd.MM HH:mm} · Durum: {match.StatusLabel}";
    }

    private void RefreshMatches()
    {
        var q = Normalize(PlateBox.Text);
        if (q.Length < 2)
        {
            MatchesPanel.Visibility = Visibility.Collapsed;
            NoMatchesBox.Visibility = Visibility.Collapsed;
            _currentMatches = new();
            MatchesList.ItemsSource = null;
            return;
        }
        var inside = new[] { "PARKED", "PAYMENT_PENDING", "EXITING", "ENTRY_PENDING" };
        var vehicles = _allVehicles
            .Where(v => inside.Contains(v.Status) && Normalize(v.PlateNumber).Contains(q))
            .Take(6).ToList();
        if (vehicles.Count == 0)
        {
            MatchesPanel.Visibility = Visibility.Collapsed;
            NoMatchesBox.Visibility = Visibility.Visible;
            _currentMatches = new();
            MatchesList.ItemsSource = null;
        }
        else
        {
            MatchesPanel.Visibility = Visibility.Visible;
            NoMatchesBox.Visibility = Visibility.Collapsed;
            MatchesHeader.Text = $"İçerideki araçlar ({vehicles.Count})";
            _currentMatches = vehicles.Select(v => new MatchItem
            {
                Vehicle = v,
                IsSelected = Normalize(v.PlateNumber) == q,
            }).ToList();
            MatchesList.ItemsSource = _currentMatches;
        }
    }

    private void UpdateSelectionHighlight()
    {
        var q = Normalize(PlateBox.Text);
        foreach (var m in _currentMatches)
        {
            m.IsSelected = Normalize(m.Vehicle.PlateNumber) == q;
        }
    }

    private void MatchRow_Click(object sender, MouseButtonEventArgs e)
    {
        if (sender is FrameworkElement fe && fe.Tag is VehicleLogFull v)
        {
            PlateBox.Text = FormatPlate(v.PlateNumber);
            PlateBox.CaretIndex = PlateBox.Text.Length;
        }
    }

    private async void EditMatchPlate_Click(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        if (sender is not System.Windows.Controls.Button btn || btn.Tag is not VehicleLogFull v) return;
        var dlg = new PlateEditDialog(v.Id, v.PlateNumber, v.EntryImageUrl, v.EntryImagePath) { Owner = this };
        if (dlg.ShowDialog() == true)
        {
            await LoadInsideAsync();
            if (!string.IsNullOrEmpty(dlg.NewPlate))
            {
                PlateBox.Text = FormatPlate(dlg.NewPlate);
                PlateBox.CaretIndex = PlateBox.Text.Length;
            }
            RefreshMatches();
        }
    }

    private async void Ok_Click(object sender, RoutedEventArgs e)
    {
        var plate = Normalize(PlateBox.Text);
        if (plate.Length < 5) { Show("Geçerli bir plaka girin"); return; }

        // Kara liste — GİRİŞ: belirgin modal ("Manuel Aç / Reddet"). ÇIKIŞ: borç toplama modali aşağıda (preview sonrası).
        var bl = await _db.IsBlacklistedAsync(plate);
        if (_mode == Mode.Entry && bl is not null)
        {
            var bdlg = new BlacklistAlertDialog(plate, bl, isExit: false) { Owner = this };
            bdlg.ShowDialog();
            if (!bdlg.Override) return; // reddet → giriş yapılmaz
        }

        // Giriş için custom tarih+saat
        DateTime? customEntry = null;
        if (_mode == Mode.Entry && EntryDate.SelectedDate.HasValue)
        {
            if (!TryParseTime(EntryTime.Text, out var hm)) { Show("Saat formatı geçersiz (HH:mm)"); return; }
            var date = EntryDate.SelectedDate.Value.Date;
            var dt = new DateTime(date.Year, date.Month, date.Day, hm.h, hm.m, 0, DateTimeKind.Local);
            // Gelecek olmasın
            if (dt > DateTime.Now.AddMinutes(1)) { Show("Giriş tarihi gelecekte olamaz"); return; }
            // 24 saatten eski olmasın
            if (dt < DateTime.Now.AddHours(-24)) { Show("Giriş tarihi 24 saatten eski olamaz"); return; }
            // Şimdiki zamandan farklıysa custom olarak gönder
            if (Math.Abs((dt - DateTime.Now).TotalMinutes) > 1) customEntry = dt;
        }

        OkButton.IsEnabled = false;
        ErrorText.Visibility = Visibility.Collapsed;
        try
        {
            if (_mode == Mode.Entry)
            {
                var gate = App.GetService<GateContext>();
                var branchId = _branchCtx.CurrentBranchId;
                if (string.IsNullOrEmpty(branchId)) { Show("Aktif şube yok"); OkButton.IsEnabled = true; return; }

                // Zaten içeride mi? (AnprEventProcessor.HandleEntryAsync ile aynı kontrol)
                var existing = await _db.FindParkedByPlateAsync(branchId, plate);
                if (existing is not null)
                {
                    Show($"{existing.PlateNumber} zaten içeride — Giriş: {existing.EntryTime:dd.MM HH:mm}");
                    OkButton.IsEnabled = true; return;
                }

                var now = DateTime.Now;
                var entry = customEntry ?? now; // customEntry zaten DateTimeKind.Local
                var note = gate.IsConfigured ? $"Manuel giriş — Kapı: {gate.DisplayName}" : "Manuel giriş";
                if (bl is not null) note += " [KARA LİSTE — manuel açıldı]";
                var log = new VehicleLog
                {
                    Id = Guid.NewGuid().ToString(),
                    BranchId = branchId,
                    GateId = gate.Id,
                    PlateNumber = plate,
                    EntryTime = entry,
                    Status = "PARKED",
                    Notes = note,
                    CreatedAt = now,
                    UpdatedAt = now,
                    Synced = false, // SyncService gece 23:00'da push edecek
                };
                await _db.SaveVehicleLogAsync(log);
                Serilog.Log.Information("[ManualEntry] LOKAL GİRİŞ: {p} ({id})", plate, log.Id);
            }
            else
            {
                // PARKED öncelikli (web ile aynı sıra) — borçlu kayıt yerine içerideki aracı işle
                var activeLog =
                    _allVehicles.FirstOrDefault(v => v.Status == "PARKED" && Normalize(v.PlateNumber) == plate)
                    ?? _allVehicles.FirstOrDefault(v => (v.Status == "PAYMENT_PENDING" || v.Status == "EXITING" || v.Status == "ENTRY_PENDING") && Normalize(v.PlateNumber) == plate);

                if (activeLog is null)
                {
                    // İçeride değil — Geriye Dönük Çıkış akışına geç
                    var retro = new RetroactiveExitDialog(plate) { Owner = this };
                    var ok = retro.ShowDialog();
                    OkButton.IsEnabled = true;
                    if (ok == true && retro.Completed)
                    {
                        PlateResult = plate;
                        DialogResult = true;
                    }
                    return;
                }

                // Lokal pricing — tarife, abone, ücretsiz plaka hepsi LocalDb cache'inden
                var branchId = _branchCtx.CurrentBranchId;
                if (string.IsNullOrEmpty(branchId)) { Show("Aktif şube yok"); OkButton.IsEnabled = true; return; }

                // Ödeme kapalı şube → ücret/abone/ücretsiz/POS YOK; sadece EXITED(0). Bariyer çağıran (AnprView) tarafından açılır.
                if (!await _db.GetBranchPaymentEnabledAsync(branchId))
                {
                    var gateF = App.GetService<GateContext>();
                    var nowF = DateTime.Now;
                    var durF = (int)Math.Round((nowF - activeLog.EntryTime).TotalMinutes);
                    await _db.UpdateVehicleLogStatusAsync(activeLog.Id, "EXITED",
                        exitTime: nowF, amount: 0, duration: durF,
                        appendNote: $"Manuel çıkış — Kapı: {gateF.DisplayName} — Ödeme kapalı şube");
                    await _db.SavePaymentAsync(new Payment
                    {
                        VehicleLogId = activeLog.Id, BranchId = branchId, GateId = gateF.Id,
                        Amount = 0, PaymentMethod = "FREE", Status = "COMPLETED", PaidAt = nowF, Synced = false,
                    });
                    Serilog.Log.Information("[ManualExit] ÖDEME KAPALI ŞUBE ÇIKIŞ: {p} ({id})", plate, activeLog.Id);
                    ExitVehicleLogId = activeLog.Id;
                    ExitAmount = 0;
                    ExitRequiresPayment = false;
                    ExitDurationMinutes = durF;
                    PlateResult = plate;
                    DialogResult = true;
                    return;
                }

                var now = DateTime.Now;
                var preview = await _pricing.PreviewAsync(branchId, plate, activeLog.EntryTime, now);

                // Kara liste çıkışı — geçmiş borç toplama modali (web gibi). Vazgeçilirse çıkış yapılmaz.
                decimal exitAmount = preview.Amount;
                if (bl is not null)
                {
                    var debts = await _db.GetPaymentPendingDebtsForPlateAsync(branchId, plate, activeLog.Id);
                    var bxd = new BlacklistExitDialog(plate, bl, preview.Amount, preview.DurationMinutes, activeLog.EntryTime, debts) { Owner = this };
                    bxd.ShowDialog();
                    if (!bxd.Proceed) { OkButton.IsEnabled = true; return; }
                    exitAmount = bxd.TotalAmount;
                    ExitPastDebtIds = bxd.SelectedDebtIds;
                }

                // Abone / ücretsiz plaka / 0 tutar (ve kara liste borcu yoksa) → POS gerekmez, lokal direkt çıkış
                if (exitAmount <= 0)
                {
                    var gate = App.GetService<GateContext>();
                    var noteSuffix = preview.IsSubscriber ? "Abone çıkışı"
                        : (preview.HasFreePlate ? "Ücretsiz plaka çıkışı" : "Ücret 0");
                    await _db.UpdateVehicleLogStatusAsync(
                        activeLog.Id, "EXITED",
                        exitTime: now, amount: 0, duration: preview.DurationMinutes,
                        appendNote: $"Manuel çıkış — Kapı: {gate.DisplayName} — {noteSuffix}");
                    await _db.SavePaymentAsync(new Payment
                    {
                        VehicleLogId = activeLog.Id,
                        BranchId = branchId,
                        GateId = gate.Id,
                        Amount = 0,
                        PaymentMethod = "FREE",
                        Status = "COMPLETED",
                        PaidAt = now,
                        Synced = false,
                    });
                    Serilog.Log.Information("[ManualExit] LOKAL ÜCRETSİZ ÇIKIŞ: {p} ({id})", plate, activeLog.Id);

                    ExitVehicleLogId = activeLog.Id;
                    ExitAmount = 0;
                    ExitRequiresPayment = false;
                    ExitDurationMinutes = preview.DurationMinutes;
                    PlateResult = plate;
                    DialogResult = true;
                    return;
                }

                // Plaka/araç seçildi + ücret var → kaydı "Ödeme Bekliyor" (PAYMENT_PENDING) statüsüne çek
                // (exit_time YOK, araç hâlâ içeride). Ödeme tamamlanınca PaymentWaitDialog EXITED yapar;
                // iptal/başarısızsa PAYMENT_PENDING kalır (operatör tablodan "Ödeme Al" ile sonra tahsil eder).
                if (activeLog.Status != "PAYMENT_PENDING")
                    await _db.UpdateVehicleLogStatusAsync(activeLog.Id, "PAYMENT_PENDING", amount: exitAmount, duration: preview.DurationMinutes);

                // Tutar > 0 → PaymentWaitDialog POS akışına yönlendir.
                // İstisna (kısmi/tam muafiyet) lokal preview'dan hazır gelir; PaymentWaitDialog "Müdahale Et" ile uygular.
                ExitVehicleLogId = activeLog.Id;
                ExitAmount = exitAmount;
                ExitRequiresPayment = true;
                ExitDurationMinutes = preview.DurationMinutes;
                ExitAmountsByCode = new Dictionary<string, decimal>(preview.AmountsByCode);
                ExitExemptionTypes = new List<ExemptionTypeRef>(preview.ExemptionTypes);
            }
            PlateResult = plate;
            DialogResult = true;
        }
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[ManualEntry] Ok_Click hatası");
            var firstFrame = ex.StackTrace?.Split('\n').FirstOrDefault()?.Trim() ?? "";
            Show($"{ex.GetType().Name}: {ex.Message}  ({firstFrame})");
            OkButton.IsEnabled = true;
        }
    }

    private static bool TryParseTime(string s, out (int h, int m) hm)
    {
        hm = (0, 0);
        var parts = (s ?? "").Split(':');
        if (parts.Length != 2) return false;
        if (!int.TryParse(parts[0], out var h) || h < 0 || h > 23) return false;
        if (!int.TryParse(parts[1], out var m) || m < 0 || m > 59) return false;
        hm = (h, m); return true;
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;
    private void Show(string msg) { ErrorText.Text = msg; ErrorText.Visibility = Visibility.Visible; }
}
