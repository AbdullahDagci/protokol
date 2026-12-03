using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace ParkNetDesktop.Controls;

/// <summary>
/// Bir &lt;Image&gt;'a fare tekerleği zoom (imlece doğru) + sürükle-pan + çift tık sıfırla davranışı ekler.
/// Kullanım (XAML): &lt;Image ... ctrl:ImageZoom.Enabled="True"/&gt;
/// RenderTransform yoksa otomatik [Scale, Translate] TransformGroup kurulur.
/// Görselin kutu dışına taşmaması için kapsayan öğede ClipToBounds="True" önerilir.
/// </summary>
public static class ImageZoom
{
    private const double MinScale = 1.0, MaxScale = 8.0, ZoomStep = 1.2;

    public static readonly DependencyProperty EnabledProperty =
        DependencyProperty.RegisterAttached("Enabled", typeof(bool), typeof(ImageZoom),
            new PropertyMetadata(false, OnEnabledChanged));

    public static bool GetEnabled(DependencyObject d) => (bool)d.GetValue(EnabledProperty);
    public static void SetEnabled(DependencyObject d, bool v) => d.SetValue(EnabledProperty, v);

    private sealed class DragState { public bool Dragging; public Point Start; public double X, Y; }
    private static readonly ConditionalWeakTable<Image, DragState> _state = new();

    private static void OnEnabledChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (d is not Image img) return;
        if ((bool)e.NewValue)
        {
            img.RenderTransformOrigin = new Point(0, 0);
            EnsureTransform(img);
            img.MouseWheel += OnWheel;
            img.MouseLeftButtonDown += OnDown;
            img.MouseLeftButtonUp += OnUp;
            img.MouseMove += OnMove;
        }
        else
        {
            img.MouseWheel -= OnWheel;
            img.MouseLeftButtonDown -= OnDown;
            img.MouseLeftButtonUp -= OnUp;
            img.MouseMove -= OnMove;
        }
    }

    private static (ScaleTransform scale, TranslateTransform translate) EnsureTransform(Image img)
    {
        if (img.RenderTransform is TransformGroup g && g.Children.Count >= 2
            && g.Children[0] is ScaleTransform s0 && g.Children[1] is TranslateTransform t0)
            return (s0, t0);
        var s = new ScaleTransform(1, 1);
        var t = new TranslateTransform();
        var grp = new TransformGroup();
        grp.Children.Add(s);
        grp.Children.Add(t);
        img.RenderTransform = grp;
        return (s, t);
    }

    // Sürükleme için sabit referans (görselin kendisi RenderTransform ile kaydığından parent kullanılır)
    private static IInputElement Reference(Image img) => (img.Parent as IInputElement) ?? img;

    private static void OnWheel(object sender, MouseWheelEventArgs e)
    {
        var img = (Image)sender;
        var (scale, translate) = EnsureTransform(img);
        var p = e.GetPosition(img);  // imlecin görsel-yerel (transform öncesi) noktası
        var s0 = scale.ScaleX;
        var s1 = Math.Clamp(s0 * (e.Delta > 0 ? ZoomStep : 1.0 / ZoomStep), MinScale, MaxScale);
        if (Math.Abs(s1 - s0) < 1e-6) return;

        scale.ScaleX = s1; scale.ScaleY = s1;
        // İmlecin altındaki nokta sabit kalsın (sıra Scale→Translate, origin 0,0): t1 = t0 + (s0-s1)*p
        translate.X += (s0 - s1) * p.X;
        translate.Y += (s0 - s1) * p.Y;
        if (s1 <= MinScale) { translate.X = 0; translate.Y = 0; }  // tam uzaklaşınca pan sıfırla
        e.Handled = true;
    }

    private static void OnDown(object sender, MouseButtonEventArgs e)
    {
        var img = (Image)sender;
        var (scale, translate) = EnsureTransform(img);

        if (e.ClickCount == 2)  // çift tık → sıfırla
        {
            scale.ScaleX = 1; scale.ScaleY = 1;
            translate.X = 0; translate.Y = 0;
            return;
        }

        var st = _state.GetValue(img, _ => new DragState());
        st.Dragging = true;
        st.Start = e.GetPosition(Reference(img));
        st.X = translate.X;
        st.Y = translate.Y;
        img.CaptureMouse();
        img.Cursor = Cursors.SizeAll;
    }

    private static void OnMove(object sender, MouseEventArgs e)
    {
        var img = (Image)sender;
        if (!_state.TryGetValue(img, out var st) || !st.Dragging) return;
        var (_, translate) = EnsureTransform(img);
        var cur = e.GetPosition(Reference(img));
        translate.X = st.X + (cur.X - st.Start.X);
        translate.Y = st.Y + (cur.Y - st.Start.Y);
    }

    private static void OnUp(object sender, MouseButtonEventArgs e)
    {
        var img = (Image)sender;
        if (_state.TryGetValue(img, out var st)) st.Dragging = false;
        img.ReleaseMouseCapture();
        img.Cursor = Cursors.Arrow;
    }
}
