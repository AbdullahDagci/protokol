using Microsoft.Extensions.Logging;

namespace ParkNetDesktop.Services.Pos;

/// <summary>
/// Geliştirme ve UI testi için sahte POS terminali. 2 saniye bekler, hep onaylar.
/// appsettings.json'da "Pos:Driver"="Mock" ile aktifleşir.
/// </summary>
public class MockPosTerminal : IPosTerminal
{
    private readonly ILogger<MockPosTerminal> _log;
    private static int _slipCounter = 10000;

    public string Identifier => "Mock POS Terminal";

    public MockPosTerminal(ILogger<MockPosTerminal> log) { _log = log; }

    public async Task<PosSaleResult> SaleAsync(decimal amount, string referenceNo, PosPaymentMethod method = PosPaymentMethod.Auto, CancellationToken ct = default)
    {
        _log.LogInformation("[MockPOS] SALE başlatıldı: ₺{amt} ref={ref} method={m}", amount, referenceNo, method);
        // Müşterinin kart takması / QR okutması süresini simüle et
        await Task.Delay(TimeSpan.FromSeconds(method == PosPaymentMethod.Qr ? 4 : 2), ct);

        var slipNo = Interlocked.Increment(ref _slipCounter).ToString();
        var authCode = Random.Shared.Next(100000, 999999).ToString();
        var (scheme, last4) = method switch
        {
            PosPaymentMethod.Qr => ("KAREKOD", "QR**"),
            PosPaymentMethod.Card => ("VISA", "1234"),
            _ => (Random.Shared.Next(2) == 0 ? "KAREKOD" : "VISA", "1234"),
        };
        var result = new PosSaleResult(
            Approved: true,
            AuthCode: authCode,
            SlipNo: slipNo,
            CardLast4: last4,
            CardScheme: scheme,
            BatchNo: "001",
            Amount: amount,
            ErrorCode: "00",
            ErrorMessage: null,
            RawResponse: $"{{\"mock\":true,\"slipNo\":\"{slipNo}\",\"authCode\":\"{authCode}\",\"scheme\":\"{scheme}\"}}");

        _log.LogInformation("[MockPOS] SALE onaylandı: slip={slip} auth={auth} scheme={sc}", slipNo, authCode, scheme);
        return result;
    }

    public Task<bool> VoidAsync(string slipNo, CancellationToken ct = default)
    {
        _log.LogInformation("[MockPOS] VOID slip={slip}", slipNo);
        return Task.FromResult(true);
    }

    public Task AbortAsync(CancellationToken ct = default)
    {
        _log.LogInformation("[MockPOS] ABORT — süren ödeme kesildi");
        return Task.CompletedTask;
    }

    public Task<PosBatchReport> EndOfDayAsync(CancellationToken ct = default)
    {
        _log.LogInformation("[MockPOS] END_OF_DAY çağrıldı");
        return Task.FromResult(new PosBatchReport(
            BatchNo: "001",
            TotalCount: 0,
            TotalAmount: 0,
            ClosedAt: DateTime.Now,
            RawResponse: "{\"mock\":true}"));
    }

    public Task<bool> PingAsync(CancellationToken ct = default) => Task.FromResult(true);
}
