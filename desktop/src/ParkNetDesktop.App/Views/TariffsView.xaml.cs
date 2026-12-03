using System.Windows.Controls;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class TariffsView : UserControl
{
    public TariffsView()
    {
        InitializeComponent();
        var vm = App.GetService<TariffsViewModel>();
        DataContext = vm;
        Loaded += async (_, _) =>
        {
            Loader.IsActive = true;
            try { await vm.LoadAsync(); }
            finally { Loader.IsActive = false; }
        };
    }
}
