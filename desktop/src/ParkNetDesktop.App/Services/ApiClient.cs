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

    public async Task<List<SubscriberDto>> GetSubscribersForCacheAsync(CancellationToken ct = default)
    {
        var raw = await _http.GetFromJsonAsync<List<SubscriberRaw>>($"/api/sync/subscribers/{_branchId}", JsonOpts, ct);
        return raw?.Select(r => new SubscriberDto(
            r.PlateNumber, r.Name ?? "", DateTime.Parse(r.ValidUntil),
            DateTime.TryParse(r.ValidFrom, out var vf) ? vf : null)).ToList() ?? new();
    }

    public async Task<List<FreePlateDto>> GetFreePlatesForCacheAsync(CancellationToken ct = default)
    {
        var list = await _http.GetFromJsonAsync<List<FreePlateDto>>($"/api/sync/free-plates/{_branchId}", JsonOpts, ct);
        return list ?? new();
    }

    public async Task<List<CameraDto>> GetCamerasAsync(CancellationToken ct = default)
    {
        var list = await _http.GetFromJsonAsync<List<CameraDto>>($"/api/sync/cameras/{_branchId}", JsonOpts, ct);
        return list ?? new();
    }

    /// <summary>Şube + global kullanıcıları (BCrypt hash dahil) çeker — offline login için users_local'a yazılır.
    /// Best-effort: eski backend'de endpoint yoksa boş liste döner (mevcut "ilk online login" yöntemi sürer).</summary>
    public async Task<List<UserCacheDto>> GetUsersForCacheAsync(CancellationToken ct = default)
    {
        try
        {
            var list = await _http.GetFromJsonAsync<List<UserCacheDto>>($"/api/sync/users/{_branchId}", JsonOpts, ct);
            return list ?? new();
        }
        catch (Exception ex)
        {
            _log.LogDebug("[Api] kullanıcı cache alınamadı ({t}: {m})", ex.GetType().Name, ex.Message);
            return new();
        }
    }

    public async Task<List<BlacklistDto>> GetBlacklistForCacheAsync(CancellationToken ct = default)
    {
        var list = await _http.GetFromJsonAsync<List<BlacklistDto>>($"/api/sync/blacklist/{_branchId}", JsonOpts, ct);
        return list ?? new();
    }

    /// <summary>Şube konfigürasyonu (ödeme aktif/fatura/KDV). Eski backend'de endpoint yoksa null döner (cache korunur).</summary>
    public async Task<BranchConfigDto?> GetBranchConfigAsync(CancellationToken ct = default)
    {
        try
        {
            return await _http.GetFromJsonAsync<BranchConfigDto>($"/api/sync/branch-config/{_branchId}", JsonOpts, ct);
        }
        catch (Exception ex)
        {
            // Endpoint yoksa (eski backend) IIS SPA fallback HTML/200 döner → GetFromJsonAsync NotSupportedException
            // fırlatır; 404/timeout da olabilir. Hepsinde best-effort: null dön, cache korunur (default: ödeme açık).
            _log.LogDebug("[Api] branch-config alınamadı ({t}: {m}) — endpoint yok/eski backend, cache korunur", ex.GetType().Name, ex.Message);
            return null;
        }
    }

    /// <summary>Lokal yönetilen kara liste kayıtlarını backend'e push eder (best-effort).</summary>
    public async Task<bool> PushBlacklistAsync(IEnumerable<object> items, CancellationToken ct = default)
    {
        try
        {
            var payload = new { branchId = _branchId, items };
            var resp = await _http.PostAsJsonAsync("/api/sync/blacklist", payload, JsonOpts, ct);
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Api] PushBlacklist hatası: {msg}", ex.Message);
            return false;
        }
    }

    public async Task<List<VehicleLogFull>> GetVehicleLogsAsync(int sinceHours = 48, int limit = 500, CancellationToken ct = default)
    {
        var qs = $"?branchId={_branchId}&limit={limit}&sinceHours={sinceHours}";
        var resp = await _http.GetFromJsonAsync<VehicleLogsWrap>($"/api/vehicles/logs{qs}", JsonOpts, ct);
        return resp?.Logs ?? new();
    }

    private record VehicleLogsWrap(List<VehicleLogFull> Logs, int Total);

    public async Task<List<VehicleInsideDto>> GetVehiclesInsideAsync(CancellationToken ct = default)
    {
        var raw = await _http.GetFromJsonAsync<List<InsideRaw>>($"/api/sync/vehicles-inside/{_branchId}", JsonOpts, ct);
        return raw?.Select(r => new VehicleInsideDto(r.PlateNumber, DateTime.Parse(r.EntryTime))).ToList() ?? new();
    }

    public async Task<TariffDto?> GetTariffAsync(CancellationToken ct = default)
    {
        return await _http.GetFromJsonAsync<TariffDto>($"/api/sync/tariff/{_branchId}", JsonOpts, ct);
    }

    /// <summary>Abonelik tarifelerini (DAILY/WEEKLY/MONTHLY/YEARLY) çeker — operatör offline plan seçimi için cache'lenir.
    /// Best-effort: eski backend'de endpoint yoksa boş liste döner (cache değişmez).</summary>
    public async Task<List<SubscriptionTariff>> GetSubscriptionTariffsAsync(CancellationToken ct = default)
    {
        try
        {
            var list = await _http.GetFromJsonAsync<List<SubscriptionTariff>>($"/api/sync/subscription-tariffs/{_branchId}", JsonOpts, ct);
            return list ?? new();
        }
        catch (Exception ex)
        {
            _log.LogDebug("[Api] abonelik tarifesi alınamadı ({t}: {m}) — endpoint yok/eski backend", ex.GetType().Name, ex.Message);
            return new();
        }
    }

    /// <summary>Abone finansal işlemlerini (yeni/yenileme/tarife değişikliği + POS ödemesi) backend'e push eder (x-api-key).
    /// Idempotent (Payment.transactionId UNIQUE). Backend KISMI başarıda da HTTP 200 + results[] döner; bu yüzden
    /// per-event onayı döndürürüz: backend'in ok:true işaretlediği event id'leri. Transport hatası/endpoint yoksa null
    /// (çağıran HİÇBİRİNİ synced=1 yapmaz → 23:00 fallback). Reddedilen (ok:false) event'ler listede gelmez → synced=0 kalır.</summary>
    public async Task<List<string>?> PushSubscriberEventsAsync(IEnumerable<object> events, CancellationToken ct = default)
    {
        try
        {
            var payload = new { branchId = _branchId, events };
            var resp = await _http.PostAsJsonAsync("/api/sync/subscriber-events", payload, JsonOpts, ct);
            if (!resp.IsSuccessStatusCode) return null;
            var body = await resp.Content.ReadFromJsonAsync<SubscriberEventResult>(JsonOpts, ct);
            return body?.Results?.Where(r => r.Ok && !string.IsNullOrEmpty(r.Id)).Select(r => r.Id!).ToList() ?? new List<string>();
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Api] PushSubscriberEvents hatası: {msg}", ex.Message);
            return null;
        }
    }

    private record SubscriberEventResult(bool Success, List<SubEventResultItem>? Results);
    private record SubEventResultItem(string? Id, bool Ok, string? Error);

    /// <summary>
    /// Offline biriken işlemleri cloud'a gönderir.
    /// </summary>
    public async Task<SyncResult> PushTransactionsAsync(IEnumerable<object> transactions, CancellationToken ct = default)
    {
        var payload = new { branchId = _branchId, transactions };
        var resp = await _http.PostAsJsonAsync("/api/sync/transactions", payload, JsonOpts, ct);
        resp.EnsureSuccessStatusCode();
        var result = await resp.Content.ReadFromJsonAsync<SyncResult>(JsonOpts, ct);
        return result ?? new SyncResult(false, 0, 0, 0);
    }

    /// <summary>Geriye dönük ANPR fotoğrafı gönderir (mevcut kayıtlara plaka+giriş zamanıyla bağlanır).
    /// Best-effort: backend /api/sync/backfill-images yoksa false döner, çağıran image_synced=0 bırakır.</summary>
    public async Task<bool> PushImageBackfillAsync(IEnumerable<object> images, CancellationToken ct = default)
    {
        try
        {
            var payload = new { branchId = _branchId, images };
            var resp = await _http.PostAsJsonAsync("/api/sync/backfill-images", payload, JsonOpts, ct);
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Api] PushImageBackfill hatası: {msg}", ex.Message);
            return false;
        }
    }

    /// <summary>
    /// Lokal yönetilen aboneleri backend'e push eder (x-api-key sync). Best-effort:
    /// backend /api/sync/subscribers endpoint'i yoksa false döner, çağıran synced=0 bırakır.
    /// </summary>
    public async Task<bool> PushSubscribersAsync(IEnumerable<object> subscribers, CancellationToken ct = default)
    {
        try
        {
            var payload = new { branchId = _branchId, subscribers };
            var resp = await _http.PostAsJsonAsync("/api/sync/subscribers", payload, JsonOpts, ct);
            return resp.IsSuccessStatusCode;
        }
        catch (Exception ex)
        {
            _log.LogWarning("[Api] PushSubscribers hatası: {msg}", ex.Message);
            return false;
        }
    }

    // ========== JWT-protected endpoints (kullanıcı oturumu sonrası) ==========

    public async Task<List<SubscriberFull>> GetSubscribersAsync(CancellationToken ct = default)
    {
        var resp = await _http.GetFromJsonAsync<SubscriberListWrap>($"/api/subscribers?branchId={_branchId}", JsonOpts, ct);
        return resp?.Subscribers ?? new();
    }

    public async Task<List<FreePlateFull>> GetFreePlatesFullAsync(CancellationToken ct = default)
    {
        var resp = await _http.GetFromJsonAsync<List<FreePlateFull>>($"/api/free-plates?branchId={_branchId}", JsonOpts, ct);
        return resp ?? new();
    }

    public async Task<List<TariffFull>> GetTariffsAsync(CancellationToken ct = default)
    {
        var resp = await _http.GetFromJsonAsync<List<TariffFull>>($"/api/tariffs", JsonOpts, ct);
        return resp ?? new();
    }

    public async Task<List<AlertItem>> GetAlertsAsync(int limit = 50, CancellationToken ct = default)
    {
        var resp = await _http.GetFromJsonAsync<AlertListWrap>($"/api/control-center/alerts?branchId={_branchId}&limit={limit}", JsonOpts, ct);
        return resp?.Alerts ?? new();
    }

    public async Task<HttpResponseMessage> ManualEntryAsync(string plateNumber, DateTime? entryTime = null, string? notes = null, CancellationToken ct = default)
    {
        var body = new Dictionary<string, object?> { ["branchId"] = _branchId, ["plateNumber"] = plateNumber };
        if (entryTime.HasValue) body["entryTime"] = entryTime.Value.ToUniversalTime().ToString("o");
        if (!string.IsNullOrEmpty(notes)) body["notes"] = notes;
        return await _http.PostAsJsonAsync("/api/vehicles/entry", body, JsonOpts, ct);
    }

    public async Task<HttpResponseMessage> ManualExitAsync(string vehicleLogId, string? exemptionType = null, string? exemptionNote = null, CancellationToken ct = default)
    {
        var body = new Dictionary<string, object?> { ["vehicleLogId"] = vehicleLogId };
        if (!string.IsNullOrEmpty(exemptionType)) body["exemptionType"] = exemptionType;
        if (!string.IsNullOrEmpty(exemptionNote)) body["exemptionNote"] = exemptionNote;
        return await _http.PostAsJsonAsync("/api/vehicles/exit", body, JsonOpts, ct);
    }

    /// <summary>PAYMENT_PENDING/EXITING aracın autoCharge'ını yeniden tetikler.</summary>
    public async Task<HttpResponseMessage> RetryPaymentAsync2(string vehicleLogId, CancellationToken ct = default)
    {
        return await _http.PostAsJsonAsync("/api/control-center/retry-payment", new { vehicleLogId }, JsonOpts, ct);
    }

    public record ExitResponse(string Id, string Status, decimal Amount, int DurationMinutes, bool RequiresPayment, string? ExemptionApplied, string? ExemptionLabel);

    public async Task<(ExitResponse? data, string? error)> ManualExitParsedAsync(string vehicleLogId, string? exemptionType = null, string? exemptionNote = null, CancellationToken ct = default)
    {
        var resp = await ManualExitAsync(vehicleLogId, exemptionType, exemptionNote, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
        {
            try { var jd = JsonDocument.Parse(body); return (null, jd.RootElement.TryGetProperty("error", out var e) ? e.GetString() : body); }
            catch { return (null, body); }
        }
        try
        {
            var jd = JsonDocument.Parse(body);
            var root = jd.RootElement;
            decimal amt = 0; if (root.TryGetProperty("amount", out var a)) { if (a.ValueKind == JsonValueKind.Number) amt = a.GetDecimal(); else if (a.ValueKind == JsonValueKind.String && decimal.TryParse(a.GetString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var ad)) amt = ad; }
            return (new ExitResponse(
                root.TryGetProperty("id", out var id) ? id.GetString() ?? "" : "",
                root.TryGetProperty("status", out var st) ? st.GetString() ?? "" : "",
                amt,
                root.TryGetProperty("durationMinutes", out var dm) && dm.ValueKind == JsonValueKind.Number ? dm.GetInt32() : 0,
                root.TryGetProperty("requiresPayment", out var rp) && rp.ValueKind == JsonValueKind.True,
                root.TryGetProperty("exemptionApplied", out var ea) ? ea.GetString() : null,
                root.TryGetProperty("exemptionLabel", out var el) ? el.GetString() : null
            ), null);
        }
        catch (Exception ex) { return (null, ex.Message); }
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
    /// Harici ödeme kaydı (POS / KentKart / vb.) — autoCharge'a paralel desktop'tan tahsilat.
    /// Backend Payment(method=TEMASSIZ_KART, status=COMPLETED) oluşturur, vehicleLog EXITED,
    /// bariyeri açar ve payment-completed event emit eder.
    /// </summary>
    public async Task<(bool ok, string? error, string? paymentId)> RecordExternalPaymentAsync(
        string vehicleLogId, decimal amount, string paymentMethod, object providerData, CancellationToken ct = default)
    {
        try
        {
            var body = new
            {
                vehicleLogId,
                amount,
                paymentMethod,
                branchId = _branchId,
                providerData,
            };
            var resp = await _http.PostAsJsonAsync("/api/payments/record", body, JsonOpts, ct);
            var text = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
            {
                try { var jd = JsonDocument.Parse(text); return (false, jd.RootElement.TryGetProperty("error", out var e) ? e.GetString() : text, null); }
                catch { return (false, text, null); }
            }
            try
            {
                var jd = JsonDocument.Parse(text);
                return (true, null, jd.RootElement.TryGetProperty("id", out var id) ? id.GetString() : null);
            }
            catch { return (true, null, null); }
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Api] RecordExternalPayment hatası");
            return (false, ex.Message, null);
        }
    }

    /// <summary>Ödeme durumunu kontrol et (polling için).</summary>
    public async Task<(string? status, bool paid, decimal? paidAmount)> CheckPaymentAsync(string vehicleLogId, CancellationToken ct = default)
    {
        try
        {
            var resp = await _http.GetAsync($"/api/payments/check/{vehicleLogId}", ct);
            if (!resp.IsSuccessStatusCode) return (null, false, null);
            var text = await resp.Content.ReadAsStringAsync(ct);
            var jd = JsonDocument.Parse(text); var root = jd.RootElement;
            decimal? amt = null;
            if (root.TryGetProperty("payment", out var p) && p.ValueKind == JsonValueKind.Object && p.TryGetProperty("amount", out var pa))
            {
                if (pa.ValueKind == JsonValueKind.Number) amt = pa.GetDecimal();
                else if (pa.ValueKind == JsonValueKind.String && decimal.TryParse(pa.GetString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var ad)) amt = ad;
            }
            return (
                root.TryGetProperty("vehicleLogStatus", out var st) ? st.GetString() : null,
                root.TryGetProperty("paid", out var pd) && pd.ValueKind == JsonValueKind.True,
                amt
            );
        }
        catch { return (null, false, null); }
    }

    /// <summary>İstisna tiplerini listele (Müdahale Et modalı için).</summary>
    public async Task<List<ExemptionTypeRef>> GetExemptionTypesAsync(CancellationToken ct = default)
    {
        try { return await _http.GetFromJsonAsync<List<ExemptionTypeRef>>("/api/exemption-types", JsonOpts, ct) ?? new(); }
        catch { return new(); }
    }

    /// <summary>
    /// Bugünün özet istatistikleri (/api/dashboard/stats — date range yok, sadece today).
    /// Tarih aralığı raporu için backend'e endpoint eklenmeli.
    /// </summary>
    public async Task<DashboardStats?> GetDashboardStatsAsync(CancellationToken ct = default)
    {
        return await _http.GetFromJsonAsync<DashboardStats>($"/api/dashboard/stats?branchId={_branchId}", JsonOpts, ct);
    }

    public async Task<bool> RetryPaymentAsync(string vehicleLogId, CancellationToken ct = default)
    {
        var resp = await _http.PostAsJsonAsync("/api/control-center/retry-payment", new { vehicleLogId }, JsonOpts, ct);
        return resp.IsSuccessStatusCode;
    }

    public async Task<HttpResponseMessage> DeleteVehicleLogAsync(string vehicleLogId, CancellationToken ct = default)
    {
        return await _http.DeleteAsync($"/api/vehicles/{vehicleLogId}", ct);
    }

    private record SubscriberListWrap(List<SubscriberFull> Subscribers, int Total);
    private record AlertListWrap(List<AlertItem> Alerts, int Total);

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

    private record SubscriberRaw(string PlateNumber, string? Name, string ValidUntil, string? ValidFrom);
    private record InsideRaw(string PlateNumber, string EntryTime);
}

public record SyncResult(bool Success, int Created, int Skipped, int Total);
