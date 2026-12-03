using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class BlacklistView : UserControl
{
    private readonly BlacklistViewModel _vm;
    private readonly LocalDb _db;
    private static string BranchId =>
        App.GetService<BranchContext>().CurrentBranchId ?? throw new InvalidOperationException("Aktif şube yok");

    public BlacklistView()
    {
        InitializeComponent();
        _vm = App.GetService<BlacklistViewModel>();
        _db = App.GetService<LocalDb>();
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
            CountText.Text = $"{n} plaka";
        }
        finally { Loader.IsActive = false; }
    }

    private async void Add_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new BlacklistEditDialog { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true)
        {
            await _db.UpsertLocalBlacklistAsync(BranchId, dlg.Result);
            await ReloadAsync();
        }
    }

    private async void Edit_Click(object sender, RoutedEventArgs e) => await EditSelectedAsync();
    private async void Grid_DoubleClick(object sender, MouseButtonEventArgs e) => await EditSelectedAsync();

    private async Task EditSelectedAsync()
    {
        if (BlGrid.SelectedItem is not BlacklistDto row) { Info("Düzenlemek için bir kayıt seçin."); return; }

        // Lokal kayıt varsa onu düzenle; web (cache) kaydıysa lokal override oluştur
        var local = _vm.GetLocalFor(row);
        var seed = local ?? new BlacklistLocal
        {
            PlateNumber = row.PlateNumber,
            Reason = row.Reason ?? "",
            Notes = row.Notes,
        };

        var dlg = new BlacklistEditDialog(seed) { Owner = Window.GetWindow(this) };
        if (dlg.ShowDialog() == true)
        {
            await _db.UpsertLocalBlacklistAsync(BranchId, dlg.Result);
            await ReloadAsync();
        }
    }

    private async void Delete_Click(object sender, RoutedEventArgs e)
    {
        if (BlGrid.SelectedItem is not BlacklistDto row) { Info("Çıkarmak için bir kayıt seçin."); return; }

        var r = MessageBox.Show($"'{row.PlateNumber}' kara listeden çıkarılsın mı?", "Onay",
            MessageBoxButton.YesNo, MessageBoxImage.Warning);
        if (r != MessageBoxResult.Yes) return;

        var local = _vm.GetLocalFor(row);
        if (local is not null)
            await _db.DeleteLocalBlacklistAsync(BranchId, local.Id);
        else
            await _db.SoftDeleteBlacklistByPlateAsync(BranchId, row.PlateNumber, row.Reason, row.Notes);

        await ReloadAsync();
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await ReloadAsync();

    private static void Info(string msg) =>
        MessageBox.Show(msg, "Bilgi", MessageBoxButton.OK, MessageBoxImage.Information);
}
