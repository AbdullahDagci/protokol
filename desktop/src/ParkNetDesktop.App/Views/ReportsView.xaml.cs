using System.Windows;
using System.Windows.Controls;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class ReportsView : UserControl
{
    private readonly ApiClient _api;

    public ReportsView()
    {
        InitializeComponent();
        _api = App.GetService<ApiClient>();
        FromDate.SelectedDate = DateTime.Today;
        ToDate.SelectedDate = DateTime.Today;
        FromDate.IsEnabled = false;
        ToDate.IsEnabled = false;
        Loaded += async (_, _) => await LoadAsync();
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await LoadAsync();

    private async Task LoadAsync()
    {
        Loader.IsActive = true;
        try
        {
            var stats = await _api.GetDashboardStatsAsync();
            if (stats is null) return;

            EntriesText.Text = stats.TodayEntries.ToString("N0");
            ExitsText.Text = stats.TodayExits.ToString("N0");
            RevenueText.Text = $"₺{stats.TodayRevenue:N2}";
            OccupiedText.Text = $"{stats.TotalParked}/{stats.TotalCapacity}";
            FreeExitsText.Text = "—";
            SubExitsText.Text = stats.ActiveSubscribers.ToString("N0");
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Rapor yüklenemedi: {ex.Message}", "Hata", MessageBoxButton.OK, MessageBoxImage.Error);
        }
        finally { Loader.IsActive = false; }
    }
}
