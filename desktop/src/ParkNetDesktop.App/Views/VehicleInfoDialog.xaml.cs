using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

/// <summary>
/// Araç giriş/çıkışında ~3 sn görünüp otomatik kapanan bilgi modalı:
/// yön (Giriş/Çıkış) + plaka + izinli plaka rozeti (kurum / şirket) + ad.
/// Bloklamaz ve fokus çalmaz (ShowActivated=False, Topmost). ANPR (arka plan) ve manuel
/// (UI) yollarından <see cref="ShowFor"/> ile çağrılır; aynı anda yalnız bir tane gösterilir.
/// </summary>
public partial class VehicleInfoDialog : Window
{
    private static VehicleInfoDialog? _current;

    public VehicleInfoDialog(string plate, bool isEntry, PlateInfo info)
    {
        InitializeComponent();

        PlateText.Text = string.IsNullOrWhiteSpace(plate) ? "—" : plate;

        if (isEntry)
        {
            DirText.Text = "🚗  GİRİŞ";
            DirText.Foreground = Brush("#22c55e");
            RootBorder.BorderBrush = Brush("#16a34a");
        }
        else
        {
            DirText.Text = "🚗  ÇIKIŞ";
            DirText.Foreground = Brush("#ef4444");
            RootBorder.BorderBrush = Brush("#dc2626");
        }

        if (info.IsFreePlate)
        {
            // Rozet = kurum / şirket (ikisi de varsa "Kurum · Şirket"); yoksa "İzinli Plaka". Alt satır = ad / açıklama.
            var owner = string.Join(" · ", new[] { info.InstitutionName, info.CompanyName }.Where(s => !string.IsNullOrWhiteSpace(s)));
            BadgeText.Text = string.IsNullOrWhiteSpace(owner) ? "★ İZİNLİ PLAKA" : "★ " + owner;
            BadgeText.Foreground = Brush("#2dd4bf");
            BadgeBorder.Background = Brush("#0f2e2b");
            var sub = !string.IsNullOrWhiteSpace(info.Name) ? info.Name : info.Description;
            if (!string.IsNullOrWhiteSpace(sub)) NameText.Text = sub;
            else NameText.Visibility = Visibility.Collapsed;
        }
        else
        {
            // İzinli plaka değil: rozet GÖSTERME (sadece yön + plaka)
            BadgeBorder.Visibility = Visibility.Collapsed;
            NameText.Visibility = Visibility.Collapsed;
        }

        // 3 sn sonra otomatik kapan.
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        timer.Tick += (_, _) => { timer.Stop(); try { Close(); } catch { } };
        Loaded += (_, _) => timer.Start();
    }

    private static SolidColorBrush Brush(string hex) => new((Color)ColorConverter.ConvertFromString(hex));

    /// <summary>
    /// UI thread'e geçip bilgi modalını gösterir (önceki açık olanı kapatır). Bloklamaz,
    /// fokus çalmaz. Hem ANPR (arka plan thread) hem manuel (UI thread) yollarından güvenli.
    /// </summary>
    public static void ShowFor(string plate, bool isEntry, PlateInfo info)
    {
        var app = Application.Current;
        if (app is null) return;
        app.Dispatcher.InvokeAsync(() =>
        {
            try
            {
                _current?.Close();
                var d = new VehicleInfoDialog(plate, isEntry, info);
                try { if (app.MainWindow is { IsVisible: true } mw) d.Owner = mw; } catch { }
                _current = d;
                d.Closed += (_, _) => { if (ReferenceEquals(_current, d)) _current = null; };
                d.Show();
            }
            catch { /* modal gösterilemezse operasyonu etkileme */ }
        });
    }
}
