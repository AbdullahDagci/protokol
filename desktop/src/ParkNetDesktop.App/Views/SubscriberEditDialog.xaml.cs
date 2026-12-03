using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

/// <summary>
/// Tahsilatsız abone düzenleme — yalnız kimlik (plaka/ad/telefon/araç/personel) ve fatura bilgileri.
/// Bitiş tarihi (ValidUntil) ve tarife BU DİYALOGDAN DEĞİŞMEZ; mevcut değerler Result'ta korunur ve
/// salt-okunur gösterilir. Süre/tarife değişimi 'Yenile' (POS tahsilatlı) akışına aittir.
/// </summary>
public partial class SubscriberEditDialog : Window
{
    /// <summary>Kaydet sonrası dolu (DialogResult==true ise geçerli).</summary>
    public SubscriberLocal Result { get; private set; }

    public SubscriberEditDialog(SubscriberLocal? existing = null)
    {
        InitializeComponent();

        // ValidUntil / StartDate / Tarife alanlarını OLDUĞU GİBİ taşı (bu diyalogda değişmez).
        Result = existing is null
            ? new SubscriberLocal()
            : new SubscriberLocal
            {
                Id = existing.Id,
                PlateNumber = existing.PlateNumber,
                Name = existing.Name,
                Phone = existing.Phone,
                ValidUntil = existing.ValidUntil,
                StartDate = existing.StartDate,
                IsStaff = existing.IsStaff,
                IsActive = existing.IsActive,
                TariffId = existing.TariffId,
                TariffName = existing.TariffName,
                TariffType = existing.TariffType,
                VehicleType = existing.VehicleType,
                InvoiceType = existing.InvoiceType,
                TcNo = existing.TcNo,
                CompanyName = existing.CompanyName,
                TaxNo = existing.TaxNo,
                TaxOffice = existing.TaxOffice,
                CompanyAddress = existing.CompanyAddress,
            };

        HeaderText.Text = existing is null ? "Abone Ekle (kimlik)" : "Abone Düzenle";
        PlateBox.Text = Result.PlateNumber;
        NameBox.Text = Result.Name;
        PhoneBox.Text = Result.Phone ?? "";
        StaffCheck.IsChecked = Result.IsStaff;
        SelectVehicleType(Result.VehicleType);

        if (string.Equals(Result.InvoiceType, "KURUMSAL", StringComparison.OrdinalIgnoreCase))
            InvoiceKurumsal.IsChecked = true;
        else
            InvoiceBireysel.IsChecked = true;
        TcNoBox.Text = Result.TcNo ?? "";
        CompanyNameBox.Text = Result.CompanyName ?? "";
        TaxNoBox.Text = Result.TaxNo ?? "";
        TaxOfficeBox.Text = Result.TaxOffice ?? "";
        CompanyAddressBox.Text = Result.CompanyAddress ?? "";

        var plan = string.IsNullOrEmpty(Result.TariffName) ? "—" : Result.TariffName;
        var end = Result.ValidUntil is { } d ? d.ToString("dd.MM.yyyy") : "—";
        InfoText.Text = $"Plan: {plan}   ·   Bitiş: {end}   (değiştirmek için 'Yenile')";

        Loaded += (_, _) => PlateBox.Focus();
    }

    private void SelectVehicleType(string type)
    {
        foreach (var it in VehicleTypeBox.Items)
            if (it is ComboBoxItem ci && (ci.Tag as string) == type) { VehicleTypeBox.SelectedItem = ci; return; }
    }

    private void InvoiceType_Changed(object sender, RoutedEventArgs e)
    {
        // RadioButton IsChecked="True" + Checked, InitializeComponent SIRASINDA tetiklenir; o anda InvoiceKurumsal/
        // panel alanları henüz null. İlk erişimden ÖNCE guard şart (yoksa NRE → diyalog hiç açılmaz).
        if (InvoiceKurumsal is null || BireyselPanel is null || KurumsalPanel is null) return;
        bool kurumsal = InvoiceKurumsal.IsChecked == true;
        KurumsalPanel.Visibility = kurumsal ? Visibility.Visible : Visibility.Collapsed;
        BireyselPanel.Visibility = kurumsal ? Visibility.Collapsed : Visibility.Visible;
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        var plate = Regex.Replace(PlateBox.Text ?? "", "[^A-Za-z0-9]", "").ToUpperInvariant();
        if (plate.Length < 5) { ShowError("Geçerli bir plaka girin (en az 5 karakter)"); return; }
        var name = (NameBox.Text ?? "").Trim();
        if (name.Length == 0) { ShowError("Ad soyad zorunludur."); return; }
        bool kurumsal = InvoiceKurumsal.IsChecked == true;
        if (kurumsal && string.IsNullOrWhiteSpace(CompanyNameBox.Text)) { ShowError("Kurumsal fatura için firma adı zorunludur."); return; }

        Result.PlateNumber = plate;
        Result.Name = name;
        Result.Phone = string.IsNullOrWhiteSpace(PhoneBox.Text) ? null : PhoneBox.Text.Trim();
        Result.IsStaff = StaffCheck.IsChecked == true;
        Result.VehicleType = (VehicleTypeBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "BINEK";
        Result.InvoiceType = kurumsal ? "KURUMSAL" : "BIREYSEL";
        Result.TcNo = string.IsNullOrWhiteSpace(TcNoBox.Text) ? null : TcNoBox.Text.Trim();
        Result.CompanyName = kurumsal && !string.IsNullOrWhiteSpace(CompanyNameBox.Text) ? CompanyNameBox.Text.Trim() : null;
        Result.TaxNo = kurumsal && !string.IsNullOrWhiteSpace(TaxNoBox.Text) ? TaxNoBox.Text.Trim() : null;
        Result.TaxOffice = kurumsal && !string.IsNullOrWhiteSpace(TaxOfficeBox.Text) ? TaxOfficeBox.Text.Trim() : null;
        Result.CompanyAddress = kurumsal && !string.IsNullOrWhiteSpace(CompanyAddressBox.Text) ? CompanyAddressBox.Text.Trim() : null;
        DialogResult = true;
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void ShowError(string msg)
    {
        ErrorText.Text = msg;
        ErrorText.Visibility = Visibility.Visible;
    }
}
