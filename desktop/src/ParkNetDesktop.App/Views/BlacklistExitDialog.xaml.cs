using System.ComponentModel;
using System.Windows;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

/// <summary>
/// Kara liste çıkış modali — web'deki BlacklistExitModal karşılığı.
/// Mevcut çıkış ücreti + seçilebilir geçmiş borçlar (PAYMENT_PENDING) → toplam tutar.
/// "Ödeme Gönder" sonrası çağıran PaymentWaitDialog'u toplam tutarla açar; başarılı olursa
/// SelectedDebtIds kapatılır (EXITED + ₺0 COMPLETED payment).
/// </summary>
public partial class BlacklistExitDialog : Window
{
    public bool Proceed { get; private set; }
    public List<string> SelectedDebtIds { get; private set; } = new();
    public decimal TotalAmount { get; private set; }

    private readonly decimal _currentAmount;
    private readonly List<DebtRow> _rows;

    public class DebtRow : INotifyPropertyChanged
    {
        public string Id { get; init; } = "";
        public decimal Amount { get; init; }
        public string Display { get; init; } = "";
        public string AmountText => $"₺{Amount:N2}";

        private bool _sel;
        public bool IsSelected
        {
            get => _sel;
            set { if (_sel != value) { _sel = value; PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(IsSelected))); SelectionChanged?.Invoke(); } }
        }

        public event PropertyChangedEventHandler? PropertyChanged;
        public Action? SelectionChanged;
    }

    public BlacklistExitDialog(string plate, string? reason, string? notes,
        decimal currentAmount, int durationMinutes, DateTime entryTime, IEnumerable<PastDebt> pastDebts)
    {
        InitializeComponent();
        _currentAmount = currentAmount;

        PlateText.Text = plate;
        ReasonText.Text = string.IsNullOrWhiteSpace(reason) ? "Kara liste" : reason;
        if (!string.IsNullOrWhiteSpace(notes)) { NotesText.Text = notes; NotesBox.Visibility = Visibility.Visible; }

        CurrentFeeText.Text = $"₺{currentAmount:N2}";
        CurrentInfoText.Text = (durationMinutes > 0 ? $"{durationMinutes} dk" : "—") + $" · Giriş: {entryTime:dd.MM.yyyy HH:mm}";

        _rows = pastDebts.Select(d => new DebtRow
        {
            Id = d.Id,
            Amount = d.Amount,
            Display = (d.ExitTime ?? d.EntryTime).ToString("dd.MM.yyyy HH:mm") + (d.Duration is int dm ? $" · {dm} dk" : ""),
        }).ToList();
        foreach (var r in _rows) r.SelectionChanged = RecomputeTotal;

        if (_rows.Count > 0)
        {
            DebtsPanel.Visibility = Visibility.Visible;
            DebtsHeader.Text = $"GEÇMİŞ BORÇLAR ({_rows.Count} kayıt · toplam ₺{_rows.Sum(r => r.Amount):N2})";
            DebtsList.ItemsSource = _rows;
        }

        RecomputeTotal();
        Loaded += (_, _) => PlayAlarm();
    }

    public BlacklistExitDialog(string plate, BlacklistMatch bl,
        decimal currentAmount, int durationMinutes, DateTime entryTime, IEnumerable<PastDebt> pastDebts)
        : this(plate, bl.Reason, bl.Notes, currentAmount, durationMinutes, entryTime, pastDebts) { }

    private void RecomputeTotal()
    {
        var extra = _rows.Where(r => r.IsSelected).Sum(r => r.Amount);
        TotalAmount = _currentAmount + extra;
        TotalText.Text = $"₺{TotalAmount:N2}";
        PayButton.Content = $"💳 Ödeme Gönder ₺{TotalAmount:N2}";
        PayButton.IsEnabled = TotalAmount > 0;
    }

    private static void PlayAlarm()
    {
        System.Threading.Tasks.Task.Run(() =>
        {
            try
            {
                for (int i = 0; i < 3; i++) { System.Console.Beep(880, 180); System.Threading.Thread.Sleep(80); }
            }
            catch
            {
                try { System.Media.SystemSounds.Exclamation.Play(); } catch { }
            }
        });
    }

    private void Cancel_Click(object sender, RoutedEventArgs e) { Proceed = false; DialogResult = true; }

    private void Pay_Click(object sender, RoutedEventArgs e)
    {
        Proceed = true;
        SelectedDebtIds = _rows.Where(r => r.IsSelected).Select(r => r.Id).ToList();
        DialogResult = true;
    }
}
