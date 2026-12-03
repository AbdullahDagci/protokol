using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services.Pos;

/// <summary>
/// Pavo / BKM TechPOS (Token ÖKC) — HARİCİ SATIŞ "IP REST" entegrasyonu (LAN üzerinden HTTPS/HTTP).
/// Pavo'nun iki harici satış yöntemi var: IP REST (bu) ve APP-TO-APP (yalnız cihaz üstü uygulamalar).
/// Ayrı PC + LAN senaryosunda IP REST kullanılır. appsettings: Pos:Driver="Pavo".
///
/// PROTOKOL (resmî REST kılavuzu "Rest_509" + çalışan referans implementasyon):
///  - Taban URL: {scheme}://{IP}:{Port}/{Method}.  Port 4568 = Secure (HTTPS), 4567 = Non-Secure (HTTP).
///  - OTURUM = Pairing + TransactionSequence. Önce /Pairing ile eşleşilir (sequence=1 sıfırlar). Sonraki
///    HER istekte aynı SerialNumber + AYNI Fingerprint gönderilir ve TransactionSequence 1 ARTIRILIR
///    (pairing'de 1 → ilk işlem 2 → 3 ...). Yanıttaki TransactionSequence/Fingerprint İSTEKLE İLGİSİZDİR
///    (kılavuz: "POS kendi response'larını sıralı gönderir, istekteki sequence ile ilgisi yoktur") —
///    bu yüzden yanıttan ASLA adopt edilmez. Yalnız sıra hatasında (5004) cihazın beklediği değere resync.
///  - Gövde PascalCase (TransactionHandle/Payment/Cancel/Amount...), iç AdditionalInfo camelCase. Tutar TL.
///  - Yanıt zarfı: { HasAbondon, HasError, ErrorCode, Message, TransactionHandle{...}, Data{...} }.
///    BAŞARI KRİTERİ: HasAbondon=false, HasError=false ve Data.isSuccessful=true.
///
/// EŞZAMANLILIK: Cihaz tek-işlemlidir ve sequence katı monoton olmalıdır. Bu yüzden Pair/Sale/Void/EOD
/// tek bir <see cref="_opLock"/> ile SERİ hale getirilir — biri sürerken ikincisi hızlıca "POS meşgul"
/// döner (sayaç bozulmaz). TEK İSTİSNA: <see cref="AbortAsync"/> bilinçli olarak kilidi baypas eder; çünkü
/// görevi tam da SÜREN bir ödemeyi ayrı bağlantıdan kesmektir (kilidi alsa kilitlenirdi).
///
/// Erişim: info@pavo.com.tr · +90 850 611 0 444 · https://developer.pavopay.dev/
/// </summary>
public class PavoTerminal : IPosTerminal
{
    // Cihazın beklediği zaman damgası formatı (referans araç ile birebir: ms 3 hane + "000").
    private const string TransactionDateFormat = "yyyy-MM-ddTHH:mm:ss.fff";

    /// <summary>Sıra-numarası uyuşmazlığı hata kodu — bir kez cihazın beklediği değerle resync edilir.</summary>
    private const int SequenceErrorCode = 5004;

    private static readonly JsonSerializerOptions JsonOut = new()
    {
        PropertyNamingPolicy = null,                                  // PascalCase korunur
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull, // null alanlar gönderilmez
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,        // Türkçe karakter / ₺ bozulmasın
        WriteIndented = false,
    };

    // Operasyon kilidini beklemede tutulacak süre. Bu süre içinde alınamazsa "POS meşgul" döner.
    // Sürmekte olan bir satış kilidi 100+ sn tutabilir → gerçek eşzamanlı işlem hızlıca reddedilir;
    // metot-değiştir/yeniden-dene sonrası kısa yeniden-alma ise bu pencereye rahat sığar.
    private static readonly TimeSpan OpAcquireTimeout = TimeSpan.FromSeconds(5);

    private readonly ILogger<PavoTerminal> _log;
    private readonly HttpClient _http;
    private readonly string _host;
    private readonly int _port;
    private readonly string _serialNo;
    private readonly string _fingerprint;   // eşleştirmede SEÇİLEN ve her istekte AYNI gönderilen kimlik
    private bool _useHttps;                  // tercih edilen şema; TLS hatasında HTTP'ye düşülür

    private readonly object _gate = new();         // _sequence/_paired/_deviceFingerprint alan yazımları
    private readonly SemaphoreSlim _opLock = new(1, 1); // Pair/Sale/Void/EOD seri (Abort hariç)
    private bool _paired;
    private long _sequence;                  // pairing 1'e sıfırlar; her istek +1
    private string? _deviceFingerprint;      // pairing yanıtından — yalnız UI gösterimi için (isteklerde kullanılmaz)

    public bool IsPaired { get { lock (_gate) return _paired; } }
    public string? DeviceFingerprint { get { lock (_gate) return _deviceFingerprint; } }
    public int CurrentSequence { get { lock (_gate) return (int)_sequence; } }

    public string Identifier => $"Pavo @ {(_useHttps ? "https" : "http")}://{_host}:{_port}" + (IsPaired ? " (eşleşti)" : "");

    public PavoTerminal(IConfiguration config, ILogger<PavoTerminal> log)
    {
        _log = log;
        _host = config["Pos:Host"] ?? throw new InvalidOperationException("Pos:Host (Pavo cihaz IP) eksik");
        _port = int.Parse(config["Pos:Port"] ?? "4568");
        // 4568 = Secure (HTTPS), 4567 = Non-Secure (HTTP). Açık geçersiz kılma: Pos:UseHttps.
        _useHttps = bool.TryParse(config["Pos:UseHttps"], out var h) ? h : _port != 4567;
        _serialNo = config["Pos:SerialNo"] ?? config["Pos:TerminalId"] ?? "";
        _fingerprint = string.IsNullOrWhiteSpace(config["Pos:Fingerprint"]) ? "PARKNET" : config["Pos:Fingerprint"]!.Trim();
        // HttpClient timeout, tüketicinin en uzun bekleme penceresinden (QR 180 sn) BÜYÜK olmalı; aksi halde
        // yavaş QR taraması cihaz yanıtı yerine istemci-tarafı iptaliyle kesilir. Default 190 sn.
        var timeout = TimeSpan.FromSeconds(int.Parse(config["Pos:TimeoutSeconds"] ?? "190"));

        // LAN cihazı self-signed sertifika kullanır — sabit LAN IP'sine güveniyoruz.
        var handler = new HttpClientHandler
        {
            ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator,
        };
        _http = new HttpClient(handler) { Timeout = timeout };
    }

    // ============================ EŞLEŞTİRME (Pairing) ============================
    /// <summary>
    /// /Pairing — cihazla oturum kurar ve TransactionSequence'i 1'e sıfırlar. Operasyon kilidini alır:
    /// sürmekte olan bir satış varsa eşleştirme onunla çakışmaz (kısa beklemede alınamazsa "POS meşgul").
    /// </summary>
    public async Task<PavoPairResult> PairAsync(CancellationToken ct = default)
    {
        bool acquired;
        try { acquired = await _opLock.WaitAsync(OpAcquireTimeout, ct); }
        catch (OperationCanceledException) { return new PavoPairResult(false, "TIMEOUT", "İptal edildi", null, null, null); }
        if (!acquired)
            return new PavoPairResult(false, "POS_BUSY", "POS şu an başka bir işlemle meşgul — bitince tekrar deneyin.", null, null, null);
        try { return await PairCoreAsync(ct); }
        finally { _opLock.Release(); }
    }

    /// <summary>Asıl eşleştirme — operasyon kilidi ÇAĞIRANCA tutulurken çalışır (yeniden kilit ALMAZ).</summary>
    private async Task<PavoPairResult> PairCoreAsync(CancellationToken ct)
    {
        _log.LogInformation("[Pavo] PAIRING başlıyor → {url}  serial={s} fp={f}", Url("/Pairing"), _serialNo, _fingerprint);
        try
        {
            // Pairing: sequence=1 (sıfırlama). NextSequence kullanılmaz.
            var (status, text) = await PostAsync("/Pairing", new { TransactionHandle = Handle(1) }, ct);
            _log.LogInformation("[Pavo] PAIRING HTTP {code} — yanıt={resp}", (int)status, Trim(text));

            using var jd = JsonDocument.Parse(text);
            var root = jd.RootElement;
            var msg = GetStr(root, "Message");
            var errCode = ReadErrorCode(root);

            if (IsEnvelopeError(root) || !IsHttpOk(status))
            {
                lock (_gate) _paired = false;
                return new PavoPairResult(false, errCode, msg ?? Trim(text), null, null, text);
            }

            string? devFp = root.TryGetProperty("TransactionHandle", out var th) && th.ValueKind == JsonValueKind.Object
                ? GetStr(th, "Fingerprint") : null;
            lock (_gate) { _paired = true; _sequence = 1; _deviceFingerprint = devFp; }

            _log.LogInformation("[Pavo] PAIRING başarılı — cihaz fp={f} (sonraki seq=2'den)", devFp);
            return new PavoPairResult(true, null, msg ?? "Eşleştirme tamamlandı.", 1, devFp, text);
        }
        catch (OperationCanceledException) { return new PavoPairResult(false, "TIMEOUT", "Zaman aşımı / iptal", null, null, null); }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Pavo] PAIRING hatası");
            return new PavoPairResult(false, "EXCEPTION", ex.Message, null, null, null);
        }
    }

    /// <summary>Eşleşme yoksa bir kez eşleştir (op kilidi ÇAĞIRANCA tutuluyor — yeniden kilit almaz).</summary>
    private async Task<bool> EnsurePairedCoreAsync(CancellationToken ct)
    {
        if (IsPaired) return true;
        var r = await PairCoreAsync(ct);
        return r.Success;
    }

    // ============================ SATIŞ (StartPayment) ============================
    public async Task<PosSaleResult> SaleAsync(decimal amount, string referenceNo, PosPaymentMethod method = PosPaymentMethod.Auto, CancellationToken ct = default)
    {
        _log.LogInformation("[Pavo] SALE: ₺{a} ref={r} method={m}", amount, referenceNo, method);

        bool acquired;
        try { acquired = await _opLock.WaitAsync(OpAcquireTimeout, ct); }
        catch (OperationCanceledException) { return Fail("TIMEOUT", "Zaman aşımı / iptal"); }
        if (!acquired)
            return Fail("POS_BUSY", "POS şu an başka bir ödemeyle meşgul — birkaç saniye sonra deneyin.");

        try
        {
            if (!await EnsurePairedCoreAsync(ct))
                return Fail("NOT_PAIRED", "Cihazla eşleşilemedi (Ayarlar → POS → Eşleştir).");

            // Ödeme metodu → açılacak slotlar. Card: kart yöntemleri + QR (müşteri cihazda seçer).
            // Qr: yalnız QR (operatör "QR'A GEÇİR" ile zorlar). Auto: hiç gönderme, cihaz hepsini açar.
            string[]? slots = method switch
            {
                PosPaymentMethod.Card => new[] { "rf", "icc", "magneticStripe", "qr", "manual" },
                PosPaymentMethod.Qr => new[] { "qr" },
                _ => null,
            };

            object Body(long seq) => new
            {
                TransactionHandle = Handle(seq),
                Payment = new
                {
                    Amount = amount,                 // TL (ondalık) — kılavuz: "TL cinsinden"
                    CurrencyCode = "TRY",
                    SaleReference = referenceNo,     // idempotency: 48 saat içinde aynı ref tekrar tahsil etmez
                    SelectedSlots = slots,           // null → gönderilmez
                    AllowDismissCardRead = false,
                    AdditionalInfo = new { print = true, receiptImage = false, receiptWidth = "58mm" },
                },
            };

            var (status, text) = await SendSequencedAsync("/StartPayment", Body, ct);
            _log.LogInformation("[Pavo] SALE HTTP {code} — yanıt={resp}", (int)status, Trim(text));

            using var jd = JsonDocument.Parse(text);
            var root = jd.RootElement;
            var data = DataOf(root);

            if (!IsSuccess(root, data) || !IsHttpOk(status))
            {
                var (code, errMsg) = ReadFailure(root, data);
                return new PosSaleResult(false, null, null, null, null, null, amount, code, errMsg, text);
            }

            return new PosSaleResult(
                Approved: true,
                AuthCode: GetStr(data, "authorizationCode") ?? NumStr(data, "stan"),
                // İptal için gerekli referans → SlipNo'ya retrievalReferenceNo koyuyoruz (VoidAsync bunu kullanır).
                SlipNo: GetStr(data, "retrievalReferenceNo") ?? GetStr(data, "acquirerReference") ?? NumStr(data, "transactionNo"),
                CardLast4: Last4(GetStr(data, "cardNo")),
                CardScheme: GetStr(data, "cardBrandText") ?? GetStr(data, "cardApplicationLabel") ?? GetStr(data, "acquirerName"),
                BatchNo: NumStr(data, "batchNo"),
                Amount: GetDec(data, "amount") ?? amount,
                ErrorCode: "00",
                ErrorMessage: null,
                RawResponse: text);
        }
        catch (OperationCanceledException) { return Fail("TIMEOUT", "Zaman aşımı / iptal"); }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Pavo] SALE hatası");
            return Fail("EXCEPTION", ex.Message);
        }
        finally { _opLock.Release(); }
    }

    // ============================ İPTAL (CancelPayment / void) ============================
    /// <summary>
    /// /CancelPayment — TAMAMLANMIŞ bir satışı iptal eder (void). Amount gönderilmez (gönderilirse iade olur);
    /// <paramref name="slipNo"/> SaleAsync'ten dönen retrievalReferenceNo'dur. Süren ödemeyi kesmez (→ AbortAsync).
    /// </summary>
    public async Task<bool> VoidAsync(string slipNo, CancellationToken ct = default)
    {
        _log.LogInformation("[Pavo] VOID rrn={s}", slipNo);

        bool acquired;
        try { acquired = await _opLock.WaitAsync(OpAcquireTimeout, ct); }
        catch (OperationCanceledException) { return false; }
        if (!acquired) { _log.LogWarning("[Pavo] VOID — POS meşgul"); return false; }

        try
        {
            if (!await EnsurePairedCoreAsync(ct)) { _log.LogWarning("[Pavo] VOID — eşleşme yok"); return false; }

            object Body(long seq) => new
            {
                TransactionHandle = Handle(seq),
                Cancel = new
                {
                    // Amount kasıtlı olarak yok → void (iade değil).
                    RetrievalReferenceNo = slipNo,
                    AdditionalInfo = new { print = true, receiptWidth = "58mm" },
                },
            };

            var (status, text) = await SendSequencedAsync("/CancelPayment", Body, ct);
            _log.LogInformation("[Pavo] VOID HTTP {code} — yanıt={resp}", (int)status, Trim(text));
            using var jd = JsonDocument.Parse(text);
            var root = jd.RootElement;
            return IsSuccess(root, DataOf(root)) && IsHttpOk(status);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Pavo] VOID hatası");
            return false;
        }
        finally { _opLock.Release(); }
    }

    // ============================ SÜREN ÖDEMEYİ KES (AbortCurrentPayment) ============================
    /// <summary>
    /// /AbortCurrentPayment — cihazda DEVAM EDEN (kart/QR bekleyen) ödemeyi keser. Operasyon kilidini
    /// BİLİNÇLİ olarak ALMAZ: süren bir satış kilidi tutarken çalışması gerekir (ayrı bağlantı). Best-effort.
    /// </summary>
    public async Task AbortAsync(CancellationToken ct = default)
    {
        if (!IsPaired) return; // eşleşme yoksa kesilecek aktif ödeme de yok
        try
        {
            var (status, text) = await SendSequencedAsync("/AbortCurrentPayment", seq => new { TransactionHandle = Handle(seq) }, ct);
            _log.LogInformation("[Pavo] ABORT HTTP {code} — yanıt={resp}", (int)status, Trim(text));
        }
        catch (Exception ex) { _log.LogWarning(ex, "[Pavo] ABORT hatası (yok sayıldı)"); }
    }

    // ============================ GÜN SONU (PerformEOD) ============================
    public async Task<PosBatchReport> EndOfDayAsync(CancellationToken ct = default)
    {
        _log.LogInformation("[Pavo] END_OF_DAY (PerformEOD)");

        bool acquired;
        try { acquired = await _opLock.WaitAsync(OpAcquireTimeout, ct); }
        catch (OperationCanceledException) { return new PosBatchReport(null, 0, 0, DateTime.Now, null); }
        if (!acquired) { _log.LogWarning("[Pavo] EOD — POS meşgul"); return new PosBatchReport(null, 0, 0, DateTime.Now, null); }

        try
        {
            if (!await EnsurePairedCoreAsync(ct))
                return new PosBatchReport(null, 0, 0, DateTime.Now, null);

            object Body(long seq) => new
            {
                TransactionHandle = Handle(seq),
                PerformEOD = new { AdditionalInfo = new { useSummary = true, print = true, receiptWidth = "58mm" } },
            };

            var (status, text) = await SendSequencedAsync("/PerformEOD", Body, ct);
            _log.LogInformation("[Pavo] EOD HTTP {code} — yanıt={resp}", (int)status, Trim(text));
            using var jd = JsonDocument.Parse(text);
            var root = jd.RootElement;
            var data = DataOf(root);
            // EOD başarı kriteri: HasAbondon=false, HasError=false (Data.isSuccessful aranmaz).
            if (IsEnvelopeError(root) || !IsHttpOk(status))
                return new PosBatchReport(null, 0, 0, DateTime.Now, text);

            return new PosBatchReport(
                BatchNo: NumStr(data, "batchNo"),
                TotalCount: (int)(GetDec(data, "transactionCount") ?? GetDec(data, "totalCount") ?? 0m),
                TotalAmount: GetDec(data, "totalAmount") ?? GetDec(data, "amount") ?? 0m,
                ClosedAt: DateTime.Now,
                RawResponse: text);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[Pavo] EOD hatası");
            return new PosBatchReport(null, 0, 0, DateTime.Now, null);
        }
        finally { _opLock.Release(); }
    }

    public async Task<bool> PingAsync(CancellationToken ct = default)
    {
        // Basit TCP connect testi; cihazın REST portu açık mı?
        try
        {
            using var client = new System.Net.Sockets.TcpClient();
            var connect = client.ConnectAsync(_host, _port);
            var done = await Task.WhenAny(connect, Task.Delay(2000, ct));
            return done == connect && client.Connected;
        }
        catch { return false; }
    }

    // ============================ Sequence + Transport ============================
    /// <summary>Sayaç +1; pairing 1'e sıfırladığı için ilk işlem 2 olur.</summary>
    private long NextSequence() { lock (_gate) { _sequence += 1; return _sequence; } }
    private void SetSequence(long v) { lock (_gate) { _sequence = v; } }

    /// <summary>TransactionHandle — her zaman sabit serial + fingerprint, verilen sequence, taze zaman damgası.</summary>
    private object Handle(long seq) => new
    {
        SerialNumber = _serialNo,
        Fingerprint = _fingerprint,
        TransactionSequence = seq,
        TransactionDate = NowStamp(),
    };

    /// <summary>
    /// Sequenced POST: sayaçtan yeni sequence alır, gövdeyi kurar, gönderir. Cihaz sıra hatası (5004)
    /// dönerse beklediği değere resync edip bir kez yeniden dener (taze zaman damgası ile).
    /// NOT: Çağıranlar (Sale/Void/EOD) _opLock tuttuğundan aynı anda yalnızca bir sequenced akış olur;
    /// AbortAsync bilinçli istisnadır (süren satışı kesmek için eş zamanlı, ayrı sequence ile gider).
    /// </summary>
    private async Task<(HttpStatusCode status, string body)> SendSequencedAsync(string path, Func<long, object> bodyFactory, CancellationToken ct)
    {
        var seq = NextSequence();
        var (status, text) = await PostAsync(path, bodyFactory(seq), ct);

        if (TryGetExpectedSequence(text, out var expected) && expected != seq)
        {
            _log.LogWarning("[Pavo] {path}: sıra hatası (5004) — cihazın beklediği {seq} ile yeniden deneniyor", path, expected);
            SetSequence(expected);
            (status, text) = await PostAsync(path, bodyFactory(expected), ct);
        }
        return (status, text);
    }

    private string Url(string path) => $"{(_useHttps ? "https" : "http")}://{_host}:{_port}{path}";

    /// <summary>
    /// JSON POST (PascalCase, Connection: close). HTTPS tercih edildiyse ve TLS el sıkışması hata verirse
    /// (cihaz düz HTTP konuşuyorsa) aynı porta HTTP ile bir kez yeniden dener ve şema tercihini sabitler.
    /// </summary>
    private async Task<(HttpStatusCode status, string body)> PostAsync(string path, object body, CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(body, JsonOut);
        try
        {
            return await SendOnceAsync(path, json, ct);
        }
        catch (HttpRequestException ex) when (_useHttps && IsTlsError(ex))
        {
            _log.LogWarning("[Pavo] HTTPS başarısız (TLS) — HTTP'ye düşülüyor: {msg}", ex.Message);
            _useHttps = false;
            return await SendOnceAsync(path, json, ct);
        }
    }

    private async Task<(HttpStatusCode status, string body)> SendOnceAsync(string path, string json, CancellationToken ct)
    {
        using var content = new StringContent(json, Encoding.UTF8, "application/json");
        using var message = new HttpRequestMessage(HttpMethod.Post, Url(path)) { Content = content };
        message.Headers.ConnectionClose = true;   // gömülü HTTP sunucusu keep-alive sevmiyor
        using var resp = await _http.SendAsync(message, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        return (resp.StatusCode, text);
    }

    private static bool IsHttpOk(HttpStatusCode s) => (int)s is >= 200 and < 300;

    private static bool IsTlsError(Exception ex)
    {
        for (var e = ex; e is not null; e = e.InnerException)
        {
            if (e is System.Security.Authentication.AuthenticationException) return true;
            if (e.Message.Contains("SSL", StringComparison.OrdinalIgnoreCase)
                || e.Message.Contains("TLS", StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    private static string NowStamp() => DateTime.Now.ToString(TransactionDateFormat, System.Globalization.CultureInfo.InvariantCulture) + "000";

    // ============================ Yanıt yorumlama ============================
    /// <summary>Başarı: HasAbondon=false, HasError=false ve Data.isSuccessful=true.</summary>
    private static bool IsSuccess(JsonElement root, JsonElement data)
        => !IsEnvelopeError(root)
           && data.ValueKind == JsonValueKind.Object
           && data.TryGetProperty("isSuccessful", out var ok) && ok.ValueKind == JsonValueKind.True;

    /// <summary>Zarf hatası: HasError=true veya HasAbondon=true.</summary>
    private static bool IsEnvelopeError(JsonElement root)
        => (root.TryGetProperty("HasError", out var he) && he.ValueKind == JsonValueKind.True)
           || (root.TryGetProperty("HasAbondon", out var ha) && ha.ValueKind == JsonValueKind.True);

    private static JsonElement DataOf(JsonElement root)
        => root.TryGetProperty("Data", out var d) && d.ValueKind == JsonValueKind.Object ? d : default;

    private static (string code, string message) ReadFailure(JsonElement root, JsonElement data)
    {
        var code = ReadErrorCode(root)
                   ?? GetStr(data, "responseCode")
                   ?? "FAIL";
        var msg = GetStr(root, "Message")
                  ?? GetStr(data, "failMessage")
                  ?? GetStr(data, "cevapAciklama")
                  ?? GetStr(data, "emvErrorText")
                  ?? "İşlem başarısız";
        return (code, msg);
    }

    /// <summary>5004 (sıra hatası) ise cihazın beklediği sequence'i verir.</summary>
    private static bool TryGetExpectedSequence(string body, out long expected)
    {
        expected = 0;
        if (string.IsNullOrWhiteSpace(body)) return false;
        try
        {
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            var code = ReadErrorCode(root);
            if (code != SequenceErrorCode.ToString()) return false;
            if (root.TryGetProperty("TransactionHandle", out var th) && th.ValueKind == JsonValueKind.Object
                && th.TryGetProperty("TransactionSequence", out var seq) && seq.ValueKind == JsonValueKind.Number)
            {
                expected = seq.GetInt64();
                return expected > 0;
            }
        }
        catch (JsonException) { /* JSON olmayan gövde (ör. "Unsupported request: /X") — düzeltilecek bir şey yok */ }
        return false;
    }

    // ============================ JSON yardımcıları ============================
    private static string? GetStr(JsonElement el, params string[] names)
    {
        if (el.ValueKind != JsonValueKind.Object) return null;
        foreach (var n in names)
            if (el.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString()))
                return v.GetString();
        return null;
    }

    private static string? NumStr(JsonElement el, string name)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number
            ? v.ToString() : null;

    private static decimal? GetDec(JsonElement el, string name)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number
            ? v.GetDecimal() : null;

    private static string? ReadErrorCode(JsonElement root)
    {
        if (!root.TryGetProperty("ErrorCode", out var ec)) return null;
        return ec.ValueKind switch
        {
            JsonValueKind.String => ec.GetString(),
            JsonValueKind.Number => ec.GetInt32().ToString(),
            _ => null,
        };
    }

    /// <summary>Maskeli kart no'dan ("5282 **** **** 9494 ") son 4 rakamı çıkarır.</summary>
    private static string? Last4(string? maskedCardNo)
    {
        if (string.IsNullOrWhiteSpace(maskedCardNo)) return null;
        var digits = new string(maskedCardNo.Where(char.IsDigit).ToArray());
        return digits.Length >= 4 ? digits[^4..] : (digits.Length > 0 ? digits : null);
    }

    private static string Trim(string? s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var oneLine = s.Replace('\n', ' ').Replace('\r', ' ');
        return oneLine.Length > 400 ? oneLine[..400] + "…" : oneLine;
    }

    private static PosSaleResult Fail(string code, string? msg) =>
        new(false, null, null, null, null, null, 0, code, msg ?? "Pavo hata", msg);
}

/// <summary>Eşleştirme (Pairing) sonucu — UI'da göstermek için.</summary>
public record PavoPairResult(bool Success, string? ErrorCode, string? Message, int? Sequence, string? DeviceFingerprint, string? Raw);
