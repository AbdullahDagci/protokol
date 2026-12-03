const { prisma } = require('../config/database');

class PricingService {
  /**
   * Tarife ve zaman kurallarına göre park ücreti hesapla
   *
   * Kademe bazlı tarife sistemi:
   *   0-15 dk  → Ücretsiz (sadece 07:30-20:00 arası)
   *   0-1 saat → 40 TL
   *   1-3 saat → 60 TL
   *   ...
   *
   * @param {Object} tariff - Tariff objesi (timeRules dahil) veya null (otomatik bulunur)
   * @param {Date} entryTime - Giriş zamanı
   * @param {Date} exitTime - Çıkış zamanı
   * @param {string} vehicleType - 'BINEK' veya 'BUYUK'
   * @returns {number} Hesaplanan ücret
   */
  static async calculateAmount(tariff, entryTime, exitTime, vehicleType) {
    const entry = new Date(entryTime);
    const exit = new Date(exitTime);
    const durationMinutes = Math.ceil((exit - entry) / (1000 * 60));

    // Kademe bazlı tarife: minMinutes/maxMinutes tanımlı HOURLY tarifelerden uygun kademeyi bul
    // 24 saati aşan parklarda: tam gün(ler) + kalan süre ayrı hesaplanır
    const DAY_MINUTES = 1440; // 24 saat
    if (durationMinutes > DAY_MINUTES) {
      const fullDays = Math.floor(durationMinutes / DAY_MINUTES);
      const remainderMinutes = durationMinutes - (fullDays * DAY_MINUTES);

      // Tam gün ücreti: 24 saatlik bracket
      const dayBracket = await PricingService.findBracket(DAY_MINUTES, exit);
      const dayPrice = dayBracket ? parseFloat(dayBracket.price) : 0;

      // Kalan süre ücreti: dakika bazında doğrudan bracket'e düşür
      let remainderPrice = 0;
      if (remainderMinutes > 0) {
        const remainderBracket = await PricingService.findBracket(remainderMinutes, exit);
        remainderPrice = remainderBracket ? parseFloat(remainderBracket.price) : 0;
      }

      return (fullDays * dayPrice) + remainderPrice;
    }

    const bracket = await PricingService.findBracket(durationMinutes, exit);
    if (bracket) {
      return parseFloat(bracket.price);
    }

    // Fallback: eski basit hesaplama (timeRules veya firstHourPrice/extraHourPrice)
    if (!tariff) return 0;

    let timeRules = tariff.timeRules;
    if (!timeRules) {
      timeRules = await prisma.tariffTimeRule.findMany({
        where: { tariffId: tariff.id, isActive: true },
      });
    } else {
      timeRules = timeRules.filter(r => r.isActive);
    }

    if (!timeRules || timeRules.length === 0) {
      return PricingService.calculateSimple(tariff, durationMinutes);
    }

    return PricingService.calculateWithTimeRules(tariff, timeRules, entry, exit);
  }

  /**
   * Kademe bazlı tarife: süreye uygun kademeyi bul
   * Ücretsiz kademe (price=0) için zaman penceresi kontrolü yapar
   */
  static async findBracket(durationMinutes, exitTime) {
    const brackets = await prisma.tariff.findMany({
      where: {
        type: 'HOURLY',
        isActive: true,
        minMinutes: { not: null },
        maxMinutes: { not: null },
      },
      orderBy: [{ minMinutes: 'asc' }, { maxMinutes: 'asc' }],
    });

    if (brackets.length === 0) return null;

    // Kademe eşleştirme: ücretsiz kademe zaman penceresi dışındaysa bir sonraki ücretli kademeye düş
    let fallbackBracket = null;
    for (const bracket of brackets) {
      if (durationMinutes >= bracket.minMinutes && durationMinutes <= bracket.maxMinutes) {
        if (parseFloat(bracket.price) === 0 && !PricingService.isTimeWindowActive(bracket, exitTime)) {
          continue; // Ücretsiz süre geçerli değil, bir sonraki kademeye geç
        }
        return bracket;
      }
      // Süreyi kapsayan en küçük ücretli kademeyi hatırla (fallback)
      if (durationMinutes < bracket.minMinutes && parseFloat(bracket.price) > 0 && !fallbackBracket) {
        fallbackBracket = bracket;
      }
    }

    // Ücretsiz kademe atlandıysa, bir üst ücretli kademeye düş
    if (fallbackBracket) return fallbackBracket;

    // Süre en büyük kademeden fazlaysa, en büyük kademeyi uygula
    return brackets[brackets.length - 1];
  }

  /**
   * Tarife/abonelik zaman penceresi kontrolü
   *
   * validStartTime, validEndTime ("HH:MM") ve validDays (ALL/WEEKDAY/WEEKEND) alanlarını kontrol eder.
   * Gece geçişi destekler: validStartTime="20:00", validEndTime="08:00" → 20:00-23:59 ve 00:00-07:59 arası geçerli.
   *
   * @param {Object} tariff - validStartTime, validEndTime, validDays alanları olan obje
   * @param {Date} checkTime - Kontrol edilecek zaman
   * @returns {boolean} Zaman penceresi geçerliyse true
   */
  static isTimeWindowActive(tariff, checkTime) {
    if (!tariff) return false;

    // Hiçbir kısıtlama yoksa her zaman geçerli
    if (!tariff.validStartTime && !tariff.validEndTime && !tariff.validDays) {
      return true;
    }

    const time = new Date(checkTime);
    const dayOfWeek = time.getDay(); // 0=Pazar, 6=Cumartesi
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

    // Gün kısıtlaması kontrolü
    if (tariff.validDays === 'WEEKDAY' && isWeekend) return false;
    if (tariff.validDays === 'WEEKEND' && !isWeekend) return false;

    // Saat kısıtlaması kontrolü
    if (tariff.validStartTime && tariff.validEndTime) {
      const currentMinutes = time.getHours() * 60 + time.getMinutes();
      const [startH, startM] = tariff.validStartTime.split(':').map(Number);
      const [endH, endM] = tariff.validEndTime.split(':').map(Number);
      const startMinutes = startH * 60 + startM;
      const endMinutes = endH * 60 + endM;

      if (startMinutes < endMinutes) {
        // Normal aralık: 07:30 - 18:00
        if (currentMinutes < startMinutes || currentMinutes >= endMinutes) return false;
      } else {
        // Gece geçişli aralık: 20:00 - 08:00
        // Geçersiz bölge: endMinutes ile startMinutes arası (08:00-20:00)
        if (currentMinutes >= endMinutes && currentMinutes < startMinutes) return false;
      }
    }

    return true;
  }

  /**
   * Araç yıkama indirimi ile ücret hesapla
   * İlk discountMinutes dakika ücretsiz, kalan süre normal tarife ile hesaplanır
   */
  static async calculateAmountWithDiscount(tariff, entryTime, exitTime, vehicleType, discountMinutes) {
    const entry = new Date(entryTime);
    const exit = new Date(exitTime);
    const effectiveEntry = new Date(entry.getTime() + discountMinutes * 60 * 1000);
    if (effectiveEntry >= exit) return 0;
    return PricingService.calculateAmount(tariff, effectiveEntry, exit, vehicleType);
  }

  /**
   * Basit hesaplama (eski mantık): firstHourPrice + extraHourPrice * (hours-1), maxDaily cap
   */
  static calculateSimple(tariff, durationMinutes) {
    const hours = Math.ceil(durationMinutes / 60);
    const firstHour = parseFloat(tariff.firstHourPrice || tariff.price);
    const extraHour = parseFloat(tariff.extraHourPrice || tariff.price);
    const maxDaily = tariff.maxDailyPrice ? parseFloat(tariff.maxDailyPrice) : Infinity;
    return Math.min(firstHour + Math.max(0, hours - 1) * extraHour, maxDaily);
  }

  /**
   * Zaman kurallarıyla saat-saat hesaplama
   */
  static calculateWithTimeRules(tariff, timeRules, entry, exit) {
    let totalAmount = 0;
    const maxDaily = tariff.maxDailyPrice ? parseFloat(tariff.maxDailyPrice) : Infinity;
    const fallbackPrice = parseFloat(tariff.price);

    const dailyTotals = {};
    let current = new Date(entry);

    while (current < exit) {
      const hour = current.getHours();
      const dayOfWeek = current.getDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const dateKey = current.toISOString().slice(0, 10);

      const nextHour = new Date(current);
      nextHour.setHours(nextHour.getHours() + 1, 0, 0, 0);
      const slotEnd = nextHour > exit ? exit : nextHour;
      const slotMinutes = (slotEnd - current) / (1000 * 60);
      const slotFraction = slotMinutes / 60;

      const price = PricingService.findMatchingPrice(timeRules, hour, isWeekend, fallbackPrice);
      const slotCost = price * slotFraction;

      if (!dailyTotals[dateKey]) dailyTotals[dateKey] = 0;
      dailyTotals[dateKey] += slotCost;

      current = nextHour;
    }

    for (const dateKey of Object.keys(dailyTotals)) {
      totalAmount += Math.min(dailyTotals[dateKey], maxDaily);
    }

    return Math.round(totalAmount * 100) / 100;
  }

  /**
   * Verilen saat ve gün tipi için uygun kuralın fiyatını bul
   */
  static findMatchingPrice(timeRules, hour, isWeekend, fallbackPrice) {
    const daySpecific = isWeekend ? 'WEEKEND' : 'WEEKDAY';

    let rule = timeRules.find(r =>
      r.dayType === daySpecific && hour >= r.startHour && hour < r.endHour
    );

    if (!rule) {
      rule = timeRules.find(r =>
        r.dayType === 'ALL' && hour >= r.startHour && hour < r.endHour
      );
    }

    return rule ? parseFloat(rule.price) : fallbackPrice;
  }
}

module.exports = PricingService;
