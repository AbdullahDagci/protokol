using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Animation;

namespace ParkNetDesktop.Controls;

/// <summary>
/// Yeniden kullanılabilir "yükleniyor" overlay'i — içeriğin üzerine yarı saydam karartma +
/// ortada dönen halka + mesaj. <see cref="IsActive"/>=true iken görünür, animasyon çalışır ve
/// alttaki içeriğe girişi bloklar; false iken gizlenir ve animasyon durur (CPU harcamaz).
///
/// Kullanım: view kök Grid'inin SON çocuğu olarak ekle (Grid.RowSpan/ColumnSpan="99" ile tüm grid'i kapla),
/// yükleme başında <c>Loader.IsActive = true</c>, finally'de <c>Loader.IsActive = false</c>.
/// </summary>
public partial class LoadingOverlay : UserControl
{
    public LoadingOverlay() => InitializeComponent();

    public static readonly DependencyProperty IsActiveProperty =
        DependencyProperty.Register(nameof(IsActive), typeof(bool), typeof(LoadingOverlay),
            new PropertyMetadata(false, OnIsActiveChanged));

    /// <summary>true → overlay görünür + halka döner + giriş bloklanır.</summary>
    public bool IsActive
    {
        get => (bool)GetValue(IsActiveProperty);
        set => SetValue(IsActiveProperty, value);
    }

    public static readonly DependencyProperty MessageProperty =
        DependencyProperty.Register(nameof(Message), typeof(string), typeof(LoadingOverlay),
            new PropertyMetadata("Yükleniyor...", OnMessageChanged));

    /// <summary>Halkanın altındaki metin (varsayılan "Yükleniyor...").</summary>
    public string Message
    {
        get => (string)GetValue(MessageProperty);
        set => SetValue(MessageProperty, value);
    }

    private static void OnMessageChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
        => ((LoadingOverlay)d).MessageText.Text = (string)e.NewValue;

    private static void OnIsActiveChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        var o = (LoadingOverlay)d;
        var active = (bool)e.NewValue;
        o.Visibility = active ? Visibility.Visible : Visibility.Collapsed;
        var sb = (Storyboard)o.Resources["SpinStoryboard"];
        if (active) sb.Begin(o, true);   // isControllable=true → Stop edilebilir
        else sb.Stop(o);
    }
}
