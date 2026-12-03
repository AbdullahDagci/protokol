using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows.Data;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class SubscribersViewModel : ObservableObject
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly ObservableCollection<SubscriberFull> _items = new();
    public ICollectionView View { get; }

    [ObservableProperty] private string filter = "";

    public SubscribersViewModel(ApiClient api, LocalDb db)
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
        if (o is not SubscriberFull s) return false;
        var q = Filter.Trim().ToUpperInvariant();
        return s.PlateNumber.ToUpperInvariant().Contains(q)
            || (s.Name?.ToUpperInvariant().Contains(q) ?? false)
            || (s.Phone?.Contains(q) ?? false);
    }

    // Lokal yönetilen aboneler (override) — normalize plaka → kayıt
    private readonly Dictionary<string, SubscriberLocal> _localByPlate = new();

    private static string Norm(string p) => (p ?? "").Replace(" ", "").ToUpperInvariant();

    /// <summary>Satır lokal-yönetilen mi (düzenle/sil yalnız bunlarda).</summary>
    public bool IsLocal(SubscriberFull? s) => s is not null && _localByPlate.ContainsKey(Norm(s.PlateNumber));

    /// <summary>Satıra karşılık gelen lokal kayıt (varsa).</summary>
    public SubscriberLocal? GetLocalFor(SubscriberFull? s) =>
        s is not null && _localByPlate.TryGetValue(Norm(s.PlateNumber), out var l) ? l : null;

    public async Task LoadAsync()
    {
        _items.Clear();
        _localByPlate.Clear();

        // Baz liste: online + JWT → tam; yoksa lokal cache (sync ile x-api-key'den dolu)
        List<SubscriberFull> baseList;
        try
        {
            baseList = await _api.GetSubscribersAsync();
        }
        catch
        {
            try
            {
                baseList = await _db.GetCachedSubscribersAsync();
                Serilog.Log.Information("[Subscribers] Backend erişilemedi/JWT yok — lokal cache kullanıldı ({n})", baseList.Count);
            }
            catch (Exception ex)
            {
                System.Windows.MessageBox.Show($"Aboneler yüklenemedi: {ex.Message}", "Hata", System.Windows.MessageBoxButton.OK, System.Windows.MessageBoxImage.Error);
                baseList = new();
            }
        }

        // Lokal yönetilen aboneler — listeye önce eklenir ve plaka çakışmasında bulut kaydını gizler (override)
        List<SubscriberLocal> locals;
        try { locals = await _db.GetLocalSubscribersAsync(); }
        catch { locals = new(); }

        foreach (var l in locals)
        {
            _localByPlate[Norm(l.PlateNumber)] = l;
            var status = (l.ValidUntil is null || l.ValidUntil >= DateTime.UtcNow) ? "ACTIVE" : "EXPIRED";
            _items.Add(new SubscriberFull(l.Id, l.PlateNumber, l.Name, l.Phone, status, null, l.ValidUntil, null, l.IsStaff));
        }
        foreach (var b in baseList)
            if (!_localByPlate.ContainsKey(Norm(b.PlateNumber)))
                _items.Add(b);
    }
}
