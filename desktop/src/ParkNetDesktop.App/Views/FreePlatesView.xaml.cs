using System.Windows.Controls;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class FreePlatesView : UserControl
{
    public FreePlatesView()
    {
        InitializeComponent();
        var vm = App.GetService<FreePlatesViewModel>();
        DataContext = vm;
        Loaded += async (_, _) =>
        {
            Loader.IsActive = true;
            try { await vm.LoadAsync(); }
            finally { Loader.IsActive = false; }
        };
    }
}
