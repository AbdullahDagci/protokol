using System.Windows;
using System.Windows.Threading;

namespace ParkNetDesktop.Views;

/// <summary>
/// İzinli plaka listesinde olmayan (veya okunamayan) araç ANPR girişinde operatör onayı.
/// İzin Ver → giriş bariyeri açılır + kayıt; Reddet → bariyer açılmaz, kayıt atılmaz.
/// Operatör karar vermezse N saniye sonra otomatik REDDET (güvenli taraf) — modal ekranda asılı kalmasın.
/// </summary>
public partial class EntryApprovalDialog : Window
{
    public bool Approved { get; private set; }

    private readonly DispatcherTimer _timer;
    private int _remaining;

    public EntryApprovalDialog(string plate, int autoCloseSeconds = 30)
    {
        InitializeComponent();
        PlateText.Text = plate;
        _remaining = autoCloseSeconds > 0 ? autoCloseSeconds : 30;
        UpdateCountdown();

        _timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _timer.Tick += (_, _) =>
        {
            _remaining--;
            if (_remaining <= 0)
            {
                _timer.Stop();
                Approved = false;        // süre doldu → reddet (otomatik açma YOK)
                DialogResult = false;
            }
            else UpdateCountdown();
        };
        _timer.Start();
    }

    private void UpdateCountdown() => CountdownText.Text = $"{_remaining} sn sonra otomatik reddedilir";

    private void Approve_Click(object sender, RoutedEventArgs e) { _timer.Stop(); Approved = true; DialogResult = true; }
    private void Deny_Click(object sender, RoutedEventArgs e) { _timer.Stop(); Approved = false; DialogResult = false; }
}
