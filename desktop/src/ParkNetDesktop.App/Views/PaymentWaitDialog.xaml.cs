using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;
using ParkNetDesktop.Services.Pos;

namespace ParkNetDesktop.Views;

/// <summary>
/// POS-only ödeme bekleme modalı. KentKart/validator akışı yok.
/// Modal açılır açılmaz POS SALE otomatik tetiklenir. Operatör:
///   - Müdahale Et → POS iptal + istisna seçici (tam muafiyet backend EXITED, kısmi muafiyet yeni tutar + POS retry)
///   - Yeniden Dene → POS başarısız/timeout sonrası tekrar dene
///   - Ödemeyi İptal Et → cihazdaki süren POS ödemesini keser (araç PARKED kalır)
///   - Kapat → yalnız modalı kapatır; süren POS ödemesi cihazda devam eder (iptal ETMEZ)
/// </summary>
public partial class PaymentWaitDialog : Window
{
    private readonly ApiClient _api;
    private readonly IPosTerminal _pos;
    private readonly GateContext _gate;
    private readonly NotificationService _notify;
    private readonly string _vehicleLogId;
    private readonly string _plateNumber;
    private readonly Dictionary<string, decimal> _amountsByCode;
    private readonly List<ExemptionTypeRef> _exemptionTypes;

    private decimal _amount;
    private readonly int _durationMinutes;    // Çıkış kaydında süre (dk)
    private string? _activeExemptionCode;     // Uygulanan istisna kodu (kısmi/tam muafiyet için)
    private string? _activeExemptionLabel;
    private string? _activeExemptionNote;     // Operatör istisna notu
    // Default: temassız kart. Müşteri QR isterse operatör buradan değiştirir.
    private PosPaymentMethod _activeMethod = PosPaymentMethod.Card;
    private bool _completed;
    private bool _posRunning;
    private bool _cancelledByOperator;        // operatör "Ödemeyi İptal Et"e bastı — OCE catch yanıltıcı "POS reddi" göstermesin
    private bool _lastAttemptTouchedDevice;   // son SaleAsync cihaza ulaştı mı? (POS_BUSY ise hayır)
    private CancellationTokenSource? _posCts;

    public bool PaymentCompleted { get; private set; }
    public string? ResultMessage { get; private set; }
    // Çağıranın (ANPR/manuel/retro) kayıt sonrası okuması için final durum:
    public decimal FinalAmount { get; private set; }
    public string? AppliedExemptionCode { get; private set; }
    public string? AppliedExemptionLabel { get; private set; }
    public string? AppliedExemptionNote { get; private set; }

    public PaymentWaitDialog(string vehicleLogId, string plateNumber, decimal amount,
        Dictionary<string, decimal>? amountsByCode = null, List<ExemptionTypeRef>? exemptionTypes = null,
        int durationMinutes = 0)
    {
        InitializeComponent();
        _api = App.GetService<ApiClient>();
        _pos = App.GetService<IPosTerminal>();
        _gate = App.GetService<GateContext>();
        _notify = App.GetService<NotificationService>();
        _vehicleLogId = vehicleLogId;
        _plateNumber = plateNumber ?? "";
        _amount = amount;
        _durationMinutes = durationMinutes;
        _amountsByCode = amountsByCode ?? new();
        _exemptionTypes = exemptionTypes ?? new();

        PlateText.Text = _plateNumber;
        HeaderDuration.Text = _pos.Identifier;
        UpdateAmount(amount);

        Loaded += async (_, _) => await StartPosAsync();
        // Not: Kapat yalnız modalı kapatır; süren POS ödemesi cihazda devam eder ve tamamlanırsa
        // kayıt yine yazılır. Ödemeyi durdurmak "Ödemeyi İptal Et" butonuna aittir — bu yüzden
        // pencere kapanışında cihaz ödemesi İPTAL EDİLMEZ.
    }

    private void UpdateAmount(decimal amount)
    {
        _amount = amount;
        AmountText.Text = $"₺{amount:N2}";
        AmountText.Foreground = amount <= 0
            ? (Brush)FindResource("AccentGreen")
            : new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e));
    }

    private async Task StartPosAsync()
    {
        if (_completed || _posRunning) return;
        _posRunning = true;
        _cancelledByOperator = false;
        RetryButton.Visibility = Visibility.Collapsed;
        InterveneButton.IsEnabled = true;
        CloseButton.IsEnabled = true;
        CancelPaymentButton.Visibility = Visibility.Visible;
        CancelPaymentButton.IsEnabled = true;
        WaitingPanel.Visibility = Visibility.Visible;
        Spinner.Visibility = Visibility.Visible;

        var (statusTitle, statusDetail) = _activeMethod switch
        {
            PosPaymentMethod.Qr => ("📱 QR Kod ekrana geliyor", "Müşteri kendi banka uygulamasıyla okutmalı"),
            PosPaymentMethod.Card => ("💳 Kart bekleniyor", "Kartı takın/yaklaştırın"),
            _ => ($"{_pos.Identifier}", "Cihazda kart veya QR seçimi bekleniyor..."),
        };
        StatusText.Text = statusTitle;
        StatusDetail.Text = statusDetail;

        _posCts = new CancellationTokenSource(TimeSpan.FromSeconds(_activeMethod == PosPaymentMethod.Qr ? 180 : 120));
        try
        {
            var sale = await _pos.SaleAsync(_amount, _vehicleLogId, _activeMethod, _posCts.Token);
            // "POS_BUSY" ise cihaza hiç dokunmadık (kilit alınamadı) → kesilecek aktif ödeme yok.
            _lastAttemptTouchedDevice = sale.ErrorCode != "POS_BUSY";

            if (_completed) return; // bu sırada müdahale veya kapat olduysa
            if (!sale.Approved)
            {
                ShowPosFailed(sale.ErrorMessage ?? sale.ErrorCode ?? "Banka reddetti");
                return;
            }

            // POS onayladı — LOKAL kayıt at (cloud sync gece 23:00'da push edecek)
            StatusText.Text = "Onaylandı — kayıt yapılıyor...";
            StatusDetail.Text = $"Slip: {sale.SlipNo} · Auth: {sale.AuthCode}";

            try
            {
                var branchCtx = App.GetService<BranchContext>();
                var branchId = branchCtx.CurrentBranchId
                    ?? throw new InvalidOperationException("Aktif şube yok");
                var db = App.GetService<LocalDb>();
                var nowUtc = DateTime.Now;
                var methodLbl = _activeMethod == PosPaymentMethod.Qr ? "QR" : "Kart";
                var exemptionPart = !string.IsNullOrEmpty(_activeExemptionLabel) ? $" — İstisna: {_activeExemptionLabel}" : "";
                var note = $"Manuel çıkış — POS ({methodLbl}) — Slip: {sale.SlipNo} Auth: {sale.AuthCode} {sale.CardScheme}{exemptionPart}";

                await db.UpdateVehicleLogStatusAsync(
                    _vehicleLogId, "EXITED",
                    exitTime: nowUtc, amount: sale.Amount,
                    duration: _durationMinutes > 0 ? _durationMinutes : (int?)null,
                    appendNote: note,
                    exemptionType: _activeExemptionCode, exemptionNote: _activeExemptionNote);

                await db.SavePaymentAsync(new Payment
                {
                    VehicleLogId = _vehicleLogId,
                    BranchId = branchId,
                    GateId = _gate.Id,
                    Amount = sale.Amount,
                    PaymentMethod = "TEMASSIZ_KART",
                    Status = "COMPLETED",
                    CardNumber = sale.CardLast4,
                    TransactionNumber = sale.SlipNo,
                    PaidAt = nowUtc,
                    Synced = false,
                });

                FinalAmount = sale.Amount;
                AppliedExemptionCode = _activeExemptionCode;
                AppliedExemptionLabel = _activeExemptionLabel;
                AppliedExemptionNote = _activeExemptionNote;

                Serilog.Log.Information("[PaymentWait] LOKAL ÖDEME: {p} ₺{a} slip={s} auth={au} istisna={ex}",
                    _plateNumber, sale.Amount, sale.SlipNo, sale.AuthCode, _activeExemptionCode ?? "-");
            }
            catch (Exception ex)
            {
                // POS onayladı ama lokal kayıt başarısız — KRİTİK
                Serilog.Log.Error(ex, "[PaymentWait] POS onay aldı ama lokal kayıt başarısız: slip={slip} auth={auth}",
                    sale.SlipNo, sale.AuthCode);
                _notify.Error("Ödeme kaydı başarısız", $"{_plateNumber}: POS aldı (Slip {sale.SlipNo}) ama lokal kayıt hatası — yöneticiye bildirin");
                ShowResult(success: false, "⚠ KAYIT HATASI",
                    $"POS ödeme aldı (Slip: {sale.SlipNo}, Auth: {sale.AuthCode}) ama lokal kayıt başarısız.\n\nHata: {ex.Message}\n\nSlip numarasını yöneticiye iletin — manuel mutabakatta düzeltilecek.");
                return;
            }

            var methodIcon = _activeMethod == PosPaymentMethod.Qr ? "📱" : "💳";
            var methodLabel = _activeMethod == PosPaymentMethod.Qr ? "QR Kod" : "Kart";
            var paymentDetail = _activeMethod == PosPaymentMethod.Qr
                ? $"{sale.CardScheme}"
                : $"****{sale.CardLast4} ({sale.CardScheme})";
            ShowResult(success: true, $"{methodIcon} {methodLabel} ile Ödeme Alındı",
                $"{_plateNumber} · ₺{sale.Amount:N2}\nSlip: {sale.SlipNo} · Auth: {sale.AuthCode}\n{paymentDetail}");
        }
        catch (OperationCanceledException)
        {
            // Operatör iptali (Ödemeyi İptal Et) kendi durumunu gösterir — burada "POS reddi" gösterme.
            if (_completed || _cancelledByOperator) return;
            ShowPosFailed("Zaman aşımı / iptal");
        }
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[PaymentWait] POS hatası");
            ShowPosFailed($"Hata: {ex.Message}");
        }
        finally { _posRunning = false; }
    }

    /// <summary>
    /// Cihazda DEVAM EDEN ödemeyi kes (AbortCurrentPayment) — operatör müdahalesi / metot değişimi /
    /// yeniden deneme öncesi kart ekranı temizlenmeli, yoksa yeni StartPayment "cihaz meşgul" alır.
    /// Best-effort; iptal edilmiş _posCts'e değil, kısa süreli kendi token'ına bağlıdır.
    /// </summary>
    private async Task SafeAbortDeviceAsync()
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            await _pos.AbortAsync(cts.Token);
        }
        catch (Exception ex) { Serilog.Log.Debug(ex, "[PaymentWait] POS abort best-effort hata"); }
    }

    private void ShowPosFailed(string reason)
    {
        _notify.Warning("POS reddi", $"{_plateNumber}: {reason}");
        Spinner.Visibility = Visibility.Collapsed;
        StatusText.Text = "POS REDDEDİLDİ";
        StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0xef, 0x44, 0x44));
        StatusDetail.Text = reason;
        StatusDetail.Foreground = new SolidColorBrush(Color.FromRgb(0xfc, 0xa5, 0xa5));
        RetryButton.Visibility = Visibility.Visible;
        InterveneButton.IsEnabled = true;
        CancelPaymentButton.Visibility = Visibility.Collapsed;  // aktif ödeme yok — iptal edilecek bir şey yok
    }

    private void ShowResult(bool success, string title, string detail)
    {
        if (_completed) return;
        _completed = true;

        WaitingPanel.Visibility = Visibility.Collapsed;
        ResultPanel.Visibility = Visibility.Visible;
        InterveneButton.IsEnabled = false;
        InterveneButton.Opacity = 0.4;
        RetryButton.Visibility = Visibility.Collapsed;
        CancelPaymentButton.Visibility = Visibility.Collapsed;  // ödeme tamamlandı — iptal edilemez

        var color = success
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e))
            : new SolidColorBrush(Color.FromRgb(0xef, 0x44, 0x44));
        ResultIcon.Text = success ? "✓" : "✗";
        ResultIcon.Foreground = color;
        ResultTitle.Text = title;
        ResultTitle.Foreground = color;
        ResultDetail.Text = detail;

        PaymentCompleted = success;
        ResultMessage = $"{title} — {detail}";

        var auto = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2500) };
        // Not: pencere ANPR akışında Show() ile (non-modal) açılıyor; DialogResult yalnızca ShowDialog'da
        // geçerli olup aksi halde InvalidOperationException atar. Çağıranlar sonucu PaymentCompleted'dan
        // okuduğundan her iki modda da güvenli olan Close() kullanılır.
        auto.Tick += (_, _) => { auto.Stop(); if (IsLoaded) Close(); };
        auto.Start();
    }

    private async void Retry_Click(object sender, RoutedEventArgs e)
    {
        if (_completed || _posRunning) return;
        StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0x93, 0xc5, 0xfd));
        StatusDetail.Foreground = (Brush)FindResource("TextSecondary");
        // Önceki deneme cihaza ulaştıysa (zaman aşımı vb.) cihaz hâlâ kart bekliyor olabilir — önce kes.
        if (_lastAttemptTouchedDevice) await SafeAbortDeviceAsync();
        await StartPosAsync();
    }

    private async void Intervene_Click(object sender, RoutedEventArgs e)
    {
        if (_completed) return;

        // Aktif POS varsa iptal et — operatör müdahale ediyor. CİHAZDAKİ süren ödemeyi de kes:
        // tam muafiyette (₺0) ödeme tamamen kalkar; indirimde aşağıda güncel tutarla yeniden gönderilir.
        if (_posRunning)
        {
            _posCts?.Cancel();
            StatusDetail.Text = "POS iptal ediliyor, istisna seçimi açılıyor...";
            await SafeAbortDeviceAsync();
        }

        InterveneButton.IsEnabled = false;

        try
        {
            var dlg = new ExceptionPickerDialog(_plateNumber, _amount, _amountsByCode, _exemptionTypes) { Owner = this };
            var ok = dlg.ShowDialog();

            if (ok != true || !dlg.Applied || dlg.SelectedCode is null)
            {
                // Vazgeçti / istisna iptal — POS'u yeniden tetikle (mevcut tutarla)
                _activeExemptionCode = null;
                _activeExemptionLabel = null;
                _activeExemptionNote = null;
                ExemptionBadge.Visibility = Visibility.Collapsed;
                await StartPosAsync();
                return;
            }

            // Tam muafiyet → LOKAL EXITED + FREE Payment (local-first; backend ApplyExemption kullanılmaz)
            if (dlg.NewStatus == "EXITED" || dlg.NewAmount <= 0)
            {
                try
                {
                    var branchCtx = App.GetService<BranchContext>();
                    var branchId = branchCtx.CurrentBranchId ?? throw new InvalidOperationException("Aktif şube yok");
                    var db = App.GetService<LocalDb>();
                    var now = DateTime.Now;
                    var note = $"İstisna (tam muafiyet): {dlg.ExemptionLabel}";
                    await db.UpdateVehicleLogStatusAsync(
                        _vehicleLogId, "EXITED",
                        exitTime: now, amount: 0,
                        duration: _durationMinutes > 0 ? _durationMinutes : (int?)null,
                        appendNote: note, exemptionType: dlg.SelectedCode, exemptionNote: dlg.Note);
                    await db.SavePaymentAsync(new Payment
                    {
                        VehicleLogId = _vehicleLogId, BranchId = branchId, GateId = _gate.Id,
                        Amount = 0, PaymentMethod = "FREE", Status = "COMPLETED", PaidAt = now, Synced = false,
                    });
                    FinalAmount = 0;
                    AppliedExemptionCode = dlg.SelectedCode;
                    AppliedExemptionLabel = dlg.ExemptionLabel;
                    AppliedExemptionNote = dlg.Note;
                    Serilog.Log.Information("[PaymentWait] LOKAL İSTİSNA (tam muafiyet): {p} — {l}", _plateNumber, dlg.ExemptionLabel);
                    ShowResult(success: true, "✓ İstisna Uygulandı",
                        $"{_plateNumber} · {dlg.ExemptionLabel ?? "Muafiyet"} — ücretsiz çıkış");
                }
                catch (Exception ex)
                {
                    Serilog.Log.Error(ex, "[PaymentWait] Tam muafiyet kaydı başarısız");
                    ShowResult(success: false, "⚠ KAYIT HATASI", $"İstisna kaydı başarısız: {ex.Message}");
                }
                return;
            }

            // Kısmi muafiyet → indirimli tutarla POS tekrar tetikle (validator devreye sokmadan)
            _activeExemptionCode = dlg.SelectedCode;
            _activeExemptionLabel = dlg.ExemptionLabel;
            _activeExemptionNote = dlg.Note;
            UpdateAmount(dlg.NewAmount);
            ExemptionBadge.Text = $"⚖ {dlg.ExemptionLabel} indirimi uygulandı";
            ExemptionBadge.Visibility = Visibility.Visible;
            await StartPosAsync();
        }
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[PaymentWait] Intervene_Click hatası");
            StatusText.Text = "Hata: " + ex.Message;
            InterveneButton.IsEnabled = true;
        }
    }

    private void Close_Click(object sender, RoutedEventArgs e)
    {
        // Yalnız modalı kapat — süren POS ödemesini İPTAL ETME. Ödeme cihazda devam eder; tamamlanırsa
        // kayıt arka planda yazılır. Ödemeyi durdurmak için "Ödemeyi İptal Et" kullanılır.
        // DialogResult kullanma (Show() ile açıldığında atar) — sonuç PaymentCompleted'dan okunuyor.
        Close();
    }

    /// <summary>
    /// Operatör ödemeyi iptal etti — cihazdaki süren POS ödemesini keser (kart ekranı kapanır).
    /// Modal AÇIK kalır; "iptal edildi" durumu gösterilir, operatör "Yeniden Dene" ile yeniden başlatabilir
    /// veya "Kapat" ile çıkar. Araç statüsü değişmez (PARKED kalır).
    /// </summary>
    private async void CancelPayment_Click(object sender, RoutedEventArgs e)
    {
        if (_completed) return;
        _cancelledByOperator = true;             // OCE catch yanıltıcı "POS reddi" göstermesin
        _posCts?.Cancel();                       // lokal bekleyişi iptal et
        CancelPaymentButton.IsEnabled = false;
        StatusDetail.Text = "Ödeme iptal ediliyor — cihaz temizleniyor...";
        await SafeAbortDeviceAsync();            // CİHAZDAKİ süren ödemeyi kes (kart ekranı kapansın)
        if (_completed) return;                  // iptal beklenirken ödeme onaylanmış olabilir
        _posRunning = false;
        Spinner.Visibility = Visibility.Collapsed;
        StatusText.Text = "ÖDEME İPTAL EDİLDİ";
        StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0xf5, 0x9e, 0x0b));
        StatusDetail.Text = "POS ödemesi kaldırıldı. Yeniden başlatmak için 'Yeniden Dene'.";
        StatusDetail.Foreground = (Brush)FindResource("TextSecondary");
        RetryButton.Visibility = Visibility.Visible;
        CancelPaymentButton.Visibility = Visibility.Collapsed;  // iptal edildi — "Yeniden Dene" ile yeniden görünür
        InterveneButton.IsEnabled = true;
        Serilog.Log.Information("[PaymentWait] Operatör POS ödemesini iptal etti: {p}", _plateNumber);
    }
}
