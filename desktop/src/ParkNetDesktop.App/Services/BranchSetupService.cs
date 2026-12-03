using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services;

/// <summary>
/// Bu PC'nin şubesini belirleyen kurulum akışı (ilk açılış + "Şubeyi değiştir").
/// Admin kimliği HER ZAMAN sunucuda doğrulanır (lokal kullanıcı cache'i kullanılmaz), şube/kapı listesi
/// sunucudan gelir; seçim %APPDATA% appsettings.json'a yazılır. Değişiklik uygulama yeniden başlayınca etkin olur.
/// Oturum durumuna (AuthService/BranchContext) dokunmaz.
/// </summary>
public class BranchSetupService
{
    private readonly HttpClient _http;
    private readonly AppSettingsService _settings;
    private readonly ILogger<BranchSetupService> _log;

    private static readonly JsonSerializerOptions JsonOpts = new() { PropertyNameCaseInsensitive = true };

    public string BaseUrl { get; }

    public BranchSetupService(IConfiguration config, AppSettingsService settings, ILogger<BranchSetupService> log)
    {
        _settings = settings;
        _log = log;
        BaseUrl = config["Cloud:BaseUrl"] ?? "";
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
        if (Uri.TryCreate(BaseUrl, UriKind.Absolute, out var uri)) _http.BaseAddress = uri;
    }

    public record SetupBranch(string Id, string Name);
    public record SetupGate(string Id, string Name, string BranchId);

    /// <summary>Token doluysa giriş tamam; RequiresOtp ise <see cref="VerifyOtpAsync"/> ile devam edilir.</summary>
    public record AdminLoginResult(string? Token, bool RequiresOtp, string? TempToken, string? PhoneMasked);

    private record LoginRaw(string? Token, UserRaw? User, bool? RequiresOtp, string? TempToken, string? PhoneMasked);
    private record UserRaw(string? Role);
    private record BranchRaw(string? Id, string? Name);
    private record GateRaw(string? Id, string? Name, string? BranchId);

    public async Task<AdminLoginResult> LoginAdminAsync(string identifier, string password, CancellationToken ct = default)
    {
        var raw = await PostAsync("/api/auth/login", new { email = identifier, password }, ct);
        if (raw.RequiresOtp == true)
            return new AdminLoginResult(null, true, raw.TempToken, raw.PhoneMasked);
        return new AdminLoginResult(RequireAdminToken(raw), false, null, null);
    }

    public async Task<string> VerifyOtpAsync(string tempToken, string code, CancellationToken ct = default)
    {
        var raw = await PostAsync("/api/auth/verify-otp", new { tempToken, code }, ct);
        return RequireAdminToken(raw);
    }

    public async Task<List<SetupBranch>> GetBranchesAsync(string token, CancellationToken ct = default)
    {
        var list = await GetAsync<List<BranchRaw>>("/api/branches", token, ct) ?? new();
        return list
            .Where(b => !string.IsNullOrWhiteSpace(b.Id) && !string.IsNullOrWhiteSpace(b.Name))
            .Select(b => new SetupBranch(b.Id!, b.Name!))
            .OrderBy(b => b.Name, StringComparer.CurrentCultureIgnoreCase)
            .ToList();
    }

    /// <summary>Şubenin kapıları. Liste alınamazsa boş döner (tek kapı modu) — kapı seçimi opsiyoneldir.</summary>
    public async Task<List<SetupGate>> GetGatesAsync(string token, string branchId, CancellationToken ct = default)
    {
        try
        {
            var list = await GetAsync<List<GateRaw>>($"/api/gates?branchId={Uri.EscapeDataString(branchId)}", token, ct) ?? new();
            return list
                .Where(g => !string.IsNullOrWhiteSpace(g.Id) && string.Equals(g.BranchId, branchId, StringComparison.OrdinalIgnoreCase))
                .Select(g => new SetupGate(g.Id!, g.Name ?? "", g.BranchId!))
                .ToList();
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Setup] Kapı listesi alınamadı: {msg}", ex.Message);
            return new();
        }
    }

    /// <summary>Seçimi ayar dosyasına yazar: bu PC yalnız seçilen şubeye hizmet verir. Kapı null = tek kapı modu.</summary>
    public void Apply(SetupBranch branch, SetupGate? gate)
    {
        _settings.UpdateBranches(new[] { (branch.Id, branch.Name) });
        _settings.UpdateAndSave(new Dictionary<string, object?>
        {
            ["Gate:Id"] = gate?.Id ?? "",
            ["Gate:Name"] = gate?.Name ?? "",
            // Kapıya özel kamera filtresi önceki şubeye aitti — temizle (gerekirse Ayarlar'dan yeniden girilir)
            ["Gate:CameraIps"] = Array.Empty<string>(),
        });
        _log.LogInformation("[Setup] Şube ayarlandı: {name} ({id}), kapı: {gate}", branch.Name, branch.Id, gate?.Name ?? "tek kapı");
    }

    private static string RequireAdminToken(LoginRaw raw)
    {
        if (string.IsNullOrEmpty(raw.Token) || raw.User is null)
            throw new InvalidOperationException("Sunucudan geçersiz yanıt alındı.");
        if (!string.Equals(raw.User.Role, "ADMIN", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Şube kurulumu yalnızca Admin hesabıyla yapılabilir.");
        return raw.Token;
    }

    private async Task<LoginRaw> PostAsync(string path, object body, CancellationToken ct)
    {
        EnsureConfigured();
        try
        {
            using var resp = await _http.PostAsJsonAsync(path, body, ct);
            if (!resp.IsSuccessStatusCode)
                throw new InvalidOperationException(ParseError(await resp.Content.ReadAsStringAsync(ct)) ?? $"Sunucu hatası (HTTP {(int)resp.StatusCode})");
            return await resp.Content.ReadFromJsonAsync<LoginRaw>(JsonOpts, ct)
                   ?? throw new InvalidOperationException("Sunucudan boş yanıt alındı.");
        }
        catch (HttpRequestException) { throw Unreachable(); }
        catch (TaskCanceledException) { throw Unreachable(); }
    }

    private async Task<T?> GetAsync<T>(string path, string token, CancellationToken ct)
    {
        EnsureConfigured();
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, path);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var resp = await _http.SendAsync(req, ct);
            if (!resp.IsSuccessStatusCode)
                throw new InvalidOperationException(ParseError(await resp.Content.ReadAsStringAsync(ct)) ?? $"Sunucu hatası (HTTP {(int)resp.StatusCode})");
            return await resp.Content.ReadFromJsonAsync<T>(JsonOpts, ct);
        }
        catch (HttpRequestException) { throw Unreachable(); }
        catch (TaskCanceledException) { throw Unreachable(); }
    }

    private void EnsureConfigured()
    {
        if (_http.BaseAddress is null)
            throw new InvalidOperationException("Sunucu adresi tanımlı değil (appsettings.json → Cloud:BaseUrl).");
    }

    private InvalidOperationException Unreachable() =>
        new($"Sunucuya ulaşılamıyor ({BaseUrl}). İnternet bağlantısını kontrol edip tekrar deneyin.");

    private static string? ParseError(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.TryGetProperty("error", out var e) ? e.GetString() : null;
        }
        catch { return null; }
    }
}
