namespace ParkNetDesktop.Services.Pos;

/// <summary>
/// Fiziksel POS terminali ile iletişim için banka-bağımsız arayüz.
/// Halkbank Move/5000 implementation (HalkbankMove5000Terminal) doküman gelince yazılacak.
/// </summary>
public interface IPosTerminal
{
    /// <summary>
    /// Satış komutu — POS'a tutar gönderir, müşteri ödeme metodunu (kart/QR) seçer, banka onayını alır.
    /// </summary>
    /// <param name="amount">Çekilecek tutar (TL)</param>
    /// <param name="referenceNo">İdempotency anahtarı — aynı referansla iki kez SALE gönderilirse POS reddetmeli (genelde vehicleLogId)</param>
    /// <param name="method">Ödeme metodu hint'i. Auto: cihaz müşteriye sorar. Card/Qr: spesifik komut. Halkbank protokolü desteklemiyorsa Auto kullanılır.</param>
    /// <param name="ct">Timeout/iptal token'ı</param>
    Task<PosSaleResult> SaleAsync(decimal amount, string referenceNo, PosPaymentMethod method = PosPaymentMethod.Auto, CancellationToken ct = default);

    /// <summary>
    /// TAMAMLANMIŞ bir işlemi geri al (operatör hatası, çift basım, vb.). Pavo'da /CancelPayment ile
    /// ve StartPayment yanıtından dönen referans (RetrievalReferenceNo) ile yapılır — bu yüzden yalnızca
    /// başarıyla tamamlanmış bir ödeme iptal edilebilir. SÜREN (kart bekleyen) ödeme için <see cref="AbortAsync"/>.
    /// </summary>
    Task<bool> VoidAsync(string slipNo, CancellationToken ct = default);

    /// <summary>
    /// Cihazda DEVAM EDEN (kart/QR bekleyen) ödemeyi kes — operatör istisna/indirim uyguluyor, metot
    /// değiştiriyor veya yeniden deneyecek (kart ekranı kapanır). Pavo'da /AbortCurrentPayment ile yapılır.
    /// TAMAMLANMIŞ işlemi geri ALMAZ (onun için <see cref="VoidAsync"/>=CancelPayment). Best-effort: cihaz
    /// boştaysa / desteklemiyorsa sessizce no-op olmalı.
    /// </summary>
    Task AbortAsync(CancellationToken ct = default);

    /// <summary>Gün sonu / Z raporu — günün toplam satışını POS'tan al.</summary>
    Task<PosBatchReport> EndOfDayAsync(CancellationToken ct = default);

    /// <summary>Cihaz canlı mı? Operatör butonu disable etmek için.</summary>
    Task<bool> PingAsync(CancellationToken ct = default);

    /// <summary>UI'da göstermek için cihaz tanıtıcısı: "Mock" / "Halkbank Move/5000 @ 192.168.1.50:4242".</summary>
    string Identifier { get; }
}

public record PosSaleResult(
    bool Approved,
    string? AuthCode,        // Banka onay kodu (6 hane genelde)
    string? SlipNo,          // Slip / makbuz numarası
    string? CardLast4,       // Kartın son 4 hanesi
    string? CardScheme,      // VISA / MASTER / TROY / AMEX
    string? BatchNo,         // Gün sonu batch numarası
    decimal Amount,          // POS'un kabul ettiği tutar
    string? ErrorCode,       // Banka red kodu (00=onay, 51=yetersiz bakiye vb.)
    string? ErrorMessage,    // Türkçe hata mesajı
    string? RawResponse);    // Debug/audit için ham yanıt

public enum PosPaymentMethod
{
    /// <summary>POS müşteriye sorar (Kart / Karekod / Temassız) — varsayılan.</summary>
    Auto,
    /// <summary>Sadece kart (chip/temassız/manyetik).</summary>
    Card,
    /// <summary>Sadece TROY Karekod / QR.</summary>
    Qr,
}

public record PosBatchReport(
    string? BatchNo,
    int TotalCount,
    decimal TotalAmount,
    DateTime ClosedAt,
    string? RawResponse);
