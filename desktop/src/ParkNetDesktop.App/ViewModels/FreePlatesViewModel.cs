using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows.Data;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

/// <summary>Aktif şubenin izinli plakaları (kurum / şirket). Online: backend (JWT, şube izolasyonlu); yoksa şube cache'i.</summary>
public partial class FreePlatesViewModel : ObservableObject
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly BranchContext _branchCtx;
    private readonly AuthService _auth;
    private readonly ObservableCollection<FreePlateFull> _items = new();
    public ICollectionView View { get; }

    [ObservableProperty] private string filter = "";

    public FreePlatesViewModel(ApiClient api, LocalDb db, BranchContext branchCtx, AuthService auth)
    {
        _api = api;
        _db = db;
        _branchCtx = branchCtx;
        _auth = auth;
        View = CollectionViewSource.GetDefaultView(_items);
        View.Filter = ItemFilter;
    }

    partial void OnFilterChanged(string value) => View.Refresh();

    private bool ItemFilter(object o)
    {
        if (string.IsNullOrWhiteSpace(Filter)) return true;
        if (o is not FreePlateFull f) return false;
        var q = Filter.Trim().ToUpperInvariant();
        return f.PlateNumber.ToUpperInvariant().Replace(" ", "").Contains(q.Replace(" ", ""))
            || (f.Name?.ToUpperInvariant().Contains(q) ?? false)
            || (f.InstitutionName?.ToUpperInvariant().Contains(q) ?? false)
            || (f.CompanyName?.ToUpperInvariant().Contains(q) ?? false)
            || (f.Description?.ToUpperInvariant().Contains(q) ?? false);
    }

    public async Task LoadAsync()
    {
        _items.Clear();
        var branchId = _branchCtx.CurrentBranchId;
        if (string.IsNullOrEmpty(branchId)) return;

        List<FreePlateFull> list;
        try
        {
            // Lokal (offline) oturumda JWT yok → doğrudan şube cache'i.
            if (_auth.IsOfflineSession) throw new InvalidOperationException("JWT yok");
            list = await _api.GetFreePlatesFullAsync();
        }
        catch
        {
            try
            {
                list = await _db.GetCachedFreePlatesAsync(branchId);
                Serilog.Log.Information("[FreePlates] Backend kullanılamadı — şube cache'i kullanıldı ({n} plaka)", list.Count);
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
