using System.Windows;
using System.Windows.Input;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.Views;

/// <summary>
/// Şube kurulum sihirbazı: Admin şifresi (sunucuda doğrulanır) → şube listesi → seçim ayar dosyasına yazılır.
/// İlk açılışta (bu PC'de şube tanımlı değilken) ve Ayarlar → "Şubeyi değiştir" ile açılır.
/// DialogResult = true ise seçim yazılmıştır; çağıran uygulamayı yeniden başlatmalıdır.
/// </summary>
public partial class BranchSetupWindow : Window
{
    private readonly BranchSetupService _setup;
    private readonly string? _currentBranchId;
    private string? _token;
    private string? _tempToken;
    private int _gateRequest;   // hızlı şube değişiminde eski kapı yanıtını yok saymak için

    /// <summary>Kapı seçicideki "kapı yok" satırı.</summary>
    private static readonly BranchSetupService.SetupGate NoGate = new("", "Tek kapı (tüm şube kameraları)", "");

    public BranchSetupService.SetupBranch? SelectedBranch { get; private set; }

    /// <param name="currentBranchId">"Şubeyi değiştir" modunda mevcut şube (listede ön seçili gelir); ilk kurulumda null.</param>
    public BranchSetupWindow(BranchSetupService setup, string? currentBranchId = null)
    {
        InitializeComponent();
        _setup = setup;
        _currentBranchId = currentBranchId;

        if (currentBranchId is not null)
        {
            Title = "ParkNet Şube Değiştir";
            TitleText.Text = "Şubeyi Değiştir";
            IntroText.Text = "Bu bilgisayarın şubesini değiştirmek için Admin hesabıyla giriş yapın.";
            ApplyBtn.Content = "ŞUBEYİ DEĞİŞTİR";
        }
        ServerText.Text = $"Sunucu: {_setup.BaseUrl}";
        Loaded += (_, _) => UserBox.Focus();
    }

    private void ShowStep(UIElement panel)
    {
        CredentialPanel.Visibility = panel == CredentialPanel ? Visibility.Visible : Visibility.Collapsed;
        OtpPanel.Visibility = panel == OtpPanel ? Visibility.Visible : Visibility.Collapsed;
        BranchPanel.Visibility = panel == BranchPanel ? Visibility.Visible : Visibility.Collapsed;
    }

    private void SetError(string? text)
    {
        ErrorTextBlock.Text = text ?? "";
        ErrorBorder.Visibility = string.IsNullOrEmpty(text) ? Visibility.Collapsed : Visibility.Visible;
    }

    /// <summary>İşi meşgul göstergesiyle çalıştırır; hata olursa ekranda gösterir.</summary>
    private async Task RunAsync(Func<Task> work)
    {
        if (Busy.IsActive) return;
        SetError(null);
        Busy.IsActive = true;
        try { await work(); }
        catch (Exception ex) { SetError(ex.Message); }
        finally { Busy.IsActive = false; }
    }

    private async void Login_Click(object sender, RoutedEventArgs e) => await LoginAsync();

    private async void Credential_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) await LoginAsync();
    }

    private Task LoginAsync() => RunAsync(async () =>
    {
        var user = UserBox.Text.Trim();
        var pass = PasswordBox.Password;
        if (user.Length == 0 || pass.Length == 0)
            throw new InvalidOperationException("Kullanıcı adı ve şifre gerekli");

        var result = await _setup.LoginAdminAsync(user, pass);
        if (result.RequiresOtp)
        {
            _tempToken = result.TempToken;
            PhoneRun.Text = result.PhoneMasked ?? "";
            OtpBox.Text = "";
            ShowStep(OtpPanel);
            OtpBox.Focus();
            return;
        }
        await LoadBranchesAsync(result.Token!);
    });

    private async void VerifyOtp_Click(object sender, RoutedEventArgs e) => await VerifyOtpAsync();

    private async void Otp_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) await VerifyOtpAsync();
    }

    private Task VerifyOtpAsync() => RunAsync(async () =>
    {
        var code = OtpBox.Text.Trim();
        if (code.Length == 0 || _tempToken is null) throw new InvalidOperationException("SMS kodunu girin");
        var token = await _setup.VerifyOtpAsync(_tempToken, code);
        await LoadBranchesAsync(token);
    });

    private async Task LoadBranchesAsync(string token)
    {
        var branches = await _setup.GetBranchesAsync(token);
        if (branches.Count == 0)
            throw new InvalidOperationException("Sunucuda tanımlı şube yok. Önce web panelden şube oluşturun.");

        _token = token;
        PasswordBox.Clear();
        BranchList.ItemsSource = branches;
        BranchList.SelectedItem = branches.FirstOrDefault(b => string.Equals(b.Id, _currentBranchId, StringComparison.OrdinalIgnoreCase));
        ShowStep(BranchPanel);
        BranchList.Focus();
    }

    private async void BranchList_SelectionChanged(object sender, System.Windows.Controls.SelectionChangedEventArgs e)
    {
        var branch = BranchList.SelectedItem as BranchSetupService.SetupBranch;
        ApplyBtn.IsEnabled = branch is not null;
        GatePanel.Visibility = Visibility.Collapsed;
        GateCombo.ItemsSource = null;
        if (branch is null || _token is null) return;

        var request = ++_gateRequest;
        var gates = await _setup.GetGatesAsync(_token, branch.Id);
        if (request != _gateRequest) return;   // bu arada başka şube seçildi

        // Birden fazla kapı varsa hangisi olduğu sorulur; tek kapılı/kapısız şubede soru çıkmaz.
        if (gates.Count > 1)
        {
            var items = new List<BranchSetupService.SetupGate> { NoGate };
            items.AddRange(gates);
            GateCombo.ItemsSource = items;
            GateCombo.SelectedIndex = 0;
            GatePanel.Visibility = Visibility.Visible;
        }
    }

    private void BranchList_MouseDoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (BranchList.SelectedItem is not null) Apply_Click(sender, e);
    }

    private void Apply_Click(object sender, RoutedEventArgs e)
    {
        if (BranchList.SelectedItem is not BranchSetupService.SetupBranch branch) return;
        var gate = GatePanel.Visibility == Visibility.Visible
                   && GateCombo.SelectedItem is BranchSetupService.SetupGate g && g.Id.Length > 0 ? g : null;

        var question = _currentBranchId is null
            ? $"Bu bilgisayar '{branch.Name}' şubesine kurulacak.\n\nDevam edilsin mi?"
            : $"Bu bilgisayarın şubesi '{branch.Name}' olarak değiştirilecek ve uygulama yeniden başlatılacak.\n\nDevam edilsin mi?";
        if (MessageBox.Show(this, question, "Şube Onayı", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes)
            return;

        try
        {
            _setup.Apply(branch, gate);
            SelectedBranch = branch;
            DialogResult = true;
        }
        catch (Exception ex) { SetError($"Ayar dosyası yazılamadı: {ex.Message}"); }
    }

    private void Back_Click(object sender, RoutedEventArgs e)
    {
        _token = null;
        _tempToken = null;
        SetError(null);
        ShowStep(CredentialPanel);
        PasswordBox.Focus();
    }
}
