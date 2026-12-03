using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;
using ParkNetDesktop.Services.Pos;

namespace ParkNetDesktop.Views;

/// <summary>
/// Abone kayıt / yenileme / tarife değişikliği — POS tahsilatlı. Plan seçilince tutar (personel %25 indirim dahil)
/// ve bitiş tarihi otomatik hesaplanır, tutar elle düzeltilebilir. "POS ile Tahsil Et": cihazdan ödeme alınır,
/// onaylanınca local-first kayıt (subscribers_local + subscription_events_local) yazılır ve ANINDA merkeze
/// iletilir (başarısızsa synced=0 → 23:00 toplu push). Bitiş tarihi/tarife yalnız bu akıştan değişir.
/// </summary>
public partial class SubscriptionRegisterDialog : Window
{
    private readonly IPosTerminal _pos;
    private readonly LocalDb _db;
    private readonly SyncService _sync;
    private readonly NotificationService _notify;
    private readonly string _branchId;
    private readonly string _mode;                 // "NEW" | "RENEW"
    private readonly SubscriberLocal? _existing;   // yenileme/tarife değişikliği için
    private readonly string _eventId = Guid.NewGuid().ToString();   // POS referansı + event id (idempotency)
    private readonly string _subId;
    private readonly List<SubscriptionTariff> _allTariffs;   // tam liste — araç tipine göre filtrelenir
    private bool _ready;
    private bool _busy;
    private bool _lastTouchedDevice;
    private bool _cancelledByOperator;                       // POS beklerken "Ödemeyi İptal Et" basıldı
    private CancellationTokenSource? _posCts;                // süren SaleAsync'i iptal için
    private DateTime _computedEnd;

    /// <summary>Kaydedildiyse (DialogResult==true) dolu — listeyi yenilemek için.</summary>
    public SubscriberLocal? Result { get; private set; }

    public SubscriptionRegisterDialog(string mode, SubscriberLocal? existing, List<SubscriptionTariff> tariffs, string branchId)
    {
        InitializeComponent();
        _pos = App.GetService<IPosTerminal>();
        _db = App.GetService<LocalDb>();
        _sync = App.GetService<SyncService>();
        _notify = App.GetService<NotificationService>();
        _branchId = branchId;
        _mode = mode;
        _existing = existing;
        _subId = existing?.Id ?? Guid.NewGuid().ToString();

        _allTariffs = tariffs;
        TariffBox.ItemsSource = tariffs;   // Loaded'da araç tipine göre filtrelenecek
        if (tariffs.Count == 0)
        {
            // Katalog boş (backend deploy yok ya da abonelik tarifesi tanımsız) → plan gizle, süre+tutar elle.
            NoTariffHint.Visibility = Visibility.Visible;
            PlanPanel.Visibility = Visibility.Collapsed;
        }

        bool renew = mode == "RENEW" && existing is not null;
        HeaderText.Text = renew ? "Abonelik Yenile / Tarife Değiştir" : "Yeni Abone";

        // Başlangıç: yeni → bugün; yenileme → süresi geçmişse bugün, aktifse mevcut bitişten devam
        DateTime start = DateTime.Today;
        if (renew)
        {
            var vu = existing!.ValidUntil;
            start = (vu is { } d && d > DateTime.Now) ? d.Date : DateTime.Today;

            PlateBox.Text = existing.PlateNumber;
            PlateBox.IsReadOnly = true;
            PlateBox.Opacity = 0.7;
            NameBox.Text = existing.Name;
            PhoneBox.Text = existing.Phone ?? "";
            StaffCheck.IsChecked = existing.IsStaff;
            SelectVehicleType(existing.VehicleType);
            SetInvoice(existing.InvoiceType, existing.TcNo, existing.CompanyName, existing.TaxNo, existing.TaxOffice, existing.CompanyAddress);
            // Mevcut tarifeyi önseç; yoksa (bulut abonesi / katalog boş) bilinen süreyi seç
            var cur = tariffs.FirstOrDefault(t => t.Id == existing.TariffId);
            if (cur is not null) TariffBox.SelectedItem = cur;
            else if (!string.IsNullOrEmpty(existing.TariffType)) SelectPeriod(existing.TariffType!);
            CollectButton.Content = "💳 POS ile Tahsil Et ve Yenile";
        }

        StartDate.SelectedDate = start;

        Loaded += (_, _) => { _ready = true; RefilterTariffs(); PlateBox.Focus(); };
    }

    /// <summary>Araç tipi değişince plan listesini o tipe (ve tüm-tipler/null) göre süzer; seçimi korur.</summary>
    private void VehicleType_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_ready) return;
        RefilterTariffs();
    }

    private void RefilterTariffs()
    {
        if (_allTariffs is null || _allTariffs.Count == 0) { Recompute(); return; }
        var vt = VehicleType;
        var filtered = _allTariffs
            .Where(t => string.IsNullOrEmpty(t.VehicleType) || string.Equals(t.VehicleType, vt, StringComparison.OrdinalIgnoreCase))
            .ToList();
        var prevId = SelectedTariff?.Id;
        TariffBox.ItemsSource = filtered;
        if (prevId is not null)
        {
            var match = filtered.FirstOrDefault(t => t.Id == prevId);
            if (match is not null) TariffBox.SelectedItem = match;
        }
        Recompute();
    }

    private void SelectVehicleType(string type)
    {
        foreach (var it in VehicleTypeBox.Items)
            if (it is ComboBoxItem ci && (ci.Tag as string) == type) { VehicleTypeBox.SelectedItem = ci; return; }
    }

    private string VehicleType => (VehicleTypeBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "BINEK";

    private void SetInvoice(string invoiceType, string? tc, string? company, string? taxNo, string? taxOffice, string? address)
    {
        if (string.Equals(invoiceType, "KURUMSAL", StringComparison.OrdinalIgnoreCase))
            InvoiceKurumsal.IsChecked = true;
        else
            InvoiceBireysel.IsChecked = true;
        TcNoBox.Text = tc ?? "";
        CompanyNameBox.Text = company ?? "";
        TaxNoBox.Text = taxNo ?? "";
        TaxOfficeBox.Text = taxOffice ?? "";
        CompanyAddressBox.Text = address ?? "";
    }

    private SubscriptionTariff? SelectedTariff => TariffBox.SelectedItem as SubscriptionTariff;

    private string SelectedPeriodType => (PeriodBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "MONTHLY";

    /// <summary>Operatörün girdiği dönem adedi (ay/yıl…). Geçersiz/boşsa 1, [1..60] aralığına kısılır.</summary>
    private int Quantity =>
        int.TryParse((QuantityBox.Text ?? "").Trim(), out var q) && q >= 1 ? Math.Min(q, 60) : 1;

    private void SelectPeriod(string type)
    {
        foreach (var it in PeriodBox.Items)
            if (it is ComboBoxItem ci && string.Equals(ci.Tag as string, type, StringComparison.OrdinalIgnoreCase))
            { if (!ReferenceEquals(PeriodBox.SelectedItem, ci)) PeriodBox.SelectedItem = ci; return; }
    }

    /// <summary>Başlangıç + (adet × dönem) → bitiş tarihi. Örn. MONTHLY, qty=3 → +3 ay.</summary>
    private static DateTime ComputeEndFor(string? type, DateTime start, int qty) => type?.ToUpperInvariant() switch
    {
        "YEARLY" => start.AddYears(qty),
        "WEEKLY" => start.AddDays(7 * qty),
        "DAILY"  => start.AddDays(qty),
        _        => start.AddMonths(qty),   // MONTHLY (varsayılan)
    };

    private void InvoiceType_Changed(object sender, RoutedEventArgs e)
    {
        // RadioButton IsChecked="True" + Checked, InitializeComponent SIRASINDA tetiklenir; o anda InvoiceKurumsal/
        // panel alanları henüz null. İlk erişimden ÖNCE guard şart (yoksa NRE → diyalog hiç açılmaz).
        if (InvoiceKurumsal is null || BireyselPanel is null || KurumsalPanel is null) return;
        bool kurumsal = InvoiceKurumsal.IsChecked == true;
        KurumsalPanel.Visibility = kurumsal ? Visibility.Visible : Visibility.Collapsed;
        BireyselPanel.Visibility = kurumsal ? Visibility.Collapsed : Visibility.Visible;
    }

    private void Recompute_Changed(object sender, RoutedEventArgs e) => Recompute();

    private void Recompute()
    {
        if (!_ready) return;
        var start = StartDate.SelectedDate ?? DateTime.Today;
        var tariff = SelectedTariff;
        var qty = Quantity;

        string periodType;
        if (tariff is not null)
        {
            // Plan seçili: BİRİM tarifeden gelir (ay/yıl…), adet o birimde. Tutar = birim fiyat × adet (personel ×0.75).
            // (Plan listesi zaten araç tipine göre filtreli — plan araç tipini değiştirmez, döngü olmaz.)
            periodType = tariff.Type;
            PeriodUnitText.Text = UnitLabel(tariff);
            PeriodUnitText.Visibility = Visibility.Visible;
            PeriodBox.Visibility = Visibility.Collapsed;
            var price = StaffCheck.IsChecked == true ? tariff.Price * 0.75m : tariff.Price;
            AmountBox.Text = (price * qty).ToString("N2", CultureInfo.CurrentCulture);
        }
        else
        {
            // Plan yok (katalog boş): operatör birimi seçer + tutarı elle girer (adet yalnız bitiş tarihini etkiler).
            PeriodUnitText.Visibility = Visibility.Collapsed;
            PeriodBox.Visibility = Visibility.Visible;
            PeriodBox.IsEnabled = true;
            periodType = SelectedPeriodType;
        }

        _computedEnd = ComputeEndFor(periodType, start, qty);
        EndText.Text = _computedEnd.ToString("dd.MM.yyyy");
    }

    /// <summary>Tarifenin süre birimi etiketi: backend `unit` ("ay"/"yıl"/"gün") varsa onu, yoksa Type'tan türetir.</summary>
    private static string UnitLabel(SubscriptionTariff t)
    {
        if (!string.IsNullOrWhiteSpace(t.Unit)) return t.Unit!.Trim();
        return t.Type?.ToUpperInvariant() switch { "YEARLY" => "yıl", "WEEKLY" => "hafta", "DAILY" => "gün", _ => "ay" };
    }

    private static bool TryParseAmount(string? text, out decimal amount)
    {
        text = (text ?? "").Trim();
        return decimal.TryParse(text, NumberStyles.Any, CultureInfo.CurrentCulture, out amount)
            || decimal.TryParse(text, NumberStyles.Any, CultureInfo.InvariantCulture, out amount);
    }

    private async void Collect_Click(object sender, RoutedEventArgs e)
    {
        if (_busy) return;
        HideError();

        var plate = Regex.Replace(PlateBox.Text ?? "", "[^A-Za-z0-9]", "").ToUpperInvariant();
        if (plate.Length < 5) { ShowError("Geçerli bir plaka girin (en az 5 karakter)."); return; }
        var name = (NameBox.Text ?? "").Trim();
        if (name.Length == 0) { ShowError("Ad soyad zorunludur."); return; }
        if (!TryParseAmount(AmountBox.Text, out var amount) || amount <= 0) { ShowError("Geçerli bir tutar girin."); return; }
        if (InvoiceKurumsal.IsChecked == true && string.IsNullOrWhiteSpace(CompanyNameBox.Text))
        { ShowError("Kurumsal fatura için firma adı zorunludur."); return; }

        _busy = true;
        SetInputsEnabled(false);
        StatusPanel.Visibility = Visibility.Visible;
        StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0x93, 0xc5, 0xfd));
        StatusText.Text = $"💳 Kart bekleniyor — {_pos.Identifier}";
        StatusDetail.Text = $"₺{amount:N2} · Kartı takın/yaklaştırın";
        AbortButton.Visibility = Visibility.Visible;   // POS bekliyor → "Ödemeyi İptal Et" görünür
        AbortButton.IsEnabled = true;

        try
        {
            // Önceki deneme cihaza ulaştıysa kart ekranı hâlâ açık olabilir — yeni SALE öncesi kes.
            if (_lastTouchedDevice)
            {
                try { using var acts = new CancellationTokenSource(TimeSpan.FromSeconds(8)); await _pos.AbortAsync(acts.Token); } catch { }
            }

            _cancelledByOperator = false;
            _posCts = new CancellationTokenSource(TimeSpan.FromSeconds(120));
            var sale = await _pos.SaleAsync(amount, _eventId, PosPaymentMethod.Card, _posCts.Token);
            AbortButton.Visibility = Visibility.Collapsed;   // yanıt geldi → iptal edilemez
            _lastTouchedDevice = sale.ErrorCode != "POS_BUSY";

            if (!sale.Approved)
            {
                StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0xef, 0x44, 0x44));
                StatusText.Text = "POS REDDEDİLDİ";
                StatusDetail.Text = sale.ErrorMessage ?? sale.ErrorCode ?? "Banka reddetti";
                _notify.Warning("POS reddi", $"{plate}: {sale.ErrorMessage ?? sale.ErrorCode ?? "reddedildi"}");
                CollectButton.Content = "🔄 Tekrar Dene";
                SetInputsEnabled(true);
                _busy = false;
                return;
            }

            StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0x22, 0xc5, 0x5e));
            StatusText.Text = "Onaylandı — kayıt yapılıyor...";
            StatusDetail.Text = $"Slip: {sale.SlipNo} · Auth: {sale.AuthCode}";

            // POS parayı ALDI — kayıt kendi try'ında: başarısızsa operatöre slip'i bildir ve çift tahsilatı engelle.
            try
            {
                await PersistAsync(plate, name, sale);
            }
            catch (Exception ex)
            {
                Serilog.Log.Error(ex, "[AboneKayıt] POS onay aldı ama kayıt başarısız: slip={slip} auth={auth}", sale.SlipNo, sale.AuthCode);
                _notify.Error("Kayıt hatası", $"{plate}: POS ödemeyi aldı (Slip {sale.SlipNo}) ama kayıt başarısız — yöneticiye bildirin.");
                StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0xef, 0x44, 0x44));
                StatusText.Text = "⚠ KAYIT HATASI";
                StatusDetail.Text = $"POS ödemeyi aldı (Slip: {sale.SlipNo}, Auth: {sale.AuthCode}) ama kayıt başarısız.\nSlip numarasını yöneticiye iletin — manuel mutabakatta düzeltilecek.";
                SetInputsEnabled(false);   // para alındı → tekrar tahsil ETME (çift ödeme önle)
                CollectButton.IsEnabled = false;
                return;
            }

            StatusText.Text = "✓ Abonelik kaydedildi";
            StatusDetail.Text = $"{plate} · {EndText.Text} tarihine kadar · ₺{sale.Amount:N2}";

            Result = BuildSubscriber(plate, name);   // listeyi yenilemek için
            DialogResult = true;
        }
        catch (OperationCanceledException)
        {
            AbortButton.Visibility = Visibility.Collapsed;
            StatusText.Foreground = new SolidColorBrush(Color.FromRgb(0xf5, 0x9e, 0x0b));
            StatusText.Text = _cancelledByOperator ? "ÖDEME İPTAL EDİLDİ" : "Zaman aşımı / iptal";
            StatusDetail.Text = _cancelledByOperator
                ? "Cihazdaki ödeme kaldırıldı. 'Tekrar Dene' ile yeniden başlatabilirsiniz."
                : "Tekrar deneyebilirsiniz.";
            CollectButton.Content = "🔄 Tekrar Dene";
            SetInputsEnabled(true);
            _busy = false;
        }
        catch (Exception ex)
        {
            AbortButton.Visibility = Visibility.Collapsed;
            Serilog.Log.Error(ex, "[AboneKayıt] Hata");
            ShowError($"Hata: {ex.Message}");
            SetInputsEnabled(true);
            _busy = false;
        }
    }

    /// <summary>POS beklerken operatör "Ödemeyi İptal Et" — süren SALE'i iptal eder + cihazdaki kart ekranını kapatır.
    /// Diyalog AÇIK kalır; SaleAsync OCE fırlatınca form geri açılır, operatör 'Tekrar Dene' ya da 'İptal' yapabilir.</summary>
    private async void CancelPayment_Click(object sender, RoutedEventArgs e)
    {
        if (!_busy) return;
        _cancelledByOperator = true;
        _lastTouchedDevice = true;       // cihaz kart bekliyordu → retry öncesi temizlensin
        _posCts?.Cancel();               // SaleAsync OCE fırlatır → catch form'u geri açar
        AbortButton.IsEnabled = false;
        StatusDetail.Text = "Ödeme iptal ediliyor — cihaz temizleniyor...";
        try { using var c = new CancellationTokenSource(TimeSpan.FromSeconds(8)); await _pos.AbortAsync(c.Token); } catch { }
    }

    /// <summary>POS onayı sonrası local-first kayıt: abone state + finansal event ATOMİK + anında push.</summary>
    private async Task PersistAsync(string plate, string name, PosSaleResult sale)
    {
        var start = (StartDate.SelectedDate ?? DateTime.Today);
        var sub = BuildSubscriber(plate, name);

        var kind = _mode == "NEW"
            ? "NEW"
            : (SelectedTariff?.Id is { } tid && _existing?.TariffId is { } oldTid && tid != oldTid ? "TARIFF_CHANGE" : "RENEW");

        var ev = new SubscriptionEventLocal
        {
            Id = _eventId,
            SubscriberId = _subId,
            PlateNumber = plate,
            BranchId = _branchId,
            Kind = kind,
            TariffId = SelectedTariff?.Id,
            TariffName = SelectedTariff?.Name,
            Amount = sale.Amount,
            PaymentMethod = "TEMASSIZ_KART",
            // POS slip yoksa event id'ye düş — idempotency anahtarı asla boş kalmasın (ödeme kaydı kaybolmaz).
            TransactionId = !string.IsNullOrEmpty(sale.SlipNo) ? sale.SlipNo : _eventId,
            CardLast4 = sale.CardLast4,
            PaidAt = DateTime.Now,
            StartDate = start,
            NewValidUntil = _computedEnd,
        };

        // Event (para kanıtı) + abone state TEK transaction'da — yarı-yazım yok.
        await _db.SaveSubscriptionPaidAsync(sub, ev);

        Serilog.Log.Information("[AboneKayıt] {kind} {plate} ₺{amt} slip={slip} bitiş={end}", kind, plate, sale.Amount, sale.SlipNo, _computedEnd.ToString("yyyy-MM-dd"));

        // ANINDA merkeze ilet (başarısızsa synced=0 → 23:00 fallback). Diyaloğu bekletmeden.
        _ = FlushAndNotifyAsync(plate);
    }

    private SubscriberLocal BuildSubscriber(string plate, string name)
    {
        var start = (StartDate.SelectedDate ?? DateTime.Today);
        var kurumsal = InvoiceKurumsal.IsChecked == true;
        return new SubscriberLocal
        {
            Id = _subId,
            PlateNumber = plate,
            Name = name,
            Phone = string.IsNullOrWhiteSpace(PhoneBox.Text) ? null : PhoneBox.Text.Trim(),
            ValidUntil = _computedEnd,
            StartDate = start,
            IsStaff = StaffCheck.IsChecked == true,
            IsActive = true,
            TariffId = SelectedTariff?.Id,
            TariffName = SelectedTariff?.Name,
            TariffType = SelectedTariff?.Type,
            VehicleType = VehicleType,
            InvoiceType = kurumsal ? "KURUMSAL" : "BIREYSEL",
            TcNo = string.IsNullOrWhiteSpace(TcNoBox.Text) ? null : TcNoBox.Text.Trim(),
            CompanyName = kurumsal && !string.IsNullOrWhiteSpace(CompanyNameBox.Text) ? CompanyNameBox.Text.Trim() : null,
            TaxNo = kurumsal && !string.IsNullOrWhiteSpace(TaxNoBox.Text) ? TaxNoBox.Text.Trim() : null,
            TaxOffice = kurumsal && !string.IsNullOrWhiteSpace(TaxOfficeBox.Text) ? TaxOfficeBox.Text.Trim() : null,
            CompanyAddress = kurumsal && !string.IsNullOrWhiteSpace(CompanyAddressBox.Text) ? CompanyAddressBox.Text.Trim() : null,
        };
    }

    private async Task FlushAndNotifyAsync(string plate)
    {
        try
        {
            var ok = await _sync.FlushSubscribersNowAsync();
            if (ok) _notify.Info("Merkeze iletildi", $"{plate} aboneliği anında merkeze gönderildi.");
            else _notify.Warning("Merkeze iletilemedi", $"{plate}: internet yok/başarısız — 23:00 toplu gönderimde iletilecek.");
        }
        catch (Exception ex)
        {
            _notify.Warning("Merkez iletimi", $"{plate}: {ex.Message} — 23:00 fallback ile gönderilecek.");
        }
    }

    private void SetInputsEnabled(bool on)
    {
        PlateBox.IsEnabled = on && _mode == "NEW";
        NameBox.IsEnabled = on; PhoneBox.IsEnabled = on; VehicleTypeBox.IsEnabled = on;
        TariffBox.IsEnabled = on; PeriodBox.IsEnabled = on && SelectedTariff is null; QuantityBox.IsEnabled = on;
        StaffCheck.IsEnabled = on; StartDate.IsEnabled = on; AmountBox.IsEnabled = on;
        InvoiceBireysel.IsEnabled = on; InvoiceKurumsal.IsEnabled = on;
        TcNoBox.IsEnabled = on; CompanyNameBox.IsEnabled = on; TaxNoBox.IsEnabled = on; TaxOfficeBox.IsEnabled = on; CompanyAddressBox.IsEnabled = on;
        CollectButton.IsEnabled = on;
    }

    private void ShowError(string msg) { ErrorText.Text = msg; ErrorText.Visibility = Visibility.Visible; }
    private void HideError() => ErrorText.Visibility = Visibility.Collapsed;

    private void Cancel_Click(object sender, RoutedEventArgs e)
    {
        // Süren POS ödemesi varsa iptal et (SaleAsync OCE alır, yanıltıcı "POS reddi" göstermez).
        _cancelledByOperator = true;
        _posCts?.Cancel();
        // Diyalog kapanırken cihazda süren ödeme varsa kes (best-effort).
        if (_busy || _lastTouchedDevice)
            _ = Task.Run(async () => { try { using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(6)); await _pos.AbortAsync(cts.Token); } catch { } });
        DialogResult = false;
    }
}
