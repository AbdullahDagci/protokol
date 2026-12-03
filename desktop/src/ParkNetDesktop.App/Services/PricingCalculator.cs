using Microsoft.Extensions.Logging;
using ParkNetDesktop.Models;

namespace ParkNetDesktop.Services;

/// <summary>
/// Lokal ücret hesaplama — backend PricingService'in basitleştirilmiş versiyonu.
/// Self-sufficient mod için: backend erişimi olmasa da çıkış tutarı hesaplanabilmeli.
///
/// Strateji:
///   - İlk saat: FirstHourPrice (varsa, yoksa Price)
///   - Sonraki her saat (yukarı yuvarlama): ExtraHourPrice
///   - Toplam MaxDailyPrice ile sınırlı (varsa)
///   - Brackets (özel kademe) ileride eklenebilir
///   - TimeRules (gece tarifesi vs.) ileride eklenebilir
/// </summary>
public class PricingCalculator
{
    private readonly LocalDb _db;
    private readonly ILogger<PricingCalculator> _log;

    public PricingCalculator(LocalDb db, ILogger<PricingCalculator> log)
    {
        _db = db;
        _log = log;
    }

    public async Task<decimal> CalculateAmountAsync(DateTime entryTime, DateTime exitTime)
    {
        var tariff = await _db.GetTariffAsync();
        if (tariff is null)
        {
            _log.LogWarning("[Pricing] Tariff cache'de yok — 0 döner");
            return 0;
        }
        return CalculateAmount(entryTime, exitTime, tariff);
    }

    public static decimal CalculateAmount(DateTime entryTime, DateTime exitTime, TariffDto tariff)
    {
        var minutes = (int)Math.Ceiling((exitTime - entryTime).TotalMinutes);
        return CalculateForMinutes(minutes, tariff);
    }

    /// <summary>
    /// Verilen dakika için tutar — kademeli (bracket) öncelikli, yoksa düz saatlik model.
    /// Çıkış ve istisna (kısmi muafiyet) hesabının ortak yolu.
    /// </summary>
    public static decimal CalculateForMinutes(int minutes, TariffDto tariff)
    {
        if (minutes <= 0) return 0;

        // Kademeli (bracket) tarife öncelikli — şubelerin çoğu bunu kullanıyor ve bu durumda
        // düz saatlik alanlar (FirstHourPrice/ExtraHourPrice) backend'den null/0 gelir.
        if (tariff.Brackets is { Count: > 0 })
            return CalculateFromBrackets(minutes, tariff.Brackets);

        // Düz saatlik model (fallback): ilk saat + ekstra saat
        var firstHourPrice = tariff.FirstHourPrice ?? tariff.Price ?? 0;
        var extraHourPrice = tariff.ExtraHourPrice ?? firstHourPrice;

        decimal total;
        if (minutes <= 60)
        {
            total = firstHourPrice;
        }
        else
        {
            var extraMinutes = minutes - 60;
            var extraHours = (int)Math.Ceiling(extraMinutes / 60.0);
            total = firstHourPrice + (extraHours * extraHourPrice);
        }

        // Günlük tavan
        if (tariff.MaxDailyPrice.HasValue && tariff.MaxDailyPrice.Value > 0)
        {
            total = Math.Min(total, tariff.MaxDailyPrice.Value);
        }

        return total;
    }

    /// <summary>
    /// Kısmi/tam muafiyet uygulanmış tutar.
    /// Tam muafiyet (FreeMinutes ≤ 0) → 0. Kısmi: faturalanan süre = max(0, süre − FreeMinutes), sonra kademe/flat.
    /// </summary>
    public static decimal CalculateWithExemption(int durationMinutes, TariffDto tariff, ExemptionTypeRef ex)
    {
        if (ex.FreeMinutes <= 0) return 0;
        var billable = Math.Max(0, durationMinutes - ex.FreeMinutes);
        return billable <= 0 ? 0 : CalculateForMinutes(billable, tariff);
    }

    /// <summary>
    /// Kademeli tarife: sürenin düştüğü kademenin fiyatı = toplam tutar (kümülatif DEĞİL).
    /// Örn. kademeler [0–15:₺0, 15–60:₺40, 60–180:₺60, …] için 45 dk → ₺40, 120 dk → ₺60.
    /// Son kademeyi (genelde 0–1440 dk = 1 gün) aşan süreler: tam gün × günlük fiyat + kalan kademe.
    ///   örn. 1500 dk = 1 gün (₺320) + 60 dk (₺40) = ₺360.
    /// Kademe sınırındaki değer alt kademeye atanır (60 dk → "15–60" kademesi); minutes ceil'lendiği
    /// için bu sınır durumu nadirdir. Backend PricingService "kademe = toplam" modeliyle uyumludur.
    /// </summary>
    private static decimal CalculateFromBrackets(int minutes, List<TariffBracket> brackets)
    {
        var sorted = brackets.OrderBy(b => b.MaxMinutes).ToList();
        var last = sorted[^1];
        var dayLength = last.MaxMinutes;   // 1 günün dakikası (örn 1440)
        var dailyPrice = last.Price;       // üst kademe = de-facto günlük fiyat (örn ₺320)

        decimal total = 0;

        // 24 saati (son kademeyi) aşan süreler: tam günleri günlük fiyatla çarp, kalanı kademeden hesapla
        if (dayLength > 0 && minutes > dayLength)
        {
            var fullDays = minutes / dayLength;
            total += fullDays * dailyPrice;
            minutes %= dayLength;
            if (minutes == 0) return total;  // tam gün katı — kalan süre yok
        }

        // Kalan süre: içine düştüğü kademenin fiyatı (sınırda alt kademe; yoksa ilk uyan; yoksa son kademe)
        var match = sorted.FirstOrDefault(b => minutes > b.MinMinutes && minutes <= b.MaxMinutes)
                    ?? sorted.FirstOrDefault(b => minutes <= b.MaxMinutes)
                    ?? last;
        total += match.Price;
        return total;
    }

    /// <summary>
    /// Önizleme: süre + normal tutar + abone/ücretsiz durumu + istisna tipleri ve her birinin tutarı.
    /// Backend exit-preview sözleşmesinin lokal aynası (AmountsByCode).
    /// </summary>
    public async Task<LocalExitPreview> PreviewAsync(string branchId, string plateNumber, DateTime entryTime, DateTime exitTime)
    {
        var clean = plateNumber.Replace(" ", "").ToUpperInvariant();
        var isSubscriber = await _db.IsSubscriberAsync(clean);
        var isFree = isSubscriber || await _db.IsFreePlateAsync(clean);
        var duration = (int)Math.Ceiling((exitTime - entryTime).TotalMinutes);

        var tariff = await _db.GetTariffAsync();
        if (tariff is null) _log.LogWarning("[Pricing] Tariff cache'de yok — tutar 0 döner");
        var normalAmount = (isFree || tariff is null) ? 0m : CalculateForMinutes(duration, tariff);

        // İstisna tipleri + her biri için tutar (kısmi/tam muafiyet lokal hesap)
        var exemptionTypes = await _db.GetExemptionTypesAsync();
        var amountsByCode = new Dictionary<string, decimal>();
        if (!isFree && tariff is not null)
        {
            foreach (var et in exemptionTypes)
                amountsByCode[et.Code] = CalculateWithExemption(duration, tariff, et);
        }

        return new LocalExitPreview(duration, normalAmount, isSubscriber, !isSubscriber && isFree, isFree, exemptionTypes, amountsByCode);
    }
}

public record LocalExitPreview(
    int DurationMinutes, decimal Amount, bool IsSubscriber, bool HasFreePlate, bool AlreadyFree,
    IReadOnlyList<ExemptionTypeRef> ExemptionTypes, IReadOnlyDictionary<string, decimal> AmountsByCode);
