using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using ParkNetDesktop.Models;
using ParkNetDesktop.Services;

namespace ParkNetDesktop.ViewModels;

public partial class LoginViewModel : ObservableObject
{
    private readonly AuthService _auth;
    private readonly BranchContext _branchCtx;
    private readonly LocalDb _db;
    private readonly SyncService _sync;

    [ObservableProperty] private string email = "";
    [ObservableProperty] private string password = "";
    [ObservableProperty] private string otpCode = "";
    [ObservableProperty] private string? tempToken;
    [ObservableProperty] private string? phoneMasked;
    [ObservableProperty] private bool isOtpStep;
    [ObservableProperty] private bool isBusy;
    [ObservableProperty] private string? errorText;
    [ObservableProperty] private BranchOption? selectedBranch;

    public IReadOnlyList<BranchOption> AvailableBranches => _branchCtx.AvailableBranches;
    public bool HasMultipleBranches => AvailableBranches.Count > 1;

    public event EventHandler? LoginSucceeded;

    public LoginViewModel(AuthService auth, BranchContext branchCtx, LocalDb db, SyncService sync)
    {
        _auth = auth;
        _branchCtx = branchCtx;
        _db = db;
        _sync = sync;
        // Şube config'ten sabit gelir — kullanıcı seçemez, ilk (tek) şube otomatik atanır
        SelectedBranch = AvailableBranches.FirstOrDefault();
    }

    [RelayCommand]
    private async Task LoginAsync()
    {
        if (SelectedBranch is null)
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
                await FinalizeLoginAsync();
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

    /// <summary>Login başarılı olduğunda: branch yetki kontrolü + branch set + cache sıfırla + opsiyonel sync.</summary>
    private async Task FinalizeLoginAsync()
    {
        if (SelectedBranch is null) { ErrorText = "Şube tanımlı değil (appsettings.json 'Branches')."; return; }
        var user = _auth.CurrentUser;

        // Masaüstü uygulamasına yalnızca Operatör ve Yönetici rolleri girebilir
        if (user is null
            || !(user.Role.Equals("OPERATOR", StringComparison.OrdinalIgnoreCase)
                 || user.Role.Equals("MANAGER", StringComparison.OrdinalIgnoreCase)))
        {
            _auth.Logout();
            ErrorText = "Bu uygulamaya yalnızca Operatör veya Yönetici rolündeki kullanıcılar giriş yapabilir.";
            return;
        }

        // Kullanıcı tek şubeye bağlıysa seçilen şube ile uyuşmalı (online/offline farketmez)
        if (user is not null && !string.IsNullOrEmpty(user.BranchId)
            && !user.BranchId.Equals(SelectedBranch.Id, StringComparison.OrdinalIgnoreCase))
        {
            _auth.Logout();
            ErrorText = $"Kullanıcı '{user.Email}' bu şubeye yetkili değil.";
            return;
        }

        // Aktif şube değiştiyse master cache'i sıfırla — başka şubenin abonesi/tarifesi karışmasın
        var previous = _branchCtx.CurrentBranchId;
        if (previous is not null && previous != SelectedBranch.Id)
        {
            await _db.ResetMasterCacheAsync();
        }

        _branchCtx.SetActive(SelectedBranch);

        // Online'sak yeni şubenin master verisini hemen çek — değilse hiç sorun değil
        try { await _sync.PullMasterDataAsync(); } catch { /* offline ise sessiz geç */ }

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
            await FinalizeLoginAsync();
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
        IsOtpStep = false;
        OtpCode = "";
        TempToken = null;
        PhoneMasked = null;
    }
}
