using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Cloud backend ile haberleşme — Sync API endpoint'lerini kullanır.
/// </summary>
public class ApiClient
{
    private readonly HttpClient _http;
    private readonly ILogger<ApiClient> _log;
    private readonly BranchContext _branchCtx;

    public string BaseUrl { get; }

    /// <summary>Aktif şube id. Login öncesi erişilirse exception fırlatır.</summary>
    private string _branchId =>
        _branchCtx.CurrentBranchId
        ?? throw new InvalidOperationException("Aktif şube yok — login yapılmadan API çağrısı yapılamaz");

    public ApiClient(IConfiguration config, BranchContext branchCtx, ILogger<ApiClient> log)
    {
        _log = log;
        _branchCtx = branchCtx;
        BaseUrl     = config["Cloud:BaseUrl"] ?? throw new InvalidOperationException("Cloud:BaseUrl yok");
        var apiKey  = config["Cloud:SyncApiKey"] ?? throw new InvalidOperationException("Cloud:SyncApiKey yok");

        _http = new HttpClient { BaseAddress = new Uri(BaseUrl), Timeout = TimeSpan.FromSeconds(30) };
        _http.DefaultRequestHeaders.Add("x-api-key", apiKey);
    }

    /// <summary>
    /// User-scope JWT token'ı set eder (login sonrası).
    /// </summary>
    public void SetBearer(string? jwt)
    {
        _http.DefaultRequestHeaders.Authorization = string.IsNullOrEmpty(jwt)
            ? null
            : new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", jwt);
    }

    /// <summary>
    /// Gözle çağrılabilen iç HTTP client — özel endpoint'ler için.
    /// </summary>
    public HttpClient Http => _http;

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        // Prisma Decimal alanları JSON'da string ("1" gibi) gelir — number olarak parse et
        NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.AllowReadingFromString,
        Converters = { new UtcToLocalDateTimeConverter() },
    };

    /// <summary>
    /// Backend tarihleri UTC ("...Z") döner; UI DateTime'ı dönüştürmeden bastığı için
    /// deserialize anında yerel saate çevrilir (aksi halde geçiş listesi 3 saat geri görünür).
    /// </summary>
    private sealed class UtcToLocalDateTimeConverter : System.Text.Json.Serialization.JsonConverter<DateTime>
    {
        public override DateTime Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            var dt = reader.GetDateTime();
            return dt.Kind == DateTimeKind.Utc ? dt.ToLocalTime() : dt;
        }

        public override void Write(Utf8JsonWriter writer, DateTime value, JsonSerializerOptions options)
            => writer.WriteStringValue(value);
    }

    public async Task<List<FreePlateDto>> GetFreePlatesForCacheAsync(string branchId, CancellationToken ct = default)
    {
        var list = await _http.GetFromJsonAsync<List<FreePlateDto>>($"/api/sync/free-plates/{branchId}", JsonOpts, ct);
        return list ?? new();
    }

    public async Task<List<CameraDto>> GetCamerasAsync(CancellationToken ct = default)
    {
        var list = await _http.GetFromJsonAsync<List<CameraDto>>($"/api/sync/cameras/{_branchId}", JsonOpts, ct);
        return list ?? new();
    }

    /// <summary>Şubeye atanmış + ADMIN kullanıcıları (BCrypt hash + branchIds dahil) çeker — offline login için users_local'a yazılır.
    /// Best-effort: eski backend'de endpoint yoksa boş liste döner (mevcut "ilk online login" yöntemi sürer).</summary>
    public async Task<List<UserCacheDto>> GetUsersForCacheAsync(string branchId, CancellationToken ct = default)
    {
        try
        {
            var list = await _http.GetFromJsonAsync<List<UserCacheDto>>($"/api/sync/users/{branchId}", JsonOpts, ct);
            return list ?? new();
        }
        catch (Exception ex)
        {
            _log.LogDebug("[Api] kullanıcı cache alınamadı ({t}: {m})", ex.GetType().Name, ex.Message);
            return new();
        }
    }

    public async Task<List<BlacklistDto>> GetBlacklistForCacheAsync(string branchId, CancellationToken ct = default)
    {
        var list = await _http.GetFromJsonAsync<List<BlacklistDto>>($"/api/sync/blacklist/{branchId}", JsonOpts, ct);
        return list ?? new();
    }

    /// <summary>Lokal yönetilen kara liste kayıtlarını backend'e push eder (best-effort).</summary>
    public async Task<bool> PushBlacklistAsync(string branchId, IEnumerable<object> items, CancellationToken ct = default)
    {
        try
        {
            var payload = new { branchId, items };
            var resp = await _http.PostAsJsonAsync("/api/sync/blacklist", payload, JsonOpts, ct);
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Api] PushBlacklist hatası: {msg}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// Offline biriken giriş/çıkış işlemlerini cloud'a gönderir. branchId = kaydın AİT OLDUĞU şube
    /// (aktif şube değil) — başka şubede oluşmuş kayıt yanlış şubeye yazılmasın.
    /// </summary>
    public async Task<SyncResult> PushTransactionsAsync(string branchId, IEnumerable<object> transactions, CancellationToken ct = default)
    {
        var payload = new { branchId, transactions };
        var resp = await _http.PostAsJsonAsync("/api/sync/transactions", payload, JsonOpts, ct);
        resp.EnsureSuccessStatusCode();
        var result = await resp.Content.ReadFromJsonAsync<SyncResult>(JsonOpts, ct);
        return result ?? new SyncResult(false, 0, 0, 0);
    }

    /// <summary>Geriye dönük ANPR fotoğrafı gönderir (mevcut kayıtlara plaka+giriş zamanıyla bağlanır).
    /// Best-effort: backend /api/sync/backfill-images yoksa false döner, çağıran image_synced=0 bırakır.</summary>
    public async Task<bool> PushImageBackfillAsync(string branchId, IEnumerable<object> images, CancellationToken ct = default)
    {
        try
        {
            var payload = new { branchId, images };
            var resp = await _http.PostAsJsonAsync("/api/sync/backfill-images", payload, JsonOpts, ct);
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Api] PushImageBackfill hatası: {msg}", ex.Message);
            return false;
        }
    }

    // ========== JWT-protected endpoints (kullanıcı oturumu sonrası) ==========

    public async Task<List<FreePlateFull>> GetFreePlatesFullAsync(CancellationToken ct = default)
    {
        var resp = await _http.GetFromJsonAsync<List<FreePlateFull>>($"/api/free-plates?branchId={_branchId}", JsonOpts, ct);
        return resp ?? new();
    }

    public async Task<bool> EditPlateAsync(string vehicleLogId, string newPlate, CancellationToken ct = default)
    {
        var resp = await _http.PutAsJsonAsync("/api/vehicles/edit-plate", new { vehicleLogId, newPlateNumber = newPlate }, JsonOpts, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var body = await resp.Content.ReadAsStringAsync(ct);
            _log.LogWarning("[Api] edit-plate {code}: {body}", (int)resp.StatusCode, body);
        }
        return resp.IsSuccessStatusCode;
    }

    /// <summary>
    /// Bugünün özet istatistikleri (/api/dashboard/stats — date range yok, sadece today).
    /// </summary>
    public async Task<DashboardStats?> GetDashboardStatsAsync(CancellationToken ct = default)
    {
        return await _http.GetFromJsonAsync<DashboardStats>($"/api/dashboard/stats?branchId={_branchId}", JsonOpts, ct);
    }

    /// <summary>Backend'de yeni şube oluşturur — UUID auto-generated, dönen kayıt local cache'e yazılır.</summary>
    public async Task<(bool ok, string? error, string? id, string? name)> CreateBranchAsync(
        string name, string address, int capacity, string? city = null, string? district = null,
        CancellationToken ct = default)
    {
        try
        {
            var body = new Dictionary<string, object?>
            {
                ["name"] = name,
                ["address"] = address,
                ["capacity"] = capacity,
            };
            if (!string.IsNullOrEmpty(city)) body["city"] = city;
            if (!string.IsNullOrEmpty(district)) body["district"] = district;

            var resp = await _http.PostAsJsonAsync("/api/branches", body, JsonOpts, ct);
            var text = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
            {
                try { var jd = JsonDocument.Parse(text); return (false, jd.RootElement.TryGetProperty("error", out var e) ? e.GetString() : text, null, null); }
                catch { return (false, text, null, null); }
            }
            var jd2 = JsonDocument.Parse(text);
            return (true, null,
                jd2.RootElement.TryGetProperty("id", out var id) ? id.GetString() : null,
                jd2.RootElement.TryGetProperty("name", out var nm) ? nm.GetString() : name);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Api] CreateBranch hatası");
            return (false, ex.Message, null, null);
        }
    }

    public async Task<(bool ok, string? error)> UpdateBranchAsync(string id, string name, CancellationToken ct = default)
    {
        try
        {
            var body = new { name };
            var resp = await _http.PutAsJsonAsync($"/api/branches/{id}", body, JsonOpts, ct);
            if (resp.IsSuccessStatusCode) return (true, null);
            var text = await resp.Content.ReadAsStringAsync(ct);
            try { var jd = JsonDocument.Parse(text); return (false, jd.RootElement.TryGetProperty("error", out var e) ? e.GetString() : text); }
            catch { return (false, text); }
        }
        catch (Exception ex) { return (false, ex.Message); }
    }

    public async Task<(bool ok, string? error)> DeleteBranchAsync(string id, CancellationToken ct = default)
    {
        try
        {
            var resp = await _http.DeleteAsync($"/api/branches/{id}", ct);
            if (resp.IsSuccessStatusCode) return (true, null);
            var text = await resp.Content.ReadAsStringAsync(ct);
            try { var jd = JsonDocument.Parse(text); return (false, jd.RootElement.TryGetProperty("error", out var e) ? e.GetString() : text); }
            catch { return (false, text); }
        }
        catch (Exception ex) { return (false, ex.Message); }
    }

    public async Task<bool> PingAsync(CancellationToken ct = default)
    {
        try
        {
            var r = await _http.GetAsync("/api/health", ct);
            return r.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.LogDebug("[Api] Ping başarısız: {msg}", ex.Message);
            return false;
        }
    }
}

public record SyncResult(bool Success, int Created, int Skipped, int Total);
