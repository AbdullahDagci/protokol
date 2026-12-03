using System.Windows;
using System.Windows.Controls;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

/// <summary>Aktif şubenin günlük geçiş özeti: giriş / çıkış / içerideki araç.
/// Online oturumda backend (/api/dashboard/stats, şube izolasyonlu); alınamazsa bu PC'nin lokal kayıtları.</summary>
public partial class ReportsView : UserControl
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly BranchContext _branchCtx;
    private readonly AuthService _auth;

    public ReportsView()
    {
        InitializeComponent();
        _api = App.GetService<ApiClient>();
        _db = App.GetService<LocalDb>();
        _branchCtx = App.GetService<BranchContext>();
        _auth = App.GetService<AuthService>();
        FromDate.SelectedDate = DateTime.Today;
        ToDate.SelectedDate = DateTime.Today;
        FromDate.IsEnabled = false;
        ToDate.IsEnabled = false;
        Loaded += async (_, _) => await LoadAsync();
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await LoadAsync();

    private async Task LoadAsync()
    {
        var branchId = _branchCtx.CurrentBranchId;
        if (string.IsNullOrEmpty(branchId)) return;
        Loader.IsActive = true;
        try
        {
            if (!_auth.IsOfflineSession)
            {
                try
                {
                    var stats = await _api.GetDashboardStatsAsync();
                    if (stats is not null)
                    {
                        EntriesText.Text = stats.TodayEntries.ToString("N0");
                        ExitsText.Text = stats.TodayExits.ToString("N0");
                        OccupiedText.Text = stats.TotalCapacity > 0 ? $"{stats.TotalParked}/{stats.TotalCapacity}" : stats.TotalParked.ToString("N0");
                        SourceText.Text = "Kaynak: merkez (tüm kapılar)";
                        return;
                    }
                }
                catch (Exception ex)
                {
                    Serilog.Log.Warning("[Reports] Merkez raporu alınamadı — lokal kayıtlar kullanılacak: {m}", ex.Message);
                }
            }

            var (entries, exits, inside) = await _db.GetTodayCountsAsync(branchId);
            EntriesText.Text = entries.ToString("N0");
            ExitsText.Text = exits.ToString("N0");
            OccupiedText.Text = inside.ToString("N0");
            SourceText.Text = "Kaynak: bu bilgisayarın lokal kayıtları";
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Rapor yüklenemedi: {ex.Message}", "Hata", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally { Loader.IsActive = false; }
    }
}
