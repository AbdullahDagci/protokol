using System.Windows;

namespace ParkNetDesktop.Views;

/// <summary>
/// Güncelleme indirme ilerleme penceresi — sağ-alt köşede, fokus çalmayan (ShowActivated=False, Topmost)
/// küçük bir progress bar. UpdateService indirme sırasında ShowFor → SetProgress(0..100) → Done akışıyla kullanır.
/// </summary>
public partial class UpdateProgressWindow : Window
{
    public UpdateProgressWindow(string version)
    {
        InitializeComponent();
        TitleText.Text = $"⬇  Güncelleme indiriliyor — v{version}";
        Loaded += (_, _) =>
        {
            var wa = SystemParameters.WorkArea;
            Left = wa.Right - Width - 16;
            Top = wa.Bottom - ActualHeight - 16;
        };
    }

    /// <summary>İlerlemeyi (0..100) güncelle — herhangi bir thread'den güvenli (UI'a marshal eder).</summary>
    public void SetProgress(int pct)
    {
        if (!Dispatcher.CheckAccess()) { Dispatcher.Invoke(() => SetProgress(pct)); return; }
        if (pct < 0) pct = 0; if (pct > 100) pct = 100;
        Bar.Value = pct;
        PctText.Text = $"%{pct}";
    }

    /// <summary>İndirme bitti — pencereyi kapat (herhangi bir thread'den güvenli).</summary>
    public void Done()
    {
        if (!Dispatcher.CheckAccess()) { Dispatcher.Invoke(Done); return; }
        try { Close(); } catch { }
    }

    /// <summary>UI thread'e geçip pencereyi oluşturur+gösterir ve örneği döner.</summary>
    public static UpdateProgressWindow ShowFor(string version)
    {
        UpdateProgressWindow? win = null;
        var app = Application.Current;
        app.Dispatcher.Invoke(() =>
        {
            win = new UpdateProgressWindow(version);
            try { if (app.MainWindow is { IsVisible: true } mw) win.Owner = mw; } catch { }
            win.Show();
        });
        return win!;
    }
}
