using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class LoginViewModel : ObservableObject
{
    private readonly AuthService _auth;
    private readonly BranchContext _branchCtx;
    private readonly SyncService _sync;

    // Masaüstü uygulamasına girebilen roller (ADMIN = tüm şubeler; diğerleri yalnız atanmış şubeler)
    private static readonly string[] AllowedRoles = { "ADMIN", "MANAGER", "OPERATOR" };

    [ObservableProperty] private string email = "";
    [ObservableProperty] private string password = "";
    [ObservableProperty] private string otpCode = "";
    [ObservableProperty] private string? tempToken;
    [ObservableProperty] private string? phoneMasked;
    [ObservableProperty] private bool isOtpStep;
    [ObservableProperty] private bool isBranchStep;
    [ObservableProperty] private bool isBusy;
    [ObservableProperty] private string? errorText;
    [ObservableProperty] private BranchOption? selectedBranch;
    [ObservableProperty] private IReadOnlyList<BranchOption> allowedBranches = Array.Empty<BranchOption>();

    /// <summary>Giriş öncesi bilgi: bu PC'deki şube(ler). Seçim, giriş sonrası yalnız yetkili şubeler arasından yapılır.</summary>
    public string PcBranchesLabel => _branchCtx.AllBranches.Count switch
    {
        0 => "Şube tanımlı değil",
        1 => _branchCtx.AllBranches[0].Name,
        var n => $"{n} şube — giriş sonrası seçilir",
    };

    /// <summary>Kimlik adımı görünür mü (OTP ve şube seçimi adımlarında gizli).</summary>
    public bool IsCredentialStep => !IsOtpStep && !IsBranchStep;

    partial void OnIsOtpStepChanged(bool value) => OnPropertyChanged(nameof(IsCredentialStep));
    partial void OnIsBranchStepChanged(bool value) => OnPropertyChanged(nameof(IsCredentialStep));

    public event EventHandler? LoginSucceeded;

    public LoginViewModel(AuthService auth, BranchContext branchCtx, SyncService sync)
    {
        _auth = auth;
        _branchCtx = branchCtx;
        _sync = sync;
    }

    [RelayCommand]
    private async Task LoginAsync()
    {
        if (_branchCtx.AllBranches.Count == 0)
        {
            ErrorText = "Şube tanımlı değil. appsettings.json 'Branches' bölümüne şube ekleyip uygulamayı yeniden başlatın.";
            return;
        }
        if (string.IsNullOrWhiteSpace(Email) || string.IsNullOrWhiteSpace(Password))
        {
            ErrorText = "Kullanıcı adı/e-posta ve şifre gerekli";
            return;
        }

        IsBusy = true; ErrorText = null;
        try
        {
            var resp = await _auth.LoginAsync(Email.Trim(), Password);
            if (resp.RequiresOtp)
            {
                TempToken = resp.TempToken;
                PhoneMasked = resp.PhoneMasked;
                IsOtpStep = true;
            }
            else
            {
                await AuthorizeBranchesAsync();
            }
        }
        catch (Exception ex)
        {
            ErrorText = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    /// <summary>
    /// Kimlik doğrulandıktan sonra (online veya lokal): rol kontrolü + yetkili şubeleri hesapla.
    /// ADMIN → bu PC'deki tüm şubeler; diğer roller → atanmış şubeler ∩ bu PC'nin şubeleri. Kesişim boşsa giriş REDDEDİLİR.
    /// Tek yetkili şube → doğrudan aktif; birden fazla → şube seçimi adımı (yalnız yetkili şubeler listelenir).
    /// </summary>
    private async Task AuthorizeBranchesAsync()
    {
        var user = _auth.CurrentUser;
        if (user is null || !AllowedRoles.Contains(user.Role, StringComparer.OrdinalIgnoreCase))
        {
            _auth.Logout();
            IsOtpStep = false;
            ErrorText = "Bu uygulamaya yalnızca Yönetici veya Operatör rolündeki kullanıcılar giriş yapabilir.";
            return;
        }

        var previous = _branchCtx.CurrentBranchId;
        if (!_branchCtx.SetAllowedFor(user))
        {
            _auth.Logout();
            IsOtpStep = false;
            ErrorText = "Bu kullanıcı bu bilgisayardaki şubelere atanmamış. Şube ataması için sistem yöneticinize başvurun.";
            return;
        }

        var allowed = _branchCtx.AvailableBranches;
        if (allowed.Count == 1)
        {
            await ActivateAsync(allowed[0]);
            return;
        }

        AllowedBranches = allowed;
        SelectedBranch = allowed.FirstOrDefault(b => b.Id == previous) ?? allowed[0];
        IsOtpStep = false;
        IsBranchStep = true;
    }

    [RelayCommand]
    private async Task ConfirmBranchAsync()
    {
        if (SelectedBranch is null) { ErrorText = "Şube seçin"; return; }
        IsBusy = true; ErrorText = null;
        try { await ActivateAsync(SelectedBranch); }
        finally { IsBusy = false; }
    }

    /// <summary>Yetkili şubeyi aktif yapar (BranchContext yetkisizi reddeder) + opsiyonel master pull.</summary>
    private async Task ActivateAsync(BranchOption branch)
    {
        try
        {
            _branchCtx.SetActive(branch);
        }
        catch (Exception ex)
        {
            _auth.Logout();
            IsBranchStep = false;
            ErrorText = ex.Message;
            return;
        }

        // Online'sak şubenin master verisini hemen çek — değilse hiç sorun değil
        try { await _sync.PullMasterDataAsync(); } catch { /* offline ise sessiz geç */ }

        IsBranchStep = false;
        LoginSucceeded?.Invoke(this, EventArgs.Empty);
    }

    [RelayCommand]
    private async Task VerifyOtpAsync()
    {
        if (string.IsNullOrWhiteSpace(OtpCode) || TempToken is null) return;

        IsBusy = true; ErrorText = null;
        try
        {
            await _auth.VerifyOtpAsync(TempToken, OtpCode.Trim());
            await AuthorizeBranchesAsync();
        }
        catch (Exception ex)
        {
            ErrorText = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    [RelayCommand]
    private async Task ResendOtpAsync()
    {
        if (TempToken is null) return;
        IsBusy = true; ErrorText = null;
        try { await _auth.ResendOtpAsync(TempToken); }
        catch (Exception ex) { ErrorText = ex.Message; }
        finally { IsBusy = false; }
    }

    [RelayCommand]
    private void Cancel()
    {
        // Şube seçimi adımından geri dönüş = oturumu kapat (yetki temizlenir)
        if (IsBranchStep) _auth.Logout();
        IsOtpStep = false;
        IsBranchStep = false;
        OtpCode = "";
        TempToken = null;
        PhoneMasked = null;
        AllowedBranches = Array.Empty<BranchOption>();
    }
}
