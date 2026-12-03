using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class SubscribersView : UserControl
{
    private readonly SubscribersViewModel _vm;
    private readonly LocalDb _db;
    private readonly BranchContext _branch;
    private readonly SyncService _sync;

    public SubscribersView()
    {
        InitializeComponent();
        _vm = App.GetService<SubscribersViewModel>();
        _db = App.GetService<LocalDb>();
        _branch = App.GetService<BranchContext>();
        _sync = App.GetService<SyncService>();
        DataContext = _vm;
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        Loader.IsActive = true;
        try
        {
            await _vm.LoadAsync();
            var n = (_vm.View.SourceCollection as System.Collections.ICollection)?.Count ?? 0;
            CountText.Text = $"{n} abone";
        }
        finally { Loader.IsActive = false; }
    }

    private string? BranchIdOrWarn()
    {
        var id = _branch.CurrentBranchId;
        if (string.IsNullOrEmpty(id)) { Info("Aktif şube yok — önce giriş yapın."); return null; }
        return id;
    }

    // ➕ Yeni abone — POS tahsilatlı kayıt (plan seç → tutar/bitiş otomatik → POS → ANINDA merkez).
    private async void Add_Click(object sender, RoutedEventArgs e)
    {
        var branchId = BranchIdOrWarn();
        if (branchId is null) return;

        var tariffs = await _sync.GetSubscriptionTariffsEnsuredAsync();
        var dlg = new SubscriptionRegisterDialog("NEW", null, tariffs, branchId) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true) await ReloadAsync();
    }

    // 🔄 Yenile / tarife değiştir — seçili abone, POS tahsilatlı (bitiş tarihini yalnız bu akış uzatır).
    private async void Renew_Click(object sender, RoutedEventArgs e) => await RenewSelectedAsync();
    private async Task RenewSelectedAsync()
    {
        if (SubsGrid.SelectedItem is not SubscriberFull row) { Info("Yenilemek için bir abone seçin."); return; }
        var branchId = BranchIdOrWarn();
        if (branchId is null) return;

        // Lokal kayıt varsa onu (tarife/araç/fatura bilgisiyle), yoksa bulut satırından seed üret.
        var seed = _vm.GetLocalFor(row) ?? new SubscriberLocal
        {
            PlateNumber = row.PlateNumber,
            Name = row.Name,
            Phone = row.Phone,
            ValidUntil = row.EndDate,
            IsStaff = row.IsStaff,
        };

        var tariffs = await _sync.GetSubscriptionTariffsEnsuredAsync();
        var dlg = new SubscriptionRegisterDialog("RENEW", seed, tariffs, branchId) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true) await ReloadAsync();
    }

    // ✏ Düzenle — tahsilatsız (yalnız kimlik/fatura; bitiş tarihi/tarife değişmez).
    private async void Edit_Click(object sender, RoutedEventArgs e) => await EditSelectedAsync();
    private async void Grid_DoubleClick(object sender, MouseButtonEventArgs e) => await EditSelectedAsync();

    private async Task EditSelectedAsync()
    {
        if (SubsGrid.SelectedItem is not SubscriberFull row) { Info("Düzenlemek için bir abone seçin."); return; }

        // Lokal kayıt varsa onu düzenle; bulut kaydıysa lokal override (yeni kayıt) oluştur
        var local = _vm.GetLocalFor(row);
        var seed = local ?? new SubscriberLocal
        {
            PlateNumber = row.PlateNumber,
            Name = row.Name,
            Phone = row.Phone,
            ValidUntil = row.EndDate,
            IsStaff = row.IsStaff,
        };

        var dlg = new SubscriberEditDialog(seed) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true)
        {
            await _db.UpsertLocalSubscriberAsync(dlg.Result);
            await ReloadAsync();
            // Tahsilatsız düzenleme de ANINDA merkeze iletilir (başarısızsa 23:00 fallback).
            _ = _sync.FlushSubscribersNowAsync();
        }
    }

    private async void Delete_Click(object sender, RoutedEventArgs e)
    {
        if (SubsGrid.SelectedItem is not SubscriberFull row) { Info("Silmek için bir abone seçin."); return; }

        var local = _vm.GetLocalFor(row);
        if (local is null)
        {
            Info($"'{row.PlateNumber}' bir bulut kaydı — lokal silinemez (backend'den yönetilir).");
            return;
        }
        var r = MessageBox.Show($"'{row.PlateNumber}' abonesini silmek istediğine emin misin?", "Onay",
            MessageBoxButton.YesNo, MessageBoxImage.Warning);
        if (r != MessageBoxResult.Yes) return;

        await _db.DeleteLocalSubscriberAsync(local.Id);
        await ReloadAsync();
        _ = _sync.FlushSubscribersNowAsync();
    }

    private static void Info(string msg) =>
        MessageBox.Show(msg, "Bilgi", MessageBoxButton.OK, MessageBoxImage.Information);
}
