using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using ParkNetDesktop.ViewModels;

namespace ParkNetDesktop.Views;

public partial class LoginWindow : Window
{
    private readonly LoginViewModel _vm;

    public LoginWindow(LoginViewModel vm)
    {
        InitializeComponent();
        _vm = vm;
        DataContext = vm;
        VersionText.Text = $"Sürüm v{System.Reflection.Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "—"}";
        vm.LoginSucceeded += (_, _) => Dispatcher.Invoke(() => DialogResult = true);
        Loaded += (_, _) =>
        {
            // İlk fokus
            if (_vm.IsOtpStep) OtpBox.Focus();
            else PasswordBox.Focus();
        };
    }

    private void PasswordBox_PasswordChanged(object sender, RoutedEventArgs e)
    {
        if (sender is PasswordBox pb) _vm.Password = pb.Password;
    }

    private async void PasswordBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) await _vm.LoginCommand.ExecuteAsync(null);
    }

    private async void LoginBtn_Click(object sender, RoutedEventArgs e)
    {
        await _vm.LoginCommand.ExecuteAsync(null);
        if (_vm.IsOtpStep) Dispatcher.BeginInvoke(() => OtpBox.Focus());
    }

    private async void VerifyBtn_Click(object sender, RoutedEventArgs e)
    {
        await _vm.VerifyOtpCommand.ExecuteAsync(null);
    }

    private async void OtpBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) await _vm.VerifyOtpCommand.ExecuteAsync(null);
    }

    private async void Resend_Click(object sender, RoutedEventArgs e)
    {
        await _vm.ResendOtpCommand.ExecuteAsync(null);
    }

    private async void ConfirmBranch_Click(object sender, RoutedEventArgs e)
    {
        await _vm.ConfirmBranchCommand.ExecuteAsync(null);
    }

    private void Back_Click(object sender, RoutedEventArgs e)
    {
        _vm.CancelCommand.Execute(null);
    }
}
