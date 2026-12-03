using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

/// <summary>
/// Araç giriş/çıkışında ~3 sn görünüp otomatik kapanan bilgi modalı:
/// yön (Giriş/Çıkış) + plaka + abone durumu (ABONE / ABONE DEĞİL) + abone adı.
/// Bloklamaz ve fokus çalmaz (ShowActivated=False, Topmost). ANPR (arka plan) ve manuel
/// (UI) yollarından <see cref="ShowFor"/> ile çağrılır; aynı anda yalnız bir tane gösterilir.
/// </summary>
public partial class VehicleInfoDialog : Window
{
    private static VehicleInfoDialog? _current;

    public VehicleInfoDialog(string plate, bool isEntry, PlateKind kind, string? label, string? detail)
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

        switch (kind)
        {
            case PlateKind.Subscriber:
                BadgeText.Text = "✓ ABONE";
                BadgeText.Foreground = Brush("#22c55e");
                BadgeBorder.Background = Brush("#16331f");
                if (!string.IsNullOrWhiteSpace(label)) NameText.Text = label;   // abone adı
                else NameText.Visibility = Visibility.Collapsed;
                break;

            case PlateKind.FreePlate:
                // Rozet = muafiyet tipi (Gazi/Şehit/Engelli) öncelikli; yoksa açıklama (BASIN, MECLİS ÜYELERİ vb.);
                // ikisi de yoksa "Ücretsiz Plaka".
                var primary = !string.IsNullOrWhiteSpace(label) ? label : detail;
                BadgeText.Text = string.IsNullOrWhiteSpace(primary) ? "★ ÜCRETSİZ PLAKA" : "★ " + primary;
                BadgeText.Foreground = Brush("#2dd4bf");
                BadgeBorder.Background = Brush("#0f2e2b");
                // Alt satır = açıklama — yalnız muafiyet tipi rozette gösterildiyse (yoksa açıklama zaten rozette).
                if (!string.IsNullOrWhiteSpace(label) && !string.IsNullOrWhiteSpace(detail)) NameText.Text = detail;
                else NameText.Visibility = Visibility.Collapsed;
                break;

            default: // PlateKind.None — abone değil: rozet GÖSTERME (sadece yön + plaka)
                BadgeBorder.Visibility = Visibility.Collapsed;
                NameText.Visibility = Visibility.Collapsed;
                break;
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
    public static void ShowFor(string plate, bool isEntry, PlateKind kind, string? label, string? detail)
    {
        var app = Application.Current;
        if (app is null) return;
        app.Dispatcher.InvokeAsync(() =>
        {
            try
            {
                _current?.Close();
                var d = new VehicleInfoDialog(plate, isEntry, kind, label, detail);
                try { if (app.MainWindow is { IsVisible: true } mw) d.Owner = mw; } catch { }
                _current = d;
                d.Closed += (_, _) => { if (ReferenceEquals(_current, d)) _current = null; };
                d.Show();
            }
            catch { /* modal gösterilemezse operasyonu etkileme */ }
        });
    }
}
