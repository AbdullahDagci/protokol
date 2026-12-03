using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services.Pos;

/// <summary>
/// Halkbank Move/5000 F terminali için gerçek client (Ethernet/TCP).
///
/// !!! STUB !!! — Halkbank ECR Entegrasyon Kılavuzu gelene kadar implementation yapılmadı.
/// Kılavuzdan eksik bilgiler:
///   - TCP port (genelde 4242 / 8000 / 10001)
///   - Mesaj formatı (XML / JSON / binary TLV / ISO 8583 alt-set)
///   - Komut/yanıt yapısı (SALE, VOID, EOD, vb.)
///   - Hash/imza gereksinimleri
///   - Bağlantı modu (client/server)
///   - UAT merchant + terminal ID
///
/// Doküman geldiğinde sadece bu dosya implement edilir; UI / backend / DI dokunulmaz.
/// </summary>
public class HalkbankMove5000Terminal : IPosTerminal
{
    private readonly ILogger<HalkbankMove5000Terminal> _log;
    private readonly string _host;
    private readonly int _port;
    private readonly string _merchantId;
    private readonly string _terminalId;
    private readonly TimeSpan _timeout;

    public string Identifier => $"Halkbank Move/5000 @ {_host}:{_port}";

    public HalkbankMove5000Terminal(IConfiguration config, ILogger<HalkbankMove5000Terminal> log)
    {
        _log = log;
        _host = config["Pos:Host"] ?? throw new InvalidOperationException("Pos:Host eksik");
        _port = int.Parse(config["Pos:Port"] ?? "4242");
        _merchantId = config["Pos:MerchantId"] ?? "";
        _terminalId = config["Pos:TerminalId"] ?? "";
        var sec = int.Parse(config["Pos:TimeoutSeconds"] ?? "90");
        _timeout = TimeSpan.FromSeconds(sec);
    }

    public Task<PosSaleResult> SaleAsync(decimal amount, string referenceNo, PosPaymentMethod method = PosPaymentMethod.Auto, CancellationToken ct = default)
    {
        // TODO: Halkbank ECR kılavuzuna göre implement et
        //   1. TcpClient ile _host:_port'a bağlan
        //   2. Komut seçimi:
        //      - method=Auto  → SALE (cihaz müşteriye Kart/Karekod sorar)
        //      - method=Card  → SALE_CARD veya SALE komutu CARD parametresiyle
        //      - method=Qr    → QR_SALE / SALE_QR veya SALE komutu KAREKOD parametresiyle
        //      (Halkbank protokolü tek SALE komutu kullanıyor olabilir — kılavuza göre netleşir)
        //   3. Mesajı gönder + yanıt bekle (kart 30-60 sn, QR 60-90 sn)
        //   4. Yanıtı parse et: approved, authCode, slipNo, cardLast4 (QR ise "QR**"), cardScheme (VISA/MASTER/TROY/KAREKOD), batchNo
        //   5. PosSaleResult döndür
        _log.LogError("[HalkbankMove5000] SALE çağrıldı (method={m}) ama implementation yok — Halkbank ECR dokümanı bekleniyor", method);
        return Task.FromResult(new PosSaleResult(
            Approved: false,
            AuthCode: null, SlipNo: null, CardLast4: null, CardScheme: null, BatchNo: null,
            Amount: amount,
            ErrorCode: "NOT_IMPLEMENTED",
            ErrorMessage: "Halkbank Move/5000 client'ı henüz implement edilmedi. ECR dokümanı gerekli.",
            RawResponse: null));
    }

    public Task<bool> VoidAsync(string slipNo, CancellationToken ct = default)
    {
        _log.LogError("[HalkbankMove5000] VOID — not implemented");
        return Task.FromResult(false);
    }

    public Task AbortAsync(CancellationToken ct = default)
    {
        _log.LogWarning("[HalkbankMove5000] ABORT — not implemented");
        return Task.CompletedTask;
    }

    public Task<PosBatchReport> EndOfDayAsync(CancellationToken ct = default)
    {
        _log.LogError("[HalkbankMove5000] END_OF_DAY — not implemented");
        return Task.FromResult(new PosBatchReport(null, 0, 0, DateTime.Now, null));
    }

    public async Task<bool> PingAsync(CancellationToken ct = default)
    {
        // Basit TCP connect testi — gerçek implementasyon kılavuzdaki STATUS komutunu kullanmalı
        try
        {
            using var client = new System.Net.Sockets.TcpClient();
            var connectTask = client.ConnectAsync(_host, _port);
            var winnerTask = await Task.WhenAny(connectTask, Task.Delay(2000, ct));
            return winnerTask == connectTask && client.Connected;
        }
        catch { return false; }
    }
}
