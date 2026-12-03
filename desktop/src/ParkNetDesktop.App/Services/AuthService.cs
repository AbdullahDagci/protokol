using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Cloud user-scope authentication. JWT alır, ApiClient'a inject eder.
/// Login → (varsa) OTP → JWT.
/// </summary>
public class AuthService
{
    private readonly HttpClient _http;
    private readonly ILogger<AuthService> _log;
    private readonly ApiClient _api;
    private readonly LocalDb _db;

    public AuthUser? CurrentUser { get; private set; }
    public string? Token { get; private set; }
    public bool IsAuthenticated => CurrentUser is not null;
    public bool IsOfflineSession { get; private set; }

    public event EventHandler? AuthChanged;

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.AllowReadingFromString,
    };

    private readonly List<string> _configBranchIds;

    public AuthService(IConfiguration config, ApiClient api, LocalDb db, ILogger<AuthService> log)
    {
        _log = log;
        _api = api;
        _db = db;
        var baseUrl = config["Cloud:BaseUrl"] ?? "http://offline.local";
        _http = new HttpClient { BaseAddress = new Uri(baseUrl), Timeout = TimeSpan.FromSeconds(8) };
        _configBranchIds = config.GetSection("Branches").GetChildren()
            .Select(s => s["Id"] ?? "")
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .ToList();
    }

    /// <summary>
    /// Login: önce LocalDb users_local kontrolü, başarısızsa backend dener.
    /// Kimlik = kullanıcı adı VEYA e-posta (backend telefonu da kabul eder).
    /// Backend offline ise lokal doğrulama yeterli — desktop tamamen offline çalışabilir.
    /// </summary>
    public async Task<LoginResponse> LoginAsync(string identifier, string password, CancellationToken ct = default)
    {
        // 1. ÖNCE LOKAL CHECK — backend'e gerek olmadan giriş için
        var localUser = await _db.FindUserByIdentifierAsync(identifier);
        if (localUser is not null && BCrypt.Net.BCrypt.Verify(password, localUser.PasswordHash))
        {
            SetAuthOffline(new AuthUser(localUser.Id, localUser.Email, localUser.Name, localUser.Role.ToUpperInvariant(),
                localUser.BranchId, null, AssignedBranches(localUser.BranchIds, localUser.BranchId)));
            _log.LogInformation("[Auth] LOKAL login başarılı: {id} ({role})", identifier, localUser.Role);
            return new LoginResponse(null, CurrentUser, false, null, null);
        }

        // 2. Lokal'de yoksa veya şifre yanlışsa backend dene (online ise + lokal seed yoksa için)
        try
        {
            // Backend email/username/telefon ayrımını kendisi algılar — kimlik iki alanda da gönderilir.
            var resp = await _http.PostAsJsonAsync("/api/auth/login", new { email = identifier, username = identifier, password }, JsonOpts, ct);
            if (resp.IsSuccessStatusCode)
            {
                var raw = await resp.Content.ReadFromJsonAsync<LoginRaw>(JsonOpts, ct)
                          ?? throw new InvalidOperationException("Boş yanıt");

                if (raw.RequiresOtp == true)
                    return new LoginResponse(null, null, true, raw.TempToken, raw.PhoneMasked);

                var token = raw.Token ?? raw.AccessToken;
                if (string.IsNullOrEmpty(token) || raw.User is null)
                    throw new InvalidOperationException("Geçersiz yanıt: token eksik");

                var authUser = ToAuthUser(raw.User);
                SetAuth(token, authUser);

                // Backend'den gelen user'ı lokale yazalım (ileride offline login için)
                try
                {
                    await _db.UpsertUserAsync(new LocalUser
                    {
                        Id = raw.User.Id,
                        Email = authUser.Email,
                        Username = raw.User.Username,
                        Name = raw.User.Name,
                        PasswordHash = BCrypt.Net.BCrypt.HashPassword(password, workFactor: 11),
                        Role = authUser.Role,
                        BranchId = authUser.BranchId,
                        BranchIds = authUser.BranchIds.ToList(),
                        IsActive = true,
                    }, source: "backend");
                }
                catch (Exception ex) { _log.LogWarning(ex, "[Auth] Backend user'ı lokale kaydetme hatası"); }

                return new LoginResponse(token, CurrentUser, false, null, null);
            }
            var err = await resp.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException(ParseError(err) ?? "Kullanıcı adı/e-posta veya şifre hatalı");
        }
        catch (HttpRequestException)
        {
            // Backend ulaşılamıyor ve lokal'de de yok → kullanıcıya net hata
            if (localUser is null)
                throw new InvalidOperationException("Kullanıcı bulunamadı (backend de çevrimdışı). Önce çevrimiçi login yapın veya yerel admin oluşturun.");
            throw new InvalidOperationException("Kullanıcı adı/e-posta veya şifre hatalı");
        }
        catch (TaskCanceledException)
        {
            if (localUser is null)
                throw new InvalidOperationException("Backend zaman aşımı + yerel kullanıcı yok.");
            throw new InvalidOperationException("Kullanıcı adı/e-posta veya şifre hatalı");
        }
    }

    public async Task<LoginResponse> VerifyOtpAsync(string tempToken, string code, CancellationToken ct = default)
    {
        var resp = await _http.PostAsJsonAsync("/api/auth/verify-otp", new { tempToken, code }, JsonOpts, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var err = await resp.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException(ParseError(err) ?? $"HTTP {(int)resp.StatusCode}");
        }
        var raw = await resp.Content.ReadFromJsonAsync<LoginRaw>(JsonOpts, ct)
                  ?? throw new InvalidOperationException("Boş yanıt");
        if (string.IsNullOrEmpty(raw.Token) || raw.User is null)
            throw new InvalidOperationException("OTP doğrulama başarısız");

        SetAuth(raw.Token, ToAuthUser(raw.User));
        return new LoginResponse(raw.Token, CurrentUser, false, null, null);
    }

    public async Task<bool> ResendOtpAsync(string tempToken, CancellationToken ct = default)
    {
        var resp = await _http.PostAsJsonAsync("/api/auth/resend-otp", new { tempToken }, JsonOpts, ct);
        return resp.IsSuccessStatusCode;
    }

    public void Logout()
    {
        Token = null;
        CurrentUser = null;
        _api.SetBearer(null);
        // Branch context'i temizle ki sonraki login farklı şube seçebilsin
        try { App.GetService<BranchContext>().Clear(); } catch { }
        AuthChanged?.Invoke(this, EventArgs.Empty);
    }

    private void SetAuth(string token, AuthUser user)
    {
        Token = token;
        CurrentUser = user;
        IsOfflineSession = false;
        _api.SetBearer(token);
        _log.LogInformation("[Auth] ONLINE giriş başarılı: {email} ({role})", user.Email, user.Role);
        AuthChanged?.Invoke(this, EventArgs.Empty);
    }

    private void SetAuthOffline(AuthUser user)
    {
        Token = null;
        CurrentUser = user;
        IsOfflineSession = true;
        _api.SetBearer(null);
        AuthChanged?.Invoke(this, EventArgs.Empty);
    }

    private AuthUser ToAuthUser(UserRaw u)
    {
        var role = MapRole(u.Role);
        // ADMIN: branchIds boş = tüm şubeler. Diğerleri: atanmış şubeler (eski backend yalnız branchId döner).
        var ids = role == "ADMIN" ? new List<string>() : AssignedBranches(u.BranchIds, u.BranchId);
        return new(u.Id, u.Email ?? u.Username ?? "", u.Name, role, PickBranchId(u), u.GateId, ids);
    }

    /// <summary>Atanmış şube listesi: liste doluysa o; değilse eski tek-şube alanı; ikisi de boşsa boş liste.</summary>
    private static List<string> AssignedBranches(IEnumerable<string>? ids, string? legacyBranchId)
    {
        var list = (ids ?? Enumerable.Empty<string>()).Where(s => !string.IsNullOrWhiteSpace(s))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (list.Count == 0 && !string.IsNullOrWhiteSpace(legacyBranchId)) list.Add(legacyBranchId!);
        return list;
    }

    /// <summary>Yeni ParkNet.Api rol adlarını desktop'ın enum-string rollerine çevirir.</summary>
    private static string MapRole(string role) => role switch
    {
        "SystemAdmin"    => "ADMIN",
        "BranchManager"  => "MANAGER",
        "BranchOperator" => "OPERATOR",
        "Accountancy"    => "MUHASEBE",
        _ => role.ToUpperInvariant(), // eski backend zaten ADMIN/MANAGER/OPERATOR döner
    };

    /// <summary>Eski backend tek branchId, yeni backend branchIds[] döner — config'teki şubeyle eşleşeni seç.</summary>
    private string? PickBranchId(UserRaw u)
    {
        if (!string.IsNullOrEmpty(u.BranchId)) return u.BranchId;
        if (u.BranchIds is not { Count: > 0 }) return null; // atanmış şube yok (ADMIN veya atamasız)
        return u.BranchIds.FirstOrDefault(b => _configBranchIds.Contains(b, StringComparer.OrdinalIgnoreCase))
               ?? u.BranchIds[0];
    }

    private static string? ParseError(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var e)) return e.GetString();
        }
        catch { }
        return null;
    }

    // Token/Email/BranchId = eski Node backend; AccessToken/Username/BranchIds = yeni ParkNet.Api
    private record LoginRaw(string? Token, string? AccessToken, UserRaw? User, bool? RequiresOtp, string? TempToken, string? PhoneMasked);
    private record UserRaw(string Id, string? Email, string? Username, string Name, string Role, string? BranchId, string? GateId, List<string>? BranchIds);
}
