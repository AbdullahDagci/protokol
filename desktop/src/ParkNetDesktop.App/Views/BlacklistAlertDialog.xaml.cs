using System.Windows;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Views;

/// <summary>
/// Kara liste alarm modali — web'deki BlacklistAlertModal'ın masaüstü karşılığı.
/// Giriş/çıkış (ANPR + manuel) yollarında kara listedeki plaka algılanınca açılır:
/// kırmızı modal + 3 bip + plaka/sebep/not. Operatör "Manuel Aç" (Override=true) veya
/// "Reddet" (Override=false) seçer.
/// </summary>
public partial class BlacklistAlertDialog : Window
{
    /// <summary>true: işleme devam (bariyer aç / çıkışa devam). false: reddet (bariyer kapalı / çıkış iptal).</summary>
    public bool Override { get; private set; }

    public BlacklistAlertDialog(string plate, string? reason, string? notes, bool isExit = false)
    {
        InitializeComponent();
        PlateText.Text = plate;
        ReasonText.Text = string.IsNullOrWhiteSpace(reason) ? "Kara liste" : reason;
        if (!string.IsNullOrWhiteSpace(notes))
        {
            NotesText.Text = notes;
            NotesBox.Visibility = Visibility.Visible;
        }

        if (isExit)
        {
            HeaderText.Text = "KARA LİSTE — ÇIKIŞ";
            RejectButton.Content = "Vazgeç";
            OverrideButton.Content = "Çıkışa Devam Et";
        }

        Loaded += (_, _) => PlayAlarm();
    }

    // Convenience: BlacklistMatch ile çağrı
    public BlacklistAlertDialog(string plate, BlacklistMatch bl, bool isExit = false)
        : this(plate, bl.Reason, bl.Notes, isExit) { }

    private static void PlayAlarm()
    {
        // 3 hızlı bip (web'deki WebAudio bip'inin karşılığı). UI'ı bloklamamak için arka planda.
        System.Threading.Tasks.Task.Run(() =>
        {
            try
            {
                for (int i = 0; i < 3; i++)
                {
                    System.Console.Beep(880, 180);
                    System.Threading.Thread.Sleep(80);
                }
            }
            catch
            {
                try { System.Media.SystemSounds.Exclamation.Play(); } catch { }
            }
        });
    }

    private void Reject_Click(object sender, RoutedEventArgs e) { Override = false; DialogResult = true; }
    private void Override_Click(object sender, RoutedEventArgs e) { Override = true; DialogResult = true; }
}
