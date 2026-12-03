using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows.Data;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class FreePlatesViewModel : ObservableObject
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly ObservableCollection<FreePlateFull> _items = new();
    public ICollectionView View { get; }

    [ObservableProperty] private string filter = "";

    public FreePlatesViewModel(ApiClient api, LocalDb db)
    {
        _api = api;
        _db = db;
        View = CollectionViewSource.GetDefaultView(_items);
        View.Filter = ItemFilter;
    }

    partial void OnFilterChanged(string value) => View.Refresh();

    private bool ItemFilter(object o)
    {
        if (string.IsNullOrWhiteSpace(Filter)) return true;
        if (o is not FreePlateFull f) return false;
        var q = Filter.Trim().ToUpperInvariant();
        return f.PlateNumber.ToUpperInvariant().Contains(q)
            || (f.Name?.ToUpperInvariant().Contains(q) ?? false)
            || (f.Description?.ToUpperInvariant().Contains(q) ?? false);
    }

    public async Task LoadAsync()
    {
        _items.Clear();
        List<FreePlateFull> list;
        try
        {
            list = await _api.GetFreePlatesFullAsync();
        }
        catch
        {
            // Lokal login'de JWT yok → /api/free-plates 401. Lokal cache'e düş (sync ile x-api-key'den dolu).
            try
            {
                list = await _db.GetCachedFreePlatesAsync();
                Serilog.Log.Information("[FreePlates] Backend erişilemedi/JWT yok — lokal cache kullanıldı ({n} plaka)", list.Count);
            }
            catch (Exception ex)
            {
                System.Windows.MessageBox.Show($"Yüklenemedi: {ex.Message}", "Hata", System.Windows.MessageBoxButton.OK, System.Windows.MessageBoxImage.Error);
                return;
            }
        }
        foreach (var f in list) _items.Add(f);
    }
}
