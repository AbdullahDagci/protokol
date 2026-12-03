using System.Windows;

namespace ParkNetDesktop.Views;

/// <summary>
/// Bir UserControl'ü (Aboneler / Kara Liste / Ücretsiz Plakalar) modal pencere olarak barındırır.
/// View'ler kendi verisini Loaded'da yükler; burada yalnızca host + başlık.
/// </summary>
public partial class ModalHostWindow : Window
{
    public ModalHostWindow(object content, string title)
    {
        InitializeComponent();
        Title = title;
        Host.Content = content;
    }
}
