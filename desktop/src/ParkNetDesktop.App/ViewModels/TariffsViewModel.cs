using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class TariffsViewModel : ObservableObject
{
    private readonly ApiClient _api;
    private readonly LocalDb _db;
    public ObservableCollection<TariffFull> Items { get; } = new();

    public TariffsViewModel(ApiClient api, LocalDb db) { _api = api; _db = db; }

    public async Task LoadAsync()
    {
        Items.Clear();
        try
        {
            var list = await _api.GetTariffsAsync();
            foreach (var t in list) Items.Add(t);
        }
        catch
        {
            // Lokal login'de JWT yok → /api/tariffs 401. Cache'teki aktif tarifeyi (kademeler) göster.
            try
            {
                var tariff = await _db.GetTariffAsync();
                if (tariff is not null)
                {
                    foreach (var t in MapCachedTariff(tariff)) Items.Add(t);
                    Serilog.Log.Information("[Tariffs] Backend erişilemedi/JWT yok — lokal cache kullanıldı ({n} satır)", Items.Count);
                }
            }
            catch (Exception ex)
            {
                System.Windows.MessageBox.Show($"Yüklenemedi: {ex.Message}", "Hata", System.Windows.MessageBoxButton.OK, System.Windows.MessageBoxImage.Error);
            }
        }
    }

    /// <summary>Cache'teki tek TariffDto'yu grid satırlarına çevirir: her kademe bir satır (+ varsa saatlik).</summary>
    private static IEnumerable<TariffFull> MapCachedTariff(TariffDto t)
    {
        var rows = new List<TariffFull>();
        if (t.Brackets is { Count: > 0 })
            foreach (var b in t.Brackets.OrderBy(x => x.MaxMinutes))
                rows.Add(new TariffFull("", $"{b.MinMinutes}-{b.MaxMinutes} dk", "KADEME", b.Price, b.MinMinutes, b.MaxMinutes, null, null, null, true));

        if ((t.FirstHourPrice ?? t.Price ?? 0) > 0 || (t.Brackets?.Count ?? 0) == 0)
            rows.Add(new TariffFull("", "Saatlik", "HOURLY", t.Price ?? 0, null, null, t.FirstHourPrice, t.ExtraHourPrice, t.MaxDailyPrice, true));

        return rows;
    }
}
