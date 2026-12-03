using System.Windows;
using System.Windows.Controls;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class ControlCenterView : UserControl
{
    private readonly ControlCenterViewModel _vm;

    public ControlCenterView()
    {
        InitializeComponent();
        _vm = App.GetService<ControlCenterViewModel>();
        DataContext = _vm;
        Loaded += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        Loader.IsActive = true;
        try { await _vm.LoadAsync(); }
        finally { Loader.IsActive = false; }
    }

    private async void Refresh_Click(object sender, RoutedEventArgs e) => await ReloadAsync();
}
