using System.Windows;
using System.Windows.Controls;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

/// <summary>
/// İstisna seçici — SAF seçici (lokal-first). Backend çağrısı yok; tutarlar çağırandan
/// (PricingCalculator.PreviewAsync → AmountsByCode) hazır gelir. "Uygula" yalnızca seçimi döner;
/// kaydı çağıran (PaymentWaitDialog / RetroactiveExitDialog) lokal olarak yapar.
/// </summary>
public partial class ExceptionPickerDialog : Window
{
    private readonly string _plate;
    private readonly decimal _currentAmount;
    private readonly List<ExemptionTypeRef> _types;
    private readonly Dictionary<string, decimal> _amountsByCode;

    public bool Applied { get; private set; }
    public string? SelectedCode { get; private set; }
    public decimal NewAmount { get; private set; }
    public string? NewStatus { get; private set; }   // "EXITED" (tam muafiyet) veya null
    public string? ExemptionLabel { get; private set; }
    public string? Note { get; private set; }

    public ExceptionPickerDialog(string plateNumber, decimal currentAmount,
        Dictionary<string, decimal>? amountsByCode, List<ExemptionTypeRef>? exemptionTypes)
    {
        InitializeComponent();
        _plate = plateNumber ?? "";
        _currentAmount = currentAmount;
        _amountsByCode = amountsByCode ?? new();
        _types = exemptionTypes ?? new();

        HeaderInfo.Text = $"{_plate} · Mevcut tutar: ₺{currentAmount:N2}";
        CurrentAmountText.Text = $"₺{currentAmount:N2}";
        NewAmountText.Text = "—";

        Loaded += (_, _) => LoadTypes();
    }

    private void LoadTypes()
    {
        ExemptionCombo.Items.Clear();
        ExemptionCombo.Items.Add(new ComboBoxItem { Content = "— Seçiniz —", Tag = null, IsSelected = true });
        ExemptionCombo.Items.Add(new ComboBoxItem { Content = "İstisna iptal et (mevcut tutarla devam)", Tag = "NONE" });

        foreach (var t in _types.OrderBy(t => t.Label))
        {
            string suffix;
            if (_amountsByCode.TryGetValue(t.Code, out var amt))
                suffix = $" → ₺{amt:N2}";
            else
                suffix = t.FreeMinutes <= 0 ? " → ₺0,00" : $" (ilk {t.FreeMinutes} dk ücretsiz)";
            ExemptionCombo.Items.Add(new ComboBoxItem { Content = $"⚖  {t.Label}{suffix}", Tag = t.Code });
        }

        if (_types.Count == 0)
            ShowError("Tanımlı istisna tipi yok (offline cache boş olabilir).");

        ApplyButton.IsEnabled = true;
    }

    private void ExemptionCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        var tag = (ExemptionCombo.SelectedItem as ComboBoxItem)?.Tag as string;
        if (string.IsNullOrEmpty(tag))
        {
            ExemptionHelp.Text = "";
            NewAmountText.Text = "—";
            NewAmountText.Foreground = (System.Windows.Media.Brush)FindResource("TextMuted");
            return;
        }
        if (tag == "NONE")
        {
            ExemptionHelp.Text = "İstisna uygulanmaz; mevcut tutarla devam edilir.";
            NewAmountText.Text = $"₺{_currentAmount:N2}";
            NewAmountText.Foreground = (System.Windows.Media.Brush)FindResource("TextPrimary");
            return;
        }
        var et = _types.FirstOrDefault(t => t.Code == tag);
        if (et is null) { ExemptionHelp.Text = ""; return; }

        var newAmt = ResolveAmount(et);
        if (newAmt <= 0)
        {
            ExemptionHelp.Text = $"{et.Label}: tam muafiyet — ücretsiz çıkış (₺0). \"Uygula\" sonrası araç geçer.";
            NewAmountText.Text = "₺0,00";
            NewAmountText.Foreground = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0x22, 0xc5, 0x5e));
        }
        else
        {
            var saved = _currentAmount - newAmt;
            var savedTxt = saved > 0 ? $" (₺{saved:N2} indirim)" : "";
            ExemptionHelp.Text = $"{et.Label}{(et.FreeMinutes > 0 ? $" — ilk {et.FreeMinutes} dk ücretsiz" : "")}{savedTxt}. \"Uygula\" sonrası bu tutar POS'a gönderilir.";
            NewAmountText.Text = $"₺{newAmt:N2}";
            NewAmountText.Foreground = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0xfa, 0xcc, 0x15));
        }
    }

    /// <summary>İstisna tutarı: önce lokal-hesaplı AmountsByCode; yoksa fallback (tam→0, kısmi→mevcut).</summary>
    private decimal ResolveAmount(ExemptionTypeRef et)
        => _amountsByCode.TryGetValue(et.Code, out var a) ? a : (et.FreeMinutes <= 0 ? 0m : _currentAmount);

    private void Apply_Click(object sender, RoutedEventArgs e)
    {
        var tag = (ExemptionCombo.SelectedItem as ComboBoxItem)?.Tag as string;
        if (string.IsNullOrEmpty(tag)) { ShowError("İstisna tipi seçin"); return; }
        ErrorText.Visibility = Visibility.Collapsed;
        var note = string.IsNullOrWhiteSpace(NoteBox.Text) ? null : NoteBox.Text.Trim();

        if (tag == "NONE")
        {
            // İstisna iptal — mevcut tutarla devam
            Applied = true; SelectedCode = null; ExemptionLabel = null;
            NewAmount = _currentAmount; NewStatus = null; Note = note;
            DialogResult = true;
            return;
        }

        var et = _types.FirstOrDefault(t => t.Code == tag);
        if (et is null) { ShowError("Seçilen istisna bulunamadı"); return; }

        var newAmt = ResolveAmount(et);
        Applied = true;
        SelectedCode = et.Code;
        ExemptionLabel = et.Label;
        NewAmount = newAmt;
        NewStatus = newAmt <= 0 ? "EXITED" : null;
        Note = note;
        DialogResult = true;
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;
    private void ShowError(string msg) { ErrorText.Text = msg; ErrorText.Visibility = Visibility.Visible; }
}
