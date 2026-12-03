namespace ParkNetDesktop.Models;

public record AuthUser(
    string Id,
    string Email,
    string Name,
    string Role,
    string? BranchId,
    string? GateId);

public record LoginRequest(string Email, string Password);
public record OtpVerifyRequest(string TempToken, string Code);

public record LoginResponse(
    string? Token,
    AuthUser? User,
    bool RequiresOtp,
    string? TempToken,
    string? PhoneMasked);
