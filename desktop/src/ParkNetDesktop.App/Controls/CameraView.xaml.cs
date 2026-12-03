using System.Windows;
using System.Windows.Controls;
using LibVLCSharp.Shared;

namespace ParkNetDesktop.Controls;

/// <summary>
/// Hikvision RTSP canlı görüntü oynatıcı.
/// Url ve LabelText property'lerini set et — VLC otomatik bağlanır.
/// </summary>
public partial class CameraView : UserControl
{
    private LibVLC? _libvlc;
    private MediaPlayer? _player;
    private static bool _vlcInitialized;

    public static readonly DependencyProperty UrlProperty =
        DependencyProperty.Register(nameof(Url), typeof(string), typeof(CameraView),
            new PropertyMetadata(null, OnUrlChanged));

    public static readonly DependencyProperty LabelTextProperty =
        DependencyProperty.Register(nameof(LabelText), typeof(string), typeof(CameraView),
            new PropertyMetadata("—", OnLabelChanged));

    public string? Url
    {
        get => (string?)GetValue(UrlProperty);
        set => SetValue(UrlProperty, value);
    }

    public string LabelText
    {
        get => (string)GetValue(LabelTextProperty);
        set => SetValue(LabelTextProperty, value);
    }

    public CameraView()
    {
        InitializeComponent();
        // VLC default'ta source AR'ı korur → hücre vs source oranı farklıysa letterbox/pillarbox.
        // AspectRatio'yu hücre boyutuna eşitleyerek videoyu kenar siyahlığı olmadan doldurtuyoruz.
        SizeChanged += (_, _) => ApplyAspectRatioToFill();
    }

    private void ApplyAspectRatioToFill()
    {
        if (_player is null) return;
        var w = (int)Math.Max(1, ActualWidth);
        var h = (int)Math.Max(1, ActualHeight);
        try { _player.AspectRatio = $"{w}:{h}"; } catch { }
    }

    private static void OnUrlChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (d is CameraView view) view.Reload();
    }

    private static void OnLabelChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (d is CameraView view) view.Label.Text = (string?)e.NewValue ?? "—";
    }

    private void VideoView_Loaded(object sender, RoutedEventArgs e)
    {
        if (!_vlcInitialized)
        {
            Core.Initialize();
            _vlcInitialized = true;
        }

        // 1080p main stream için: daha geniş buffer + HW decode + ses kapalı
        // Trade-off: ~1.5sn gecikme ama akıcı görüntü ve daha düşük CPU
        _libvlc = new LibVLC(
            "--network-caching=1500",
            "--live-caching=1500",
            "--rtsp-tcp",
            "--avcodec-hw=any",            // DXVA2/D3D11VA donanım hızlandırma
            "--no-audio",                  // güvenlik kamerası — ses gereksiz
            "--no-snapshot-preview",
            "--quiet"
        );
        _player = new MediaPlayer(_libvlc);
        VideoView.MediaPlayer = _player;
        Reload();
    }

    private void VideoView_Unloaded(object sender, RoutedEventArgs e)
    {
        try
        {
            _player?.Stop();
            _player?.Dispose();
            _libvlc?.Dispose();
        }
        catch { }
        _player = null;
        _libvlc = null;
    }

    private void Reload()
    {
        if (_player is null || _libvlc is null) return;
        if (string.IsNullOrWhiteSpace(Url)) return;

        try
        {
            using var media = new Media(_libvlc, new Uri(Url));
            _player.Play(media);
            ApplyAspectRatioToFill();
            ErrorText.Visibility = Visibility.Collapsed;
        }
        catch (Exception ex)
        {
            ErrorText.Text = $"Bağlantı hatası: {ex.Message}";
            ErrorText.Visibility = Visibility.Visible;
        }
    }
}
