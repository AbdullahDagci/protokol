/**
 * ParkNet - Sistem Ayarları Servisi
 *
 * Arayüzden yönetilen global key-value ayarlar (system_settings tablosu).
 * Kısa TTL cache ile okunur; yazımda cache anında tazelenir. Tablo henüz yoksa
 * (migration uygulanmadıysa) sorgu hatasını yutar ve VARSAYILANI döner — hiçbir
 * akış kırılmaz.
 *
 * Bilinen anahtarlar:
 *   izibizEnabled : "true" | "false"  — e-Arşiv/e-Fatura (İZİBİZ) entegrasyonu açık mı (varsayılan: açık)
 */

const { prisma } = require('../config/database');
const logger = require('../config/logger');

const CACHE_TTL_MS = 10 * 1000;
const _cache = new Map(); // key -> { value, exp }

const DEFAULTS = {
  izibizEnabled: 'true',
};

class SettingsService {
  /** Ham string değer (yoksa default). Tablo yoksa/hata olursa default. */
  static async get(key) {
    const cached = _cache.get(key);
    if (cached && Date.now() < cached.exp) return cached.value;

    let value = DEFAULTS[key] ?? null;
    try {
      const row = await prisma.systemSetting.findUnique({ where: { key } });
      if (row) value = row.value;
    } catch (err) {
      // Tablo yok (migration uygulanmadı) ya da geçici DB hatası → default ile devam (sessiz).
      logger.debug(`[Ayar] ${key} okunamadı (${err.code || err.message}) — varsayılan kullanılıyor`);
    }
    _cache.set(key, { value, exp: Date.now() + CACHE_TTL_MS });
    return value;
  }

  static async getBool(key, fallback = false) {
    const v = await this.get(key);
    if (v == null) return fallback;
    return v === 'true' || v === '1' || v === true;
  }

  static async set(key, value, updatedBy = null) {
    const str = typeof value === 'boolean' ? String(value) : String(value);
    const row = await prisma.systemSetting.upsert({
      where: { key },
      update: { value: str, updatedBy },
      create: { key, value: str, updatedBy },
    });
    _cache.set(key, { value: str, exp: Date.now() + CACHE_TTL_MS });
    return row;
  }

  // ---- Kısayollar ----

  /** İZİBİZ (e-Arşiv/e-Fatura) entegrasyonu açık mı? Varsayılan: açık. */
  static izibizEnabled() {
    return this.getBool('izibizEnabled', true);
  }
}

module.exports = { SettingsService };
