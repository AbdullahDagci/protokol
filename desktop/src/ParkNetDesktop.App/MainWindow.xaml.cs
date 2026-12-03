using System.Windows;
using ParkNetDesktop.Services;
using ParkNetDesktop.ViewModels;
using ParkNetDesktop.Views;

namespace ParkNetDesktop;

public partial class MainWindow : Window
{
    private readonly AuthService _auth;
    private readonly MainViewModel _vm;

    public MainWindow(MainViewModel vm, AuthService auth)
    {
        InitializeComponent();
        DataContext = vm;
        _auth = auth;
        _vm = vm;
        // Operatör ekranı — sadece ANPR; üst aksiyon barı diğer sayfalara geçişi sağlar
        ContentArea.Content = new AnprView();
    }

    public void NavigateTo(string target)
    {
        ContentArea.Content = target switch
        {
            "Subscribers"   => new SubscribersView(),
            "FreePlates"    => new FreePlatesView(),
            "Tariffs"       => new TariffsView(),
            "Reports"       => new ReportsView(),
            "ControlCenter" => new ControlCenterView(),
            "Blacklist"     => new BlacklistView(),
            "Anpr"          => new AnprView(),
            _               => ContentArea.Content,
        };
        // Ana ekran (Anpr) dışındaki tüm ekranlarda geri çubuğunu göster
        BackBar.Visibility = target == "Anpr" ? Visibility.Collapsed : Visibility.Visible;
    }

    private void Back_Click(object sender, RoutedEventArgs e) => NavigateTo("Anpr");

    public void InvokeLogout()
    {
        // ShutdownMode'u geçici olarak kapat — main window close olunca app ölmesin
        var prevMode = Application.Current.ShutdownMode;
        Application.Current.ShutdownMode = ShutdownMode.OnExplicitShutdown;

        _auth.Logout();
        Close();

        var login = App.GetService<LoginWindow>();
        var ok = login.ShowDialog();
        if (ok != true)
        {
            Application.Current.Shutdown();
            return;
        }

        var main = App.GetService<MainWindow>();
        Application.Current.MainWindow = main;
        main.Show();
        Application.Current.ShutdownMode = prevMode;
    }
}
