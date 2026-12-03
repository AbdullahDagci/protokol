using System.Windows;
using System.Windows.Threading;

namespace ParkNetDesktop.Views;

/// <summary>
/// Güncelleme ilerleme penceresi — sağ-alt köşede, fokus çalmayan (ShowActivated=False, Topmost) küçük bir progress bar.
/// UpdateService akışı: ShowFor → SetProgress(0..100) → Complete (başarı; uygulama yeniden başlayana dek açık kalır)
/// veya Done (hata; kapat).
///
/// Çubuk bildirilen değere YUMUŞAKÇA yaklaşır. Velopack ilerlemeyi kesikli bildirir: küçük (delta) paket bir anda iner,
/// ardından paketin yerelde birleştirildiği aşamada bildirim gelmez (çubuk ~%70'te takılı kalırdı). Bildirim gelmeyen
/// aşamada çubuk yavaşça ilerlemeye devam eder; %100'e yalnız iş gerçekten bitince (Complete) ulaşır.
/// </summary>
public partial class UpdateProgressWindow : Window
{
    private const double CreepCeiling = 97;   // bildirim gelmeden çıkılabilecek üst sınır — %100 yalnız Complete ile

    private readonly string _version;
    private readonly DispatcherTimer _timer;
    private double _reported;   // Velopack'in bildirdiği son değer
    private double _shown;      // ekranda gösterilen değer (asla geri gitmez)
    private bool _completed;

    public UpdateProgressWindow(string version)
    {
        InitializeComponent();
        _version = version;
        TitleText.Text = $"⬇  Güncelleme indiriliyor — v{version}";
        Loaded += (_, _) =>
        {
            var wa = SystemParameters.WorkArea;
            Left = wa.Right - Width - 16;
            Top = wa.Bottom - ActualHeight - 16;
        };
        _timer = new DispatcherTimer(DispatcherPriority.Render) { Interval = TimeSpan.FromMilliseconds(40) };
        _timer.Tick += (_, _) => Step();
        _timer.Start();
        Closed += (_, _) => _timer.Stop();
    }

    private void Step()
    {
        if (_shown < _reported)
            _shown += Math.Max(0.4, (_reported - _shown) * 0.12);        // bildirilen değere hızlıca yaklaş
        else if (!_completed && _shown < CreepCeiling)
            _shown += (CreepCeiling - _shown) * 0.004;                   // sessiz aşama: yavaşlayarak ilerle
        _shown = Math.Min(_shown, _completed ? 100 : Math.Max(_reported, CreepCeiling));

        Bar.Value = _shown;
        PctText.Text = $"%{(int)Math.Floor(_shown)}";
    }

    /// <summary>İlerlemeyi (0..100) bildir — herhangi bir thread'den güvenli (UI'a marshal eder).</summary>
    public void SetProgress(int pct)
    {
        if (!Dispatcher.CheckAccess()) { Dispatcher.BeginInvoke(() => SetProgress(pct)); return; }
        if (_completed) return;
        _reported = Math.Max(_reported, Math.Clamp(pct, 0, 100));
    }

    /// <summary>İndirme ve hazırlık bitti: çubuğu %100'e doldur. Pencere açık kalır — uygulama yeniden başlarken kapanır.</summary>
    public void Complete()
    {
        if (!Dispatcher.CheckAccess()) { Dispatcher.Invoke(Complete); return; }
        _completed = true;
        _reported = 100;
        TitleText.Text = $"🔄  v{_version} kuruluyor — uygulama yeniden başlatılıyor…";
    }

    /// <summary>Pencereyi kapat (hata durumunda; herhangi bir thread'den güvenli).</summary>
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
