/**
 * Ertansa Central Service API — kimlik doğrulama entegrasyonu
 *
 * validateWithEmail endpoint'i kullanıcı e-posta + şifre'sini dış sistemde doğrular.
 * Başarılıysa kullanıcı bilgileri (telefon dahil) döner.
 */
const logger = require('../config/logger');

const BASE_URL = process.env.EXTERNAL_AUTH_URL || 'https://centralserviceapi.ertansa.com.tr';
const API_KEY_HEADER = process.env.EXTERNAL_AUTH_API_KEY_HEADER || 'X-dc8900323fe82ff17936824aa321dd07';
const API_KEY = process.env.EXTERNAL_AUTH_API_KEY || '';
const TIMEOUT_MS = parseInt(process.env.EXTERNAL_AUTH_TIMEOUT_MS || '8000');

function isEnabled() {
  return process.env.EXTERNAL_AUTH_ENABLED === 'true' && !!API_KEY;
}

/**
 * Kullanıcıyı dış API ile doğrula.
 * @param {string} email
 * @param {string} password
 * @returns {Promise<{valid: boolean, user?: object, error?: string}>}
 */
async function validateWithEmail(email, password) {
  if (!API_KEY) {
    throw new Error('EXTERNAL_AUTH_API_KEY tanımlı değil');
  }

  const url = `${BASE_URL.replace(/\/$/, '')}/api/Auth/validatewithemail`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [API_KEY_HEADER]: API_KEY,
      },
      body: JSON.stringify({ email, password }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      logger.warn(`[ExternalAuth] HTTP ${res.status}: ${txt.substring(0, 200)}`);
      // 401/400 — kimlik bilgileri hatalı
      if (res.status === 401 || res.status === 400 || res.status === 403) {
        return { valid: false, error: 'invalid_credentials' };
      }
      throw new Error(`Kimlik sunucusu hatası: HTTP ${res.status}`);
    }

    const body = await res.json();
    // Beklenen yapı: { success: true, message, data: { valid, userId, email, phoneNumber, displayName, ... } }
    if (!body?.success) {
      logger.warn(`[ExternalAuth] success=false: ${body?.message || '-'}`);
      return { valid: false, error: body?.message || 'invalid' };
    }
    const data = body.data || {};
    if (!data.valid) {
      return { valid: false, error: 'invalid_credentials' };
    }
    return {
      valid: true,
      user: {
        externalUserId: data.userId,
        email: data.email,
        displayName: data.displayName || [data.firstName, data.lastName].filter(Boolean).join(' ').trim() || data.username,
        firstName: data.firstName,
        lastName: data.lastName,
        phoneNumber: data.phoneNumber,
        username: data.username,
        companyName: data.companyName,
        departmentName: data.departmentName,
        jobTitleName: data.jobTitleName,
      },
    };
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      logger.error('[ExternalAuth] Timeout');
      throw new Error('Kimlik sunucusu zaman aşımı');
    }
    logger.error(`[ExternalAuth] Hata: ${err.message}`);
    throw new Error('Kimlik sunucusu ulaşılamıyor');
  }
}

module.exports = { validateWithEmail, isEnabled };
