using System.Windows;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class BranchEditDialog : Window
{
    private readonly LocalDb _db;
    private readonly SyncService _sync;
    private readonly ApiClient _api;
    private readonly BranchOption? _existing;

    public BranchOption? Saved { get; private set; }

    public BranchEditDialog(BranchOption? existing)
    {
        // Şube yönetimi yalnız ADMIN'e açık — başka yerden açılmaya çalışılırsa da engelle.
        if (App.GetService<AuthService>().CurrentUser?.IsAdmin != true)
            throw new UnauthorizedAccessException("Şube yönetimi yalnızca Admin kullanıcılarına açıktır.");
        InitializeComponent();
        _db = App.GetService<LocalDb>();
        _sync = App.GetService<SyncService>();
        _api = App.GetService<ApiClient>();
        _existing = existing;

        if (existing is not null)
        {
            HeaderTitle.Text = "Şube Düzenle";
            NameBox.Text = existing.Name;
            ExistingIdPanel.Visibility = Visibility.Visible;
            ExistingIdText.Text = existing.Id;
            // Mevcut şubenin diğer alanları — LocalDb'den yüklenecek
            _ = LoadExistingDetailsAsync();
        }
        // Offline uyarısını kaldırdık — şube CRUD artık tamamen lokal
    }

    private async Task LoadExistingDetailsAsync()
    {
        var branches = await _db.GetBranchesAsync();
        var match = branches.FirstOrDefault(b => b.Id == _existing!.Id);
        if (match is null) return;
        AddressBox.Text = match.Address ?? "";
        CityBox.Text = match.City ?? "Erzurum";
        DistrictBox.Text = match.District ?? "";
        CapacityBox.Text = match.Capacity?.ToString() ?? "";
    }

    private async void Save_Click(object sender, RoutedEventArgs e)
    {
        var name = NameBox.Text.Trim();
        if (name.Length < 2) { ShowError("Şube adı en az 2 karakter olmalı"); return; }

        var address = AddressBox.Text.Trim();
        var city = string.IsNullOrEmpty(CityBox.Text.Trim()) ? "Erzurum" : CityBox.Text.Trim();
        var district = DistrictBox.Text.Trim();
        int? capacity = null;
        if (!string.IsNullOrEmpty(CapacityBox.Text))
        {
            if (!int.TryParse(CapacityBox.Text.Trim(), out var c) || c < 1)
            { ShowError("Kapasite pozitif tam sayı olmalı"); return; }
            capacity = c;
        }

        SaveButton.IsEnabled = false;
        try
        {
            // YENİ ya da DÜZENLE — her ikisi de LocalDb master kaynak
            var id = _existing?.Id ?? Guid.NewGuid().ToString();
            await _db.UpsertBranchAsync(new LocalBranch
            {
                Id = id,
                Name = name,
                Address = string.IsNullOrEmpty(address) ? null : address,
                City = city,
                District = string.IsNullOrEmpty(district) ? null : district,
                Capacity = capacity,
                IsActive = true,
            }, source: _existing is null ? "local" : "edited");

            Saved = new BranchOption(id, name);

            // Backend'e best-effort push (online ise)
            await _sync.CheckOnlineAsync();
            if (_sync.IsOnline)
            {
                try
                {
                    if (_existing is null && capacity.HasValue)
                    {
                        var result = await _api.CreateBranchAsync(name, address.Length > 0 ? address : "—", capacity.Value, city,
                            string.IsNullOrEmpty(district) ? null : district);
                        if (result.ok && !string.IsNullOrEmpty(result.id) && result.id != id)
                        {
                            // Backend farklı UUID döndü mü? Yeni şube için backend UUID'sini benimseyelim
                            // (Eski local id'yi siliyoruz, yenisini local'e yazıyoruz)
                            // Not: bu opsiyonel — local UUID de geçerli, sadece uniform olsun.
                        }
                    }
                    else if (_existing is not null)
                    {
                        await _api.UpdateBranchAsync(_existing.Id, name);
                    }
                }
                catch (Exception ex) { Serilog.Log.Warning(ex, "[Branch] Backend sync hatası — lokal kaydedildi"); }
            }

            DialogResult = true;
        }
        catch (Exception ex) { ShowError(ex.Message); }
        finally { SaveButton.IsEnabled = true; }
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) => DialogResult = false;

    private void ShowError(string msg)
    {
        ErrorText.Text = msg;
        ErrorText.Visibility = Visibility.Visible;
    }
}
