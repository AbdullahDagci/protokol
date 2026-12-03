using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

/// <summary>
/// Geriye dönük çıkış — araç içeride değilken (giriş kaydı yok) operatörün geçmişe dönük çıkış+tahsilat yapması.
/// LOKAL-FIRST: tutar lokal hesaplanır, sentetik VehicleLog (EntryTime = now − süre) lokal kaydedilir.
/// Araç zaten çıkmış olduğundan bariyer açılmaz. SyncService gece backend'e push eder.
/// </summary>
public partial class RetroactiveExitDialog : Window
{
    private readonly LocalDb _db;
    private readonly PricingCalculator _pricing;
    private readonly BranchContext _branchCtx;
    private readonly GateContext _gate;
    private readonly string _plate;
    private int _selectedMinutes = 0;
    private LocalExitPreview? _preview;
    private DispatcherTimer? _debounce;

    public bool Completed { get; private set; }

    public RetroactiveExitDialog(string plateNumber)
    {
        InitializeComponent();
        _db = App.GetService<LocalDb>();
        _pricing = App.GetService<PricingCalculator>();
        _branchCtx = App.GetService<BranchContext>();
        _gate = App.GetService<GateContext>();
        _plate = (plateNumber ?? "").ToUpperInvariant();
        PlateText.Text = _plate;
    }

    private void QuickChoice_Click(object sender, RoutedEventArgs e)
    {
        if (sender is RadioButton rb && rb.Tag is string s && int.TryParse(s, out var m))
        {
            _selectedMinutes = m;
            UpdateSummary();
            DebouncePreview();
        }
    }

    private void Digit_PreviewTextInput(object sender, TextCompositionEventArgs e)
    {
        if (!char.IsDigit(e.Text, 0)) e.Handled = true;
    }

    private void CustomChanged(object sender, TextChangedEventArgs e)
    {
        // XAML init sırasında TextChanged tetiklenebilir; tüm kontroller hazır değilse atla
        if (CustomHours is null || CustomMinutes is null) return;
        int.TryParse(CustomHours.Text, out var h);
        int.TryParse(CustomMinutes.Text, out var m);
        if (h > 48) { CustomHours.Text = "48"; return; }
        if (m > 59) { CustomMinutes.Text = "59"; return; }
        _selectedMinutes = Math.Max(1, h * 60 + m);
        // Hızlı seçimleri temizle
        if (Q15 is not null)
            foreach (var rb in new[] { Q15, Q60, Q180, Q360, Q720, Q1440 }) rb.IsChecked = false;
        UpdateSummary();
        DebouncePreview();
    }

    private void ExemptionChanged(object sender, SelectionChangedEventArgs e)
    {
        UpdateSummary();
    }

    private void DebouncePreview()
    {
        _debounce?.Stop();
        _debounce = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(300) };
        _debounce.Tick += async (_, _) =>
        {
            _debounce!.Stop();
            await LoadPreviewAsync();
        };
        _debounce.Start();
    }

    private async Task LoadPreviewAsync()
    {
        if (_selectedMinutes < 1) { PreviewStatus.Text = ""; return; }
        var branchId = _branchCtx.CurrentBranchId;
        if (string.IsNullOrEmpty(branchId)) { PreviewStatus.Text = "Aktif şube yok"; return; }
        try
        {
            PreviewStatus.Text = "Hesaplanıyor...";
            var now = DateTime.Now;
            _preview = await _pricing.PreviewAsync(branchId, _plate, now.AddMinutes(-_selectedMinutes), now);
            Serilog.Log.Information("[Retro] Lokal preview: normal=₺{n}, istisna={c}, abone={s}, ücretsiz={f}",
                _preview.Amount, _preview.ExemptionTypes.Count, _preview.IsSubscriber, _preview.HasFreePlate);

            // İstisna combobox doldur (seçimi koruyarak)
            var current = (ExemptionCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "NONE";
            ExemptionCombo.Items.Clear();
            ExemptionCombo.Items.Add(new ComboBoxItem { Content = "— Yok (normal tahsilat) —", Tag = "NONE", IsSelected = current == "NONE" });
            foreach (var et in _preview.ExemptionTypes)
            {
                var item = new ComboBoxItem { Content = $"⚖  {et.Label}" + (et.FreeMinutes > 0 ? $" — ilk {et.FreeMinutes} dk ücretsiz" : " — tam muafiyet"), Tag = et.Code };
                if (current == et.Code) item.IsSelected = true;
                ExemptionCombo.Items.Add(item);
            }

            PreviewStatus.Text = _preview.IsSubscriber
                ? "ℹ Bu plaka ABONE — ücret 0 olacak"
                : (_preview.HasFreePlate ? "ℹ Ücretsiz plaka listesinde — ücret 0 olacak" : "");
            UpdateSummary();
        }
        catch (Exception ex)
        {
            PreviewStatus.Text = $"Önizleme alınamadı: {ex.Message}";
        }
    }

    private void UpdateSummary()
    {
        // XAML init sırasında tetiklenebilir
        if (SummaryDuration is null || SummaryAmount is null) return;
        SummaryDuration.Text = _selectedMinutes < 1 ? "—" : FormatDuration(_selectedMinutes);
        if (_preview is null) { SummaryAmount.Text = "—"; return; }
        var code = (ExemptionCombo?.SelectedItem as ComboBoxItem)?.Tag as string ?? "NONE";
        SummaryAmount.Text = $"₺{ResolveAmount(code):N2}";
    }

    /// <summary>Seçili istisnaya göre tutar (abone/ücretsiz → 0; NONE → normal; aksi → lokal-hesaplı).</summary>
    private decimal ResolveAmount(string code)
    {
        if (_preview is null) return 0;
        if (_preview.AlreadyFree) return 0;
        if (code == "NONE") return _preview.Amount;
        return _preview.AmountsByCode.TryGetValue(code, out var a) ? a : _preview.Amount;
    }

    private static string FormatDuration(int m)
    {
        if (m < 60) return $"{m} dk";
        var h = m / 60; var mm = m % 60;
        return mm == 0 ? $"{h} saat" : $"{h} saat {mm} dk";
    }

    private async void Ok_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedMinutes < 1) { ShowMsg("error", "Süre seçiniz"); return; }
        if (_selectedMinutes > 48 * 60) { ShowMsg("error", "Maksimum 48 saat geriye gidilebilir"); return; }

        var branchId = _branchCtx.CurrentBranchId;
        if (string.IsNullOrEmpty(branchId)) { ShowMsg("error", "Aktif şube yok"); return; }

        OkButton.IsEnabled = false;
        ShowMsg("info", "İşleniyor...");
        try
        {
            // Preview hazır değilse (debounce yetişmediyse) hesapla
            if (_preview is null)
            {
                await LoadPreviewAsync();
                if (_preview is null) { ShowMsg("error", "Tutar hesaplanamadı"); OkButton.IsEnabled = true; return; }
            }

            var code = (ExemptionCombo.SelectedItem as ComboBoxItem)?.Tag as string ?? "NONE";
            var et = code == "NONE" ? null : _preview.ExemptionTypes.FirstOrDefault(t => t.Code == code);
            var amount = ResolveAmount(code);
            var now = DateTime.Now;
            var entryTime = now.AddMinutes(-_selectedMinutes);
            var logId = Guid.NewGuid().ToString();
            var noteBase = _gate.IsConfigured ? $"Geriye dönük çıkış — Kapı: {_gate.DisplayName}" : "Geriye dönük çıkış";

            if (amount <= 0)
            {
                // Ücretsiz / abone / tam muafiyet → direkt EXITED + FREE Payment (bariyer yok; araç zaten çıkmış)
                var freeReason = _preview.IsSubscriber ? "Abone çıkışı"
                    : (_preview.HasFreePlate ? "Ücretsiz plaka çıkışı"
                    : (et is not null ? $"İstisna: {et.Label}" : "Ücret 0"));
                await _db.SaveVehicleLogAsync(new VehicleLog
                {
                    Id = logId, BranchId = branchId, GateId = _gate.Id, PlateNumber = _plate,
                    EntryTime = entryTime, ExitTime = now, Duration = _selectedMinutes, Amount = 0,
                    Status = "EXITED", Notes = $"{noteBase} — {freeReason}",
                    ExemptionType = et?.Code,
                    CreatedAt = now, UpdatedAt = now, Synced = false,
                });
                await _db.SavePaymentAsync(new Payment
                {
                    VehicleLogId = logId, BranchId = branchId, GateId = _gate.Id,
                    Amount = 0, PaymentMethod = "FREE", Status = "COMPLETED", PaidAt = now, Synced = false,
                });
                Serilog.Log.Information("[Retro] LOKAL ÜCRETSİZ geriye dönük çıkış: {p} ({id}) — {r}", _plate, logId, freeReason);
                Completed = true;
                DialogResult = true;
                return;
            }

            // Tutar > 0 → sentetik log PAYMENT_PENDING kaydet, sonra POS (PaymentWaitDialog tek kaydedici).
            // Kısmi muafiyet kodu pending log'a önceden yazılır; PaymentWaitDialog COALESCE ile korur.
            await _db.SaveVehicleLogAsync(new VehicleLog
            {
                Id = logId, BranchId = branchId, GateId = _gate.Id, PlateNumber = _plate,
                EntryTime = entryTime, Status = "PAYMENT_PENDING", Notes = noteBase,
                ExemptionType = et?.Code,
                CreatedAt = now, UpdatedAt = now, Synced = false,
            });

            var wait = new PaymentWaitDialog(
                logId, _plate, amount,
                new Dictionary<string, decimal>(_preview.AmountsByCode),
                new List<ExemptionTypeRef>(_preview.ExemptionTypes),
                _selectedMinutes) { Owner = this };
            wait.ShowDialog();

            if (wait.PaymentCompleted)
            {
                Serilog.Log.Information("[Retro] LOKAL geriye dönük çıkış (POS): {p} ({id}) ₺{a}", _plate, logId, wait.FinalAmount);
                Completed = true;
                DialogResult = true;
            }
            else
            {
                // POS iptal/başarısız → sentetik kaydı sil (araç zaten çıkmış, yarım kayıt bırakma)
                await _db.DeleteVehicleLogAsync(logId);
                Serilog.Log.Warning("[Retro] Geriye dönük çıkış iptal — sentetik log silindi: {p} ({id})", _plate, logId);
                ShowMsg("error", "Ödeme tamamlanmadı — işlem iptal edildi");
                OkButton.IsEnabled = true;
            }
        }
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[Retro] Ok_Click hatası");
            ShowMsg("error", ex.Message);
            OkButton.IsEnabled = true;
        }
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void ShowMsg(string type, string text)
    {
        MessageText.Text = text;
        MessageText.Foreground = type switch
        {
            "error" => (Brush)FindResource("AccentRed"),
            "success" => (Brush)FindResource("AccentGreen"),
            _ => (Brush)FindResource("TextSecondary"),
        };
        MessageText.Visibility = Visibility.Visible;
    }
}
