using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows.Data;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

/// <summary>
/// Kara liste plakaları — lokal-first liste.
/// Online: /api/sync/blacklist (x-api-key, her zaman çalışır); offline: lokal cache (blacklist_cache).
/// Salt-okunur — ekleme/çıkarma web uygulamasından yapılır.
/// </summary>
public partial class BlacklistViewModel : ObservableObject
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    private readonly ObservableCollection<BlacklistDto> _items = new();
    public ICollectionView View { get; }

    [ObservableProperty] private string filter = "";

    public BlacklistViewModel(ApiClient api, LocalDb db)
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
        if (o is not BlacklistDto b) return false;
        var q = Filter.Trim().ToUpperInvariant();
        return (b.PlateNumber?.ToUpperInvariant().Contains(q) ?? false)
            || (b.Reason?.ToUpperInvariant().Contains(q) ?? false)
            || (b.Notes?.ToUpperInvariant().Contains(q) ?? false);
    }

    // Lokal yönetilen kayıtlar (override) — normalize plaka → kayıt
    private readonly Dictionary<string, BlacklistLocal> _localByPlate = new();

    private static string Norm(string p) => (p ?? "").Replace(" ", "").ToUpperInvariant();

    /// <summary>Satır lokal-yönetilen mi.</summary>
    public bool IsLocal(BlacklistDto? b) => b is not null && _localByPlate.ContainsKey(Norm(b.PlateNumber));

    /// <summary>Satıra karşılık gelen lokal kayıt (varsa).</summary>
    public BlacklistLocal? GetLocalFor(BlacklistDto? b) =>
        b is not null && _localByPlate.TryGetValue(Norm(b.PlateNumber), out var l) ? l : null;

    public async Task LoadAsync()
    {
        _items.Clear();
        _localByPlate.Clear();

        // Baz liste: online → backend GET (x-api-key); yoksa lokal cache
        List<BlacklistDto> baseList;
        try
        {
            baseList = await _api.GetBlacklistForCacheAsync();
            if (baseList.Count == 0)
            {
                var cached = await _db.GetCachedBlacklistAsync();
                if (cached.Count > 0) baseList = cached;
            }
        }
        catch
        {
            try
            {
                baseList = await _db.GetCachedBlacklistAsync();
                Serilog.Log.Information("[Blacklist] Backend erişilemedi — lokal cache kullanıldı ({n})", baseList.Count);
            }
            catch (Exception ex)
            {
                System.Windows.MessageBox.Show($"Kara liste yüklenemedi: {ex.Message}", "Hata",
                    System.Windows.MessageBoxButton.OK, System.Windows.MessageBoxImage.Error);
                baseList = new();
            }
        }

        // Lokal kayıtlar: aktifler listeye + plaka çakışmasında cache'i bastırır (override);
        // pasifler (operatör çıkardı) hem listeyi hem cache'i bastırır.
        var removed = new HashSet<string>();
        List<BlacklistLocal> locals;
        try { locals = await _db.GetAllLocalBlacklistAsync(); }
        catch { locals = new(); }

        foreach (var l in locals)
        {
            var key = Norm(l.PlateNumber);
            if (l.IsActive)
            {
                _localByPlate[key] = l;
                _items.Add(new BlacklistDto(l.PlateNumber, l.Reason, l.Notes));
            }
            else
            {
                removed.Add(key);
            }
        }

        foreach (var b in baseList)
        {
            var key = Norm(b.PlateNumber);
            if (!_localByPlate.ContainsKey(key) && !removed.Contains(key))
                _items.Add(b);
        }
    }
}
