using System.ComponentModel;
using System.Windows;

namespace ParkNetDesktop.Views;

/// <summary>
/// İndirme bitince gösterilen, KAPATILAMAYAN restart modalı. Yalnız "Yeniden Başlat" ile çıkılır →
/// verilen restart aksiyonu (Velopack ApplyUpdatesAndRestart) çalışır, uygulama yeni sürümle yeniden açılır.
/// </summary>
public partial class UpdateRestartDialog : Window
{
    private readonly Action _restart;
    private bool _restarting;

    public UpdateRestartDialog(string version, Action restart)
    {
        InitializeComponent();
        _restart = restart;
        MsgText.Text = $"Yeni sürüm (v{version}) indirildi. Kurulumun tamamlanması için uygulama yeniden başlatılmalı.";
    }

    // Yeniden başlatma dışında kapatılamaz (X, Alt+F4, owner kapanışı engellenir).
    protected override void OnClosing(CancelEventArgs e)
    {
        if (!_restarting) e.Cancel = true;
        base.OnClosing(e);
    }

    private void Restart_Click(object sender, RoutedEventArgs e)
    {
        RestartBtn.IsEnabled = false;
        RestartBtn.Content = "Yeniden başlatılıyor…";
        try
        {
            _restarting = true;
            _restart();   // Velopack: güncellemeyi uygular + süreci kapatıp yeniden açar
        }
        catch
        {
            // Uygulanamazsa pencere açık kalsın, tekrar denenebilsin.
            _restarting = false;
            RestartBtn.IsEnabled = true;
            RestartBtn.Content = "🔄  Tekrar Dene";
        }
    }
}
