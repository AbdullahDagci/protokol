using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class ControlCenterViewModel : ObservableObject
{
    private readonly ApiClient _api;
    public ObservableCollection<AlertItem> Items { get; } = new();

    public ControlCenterViewModel(ApiClient api) { _api = api; }

    public async Task LoadAsync()
    {
        try
        {
            Items.Clear();
            var list = await _api.GetAlertsAsync();
            foreach (var a in list) Items.Add(a);
        }
        catch (Exception ex)
        {
            // Alarm/kara liste verisi yalnızca JWT-korumalı backend endpoint'inde; lokal kaynak yok.
            // Lokal login'de JWT olmadığından 401 döner — çökertmeden sessizce boş bırak (hata penceresi yok).
            Items.Clear();
            Serilog.Log.Warning("[ControlCenter] Alarm listesi yüklenemedi (lokal login'de JWT yok): {msg}", ex.Message);
        }
    }
}
