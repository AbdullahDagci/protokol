namespace ParkNetDesktop.Models;

/// <summary>Oturum kullanıcısı. BranchIds = atanmış tüm şubeler (ADMIN için boş = tüm şubeler);
/// BranchId = eski tek-şube alanı (uyumluluk).</summary>
public record AuthUser(
    string Id,
    string Email,
    string Name,
    string Role,
    string? BranchId,
    string? GateId,
    IReadOnlyList<string> BranchIds)
{
    public bool IsAdmin => Role.Equals("ADMIN", StringComparison.OrdinalIgnoreCase);
}

public record LoginRequest(string Email, string Password);
public record OtpVerifyRequest(string TempToken, string Code);

public record LoginResponse(
    string? Token,
    AuthUser? User,
    bool RequiresOtp,
    string? TempToken,
    string? PhoneMasked);
