using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

public partial class ThemePickerDialog : Window
{
    private readonly List<(string key, Border card)> _cards = new();

    public ThemePickerDialog()
    {
        InitializeComponent();
        BuildCards();
        HighlightCurrent();
    }

    private static SolidColorBrush B(string hex) => new((Color)ColorConverter.ConvertFromString(hex)!);

    private void BuildCards()
    {
        foreach (var p in ThemeService.Packs)
        {
            var card = new Border
            {
                Width = 150, Height = 96, Margin = new Thickness(6),
                CornerRadius = new CornerRadius(8), Background = B(p.Bg),
                BorderBrush = B("#2a3654"), BorderThickness = new Thickness(2),
                Cursor = Cursors.Hand, Tag = p.Key,
            };
            var sp = new StackPanel { Margin = new Thickness(12) };
            sp.Children.Add(new Border { Height = 24, CornerRadius = new CornerRadius(5), Background = B(p.Accent), Margin = new Thickness(0, 0, 0, 8) });
            sp.Children.Add(new Border { Height = 16, CornerRadius = new CornerRadius(4), Background = B(p.Card), Margin = new Thickness(0, 0, 0, 10) });
            sp.Children.Add(new TextBlock { Text = p.Name, Foreground = Brushes.White, FontSize = 12, FontWeight = FontWeights.SemiBold, HorizontalAlignment = HorizontalAlignment.Center });
            card.Child = sp;
            card.MouseLeftButtonUp += (_, _) =>
            {
                ThemeService.ApplyPack(p.Key);
                ThemeService.Save(p.Key);
                HighlightCurrent();
            };
            _cards.Add((p.Key, card));
            PackPanel.Children.Add(card);
        }
    }

    private void HighlightCurrent()
    {
        foreach (var (key, card) in _cards)
            card.BorderBrush = key == ThemeService.CurrentPack ? Brushes.White : B("#2a3654");
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();
}
