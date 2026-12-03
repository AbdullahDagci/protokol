using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Windows.Data;
using CommunityToolkit.Mvvm.ComponentModel;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class AnprViewModel : ObservableObject
{
    private readonly LocalDb _db;
    private readonly BranchContext _branchCtx;
    private readonly ObservableCollection<VehicleLogFull> _logs = new();
    public ICollectionView View { get; }

    [ObservableProperty] private string filter = "";
    [ObservableProperty] private string statusFilter = "ALL"; // ALL | PARKED | PAYMENT_PENDING | EXITED | UNREADABLE
    [ObservableProperty] private int sinceHours = 48;
    [ObservableProperty] private bool isLoading;
    [ObservableProperty] private string sourceLabel = ""; // "Lokal" / "Cloud" — bilgilendirme

    [ObservableProperty] private int totalParked;
    [ObservableProperty] private int totalPaymentPending;
    [ObservableProperty] private int totalExited;
    [ObservableProperty] private int totalUnreadable;

    public AnprViewModel(LocalDb db, BranchContext branchCtx)
    {
        _db = db;
        _branchCtx = branchCtx;
        View = CollectionViewSource.GetDefaultView(_logs);
        View.Filter = ItemFilter;
        // En yeni en üstte
        View.SortDescriptions.Add(new SortDescription("CreatedAt", ListSortDirection.Descending));
    }

    partial void OnFilterChanged(string value) => View.Refresh();
    partial void OnStatusFilterChanged(string value) => View.Refresh();

    private bool ItemFilter(object o)
    {
        if (o is not VehicleLogFull v) return false;

        // Status filter
        if (StatusFilter != "ALL")
        {
            if (StatusFilter == "UNREADABLE") { if (v.PlateNumber != "OKUNAMADI") return false; }
            else if (v.Status != StatusFilter) return false;
        }

        // Text filter
        if (!string.IsNullOrWhiteSpace(Filter))
        {
            var q = Filter.Trim().ToUpperInvariant().Replace(" ", "");
            var plate = (v.PlateNumber ?? "").ToUpperInvariant().Replace(" ", "");
            if (!plate.Contains(q)) return false;
        }

        return true;
    }

    public async Task LoadAsync()
    {
        if (IsLoading) return;
        IsLoading = true;

        // Geçiş listesi HER ZAMAN yerel DB'den okunur. Gişe kayıtları lokal-first yazılır ve
        // cloud'a yalnızca zamanlanmış push ile gider; cloud'dan okumak yeni girişleri push'a
        // kadar göstermez (üstelik saatler UTC gelir). Yerel DB gişenin kayıt defteridir.
        try
        {
            var list = await _db.GetRecentVehicleLogsAsync(_branchCtx.CurrentBranchId ?? "", SinceHours);
            SourceLabel = "💾 Lokal";
            UpdateLogs(list);
        }
        catch (Exception ex)
        {
            Serilog.Log.Error(ex, "[Anpr] Geçiş listesi okunamadı");
            // Sessizce geç — UI boş gözükür ama hata kutusu çıkmaz
        }
        finally
        {
            IsLoading = false;
        }
    }

    private void UpdateLogs(List<VehicleLogFull> list)
    {
        _logs.Clear();
        foreach (var l in list) _logs.Add(l);

        TotalParked = _logs.Count(l => l.Status is "PARKED" or "ENTRY_PENDING");
        TotalPaymentPending = _logs.Count(l => l.Status == "PAYMENT_PENDING");
        TotalExited = _logs.Count(l => l.Status == "EXITED");
        TotalUnreadable = _logs.Count(l => l.PlateNumber == "OKUNAMADI");
    }
}
