/**
 * ParkNet - Central Service SMS API (REST)
 * Base: https://centralserviceapi.ertansa.com.tr
 * Auth: Custom header name (SMS_API_KEY_HEADER) → SMS_API_KEY
 */

const logger = require('../config/logger');

const SMS_API_URL = (process.env.SMS_API_URL || '').replace(/\/$/, '');
const SMS_API_KEY_HEADER = process.env.SMS_API_KEY_HEADER || 'X-API-KEY';
const SMS_API_KEY = process.env.SMS_API_KEY || '';

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('90') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return '9' + digits;
  if (digits.length === 10) return '90' + digits;
  return digits;
}

async function postJson(path, payload) {
  if (!SMS_API_URL || !SMS_API_KEY) {
    logger.warn('[SMS] Central API yapılandırması eksik (SMS_API_URL / SMS_API_KEY)');
    return { success: false, error: 'SMS yapılandırması eksik' };
  }
  try {
    const res = await fetch(`${SMS_API_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [SMS_API_KEY_HEADER]: SMS_API_KEY,
      },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { raw: text }; }
    if (!res.ok) {
      return { success: false, error: `HTTP ${res.status}: ${body?.message || text}`, body };
    }
    return { success: true, body };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function sendSms(phone, message) {
  const number = normalizePhone(phone);
  const r = await postJson('/api/Sms/send', { phoneNumber: number, message });
  if (r.success && r.body?.success) {
    const messageId = r.body?.data?.messageId;
    logger.info(`[SMS] Gönderildi → ${number} | messageId=${messageId}`);
    return { success: true, messageId };
  }
  const err = r.body?.data?.error || r.body?.message || r.error || 'Bilinmeyen hata';
  logger.error(`[SMS] Hata → ${number}: ${err}`);
  return { success: false, error: err };
}

async function sendBulkSms(phones, message) {
  const phoneNumbers = (phones || []).map(normalizePhone).filter(Boolean);
  if (phoneNumbers.length === 0) return { success: false, error: 'Alıcı listesi boş' };
  const r = await postJson('/api/Sms/send-bulk', { phoneNumbers, message });
  if (r.success && r.body?.success) {
    logger.info(`[SMS] Toplu gönderim başarılı → ${phoneNumbers.length} alıcı`);
    return { success: true, body: r.body };
  }
  const err = r.body?.data?.error || r.body?.message || r.error || 'Bilinmeyen hata';
  logger.error(`[SMS] Toplu gönderim hatası: ${err}`);
  return { success: false, error: err };
}

async function getCredit() {
  // Central Service API şu an kredi sorgu endpoint'i bilmiyor — placeholder
  return { success: false, error: 'Central API kredi sorgusu desteklemiyor' };
}

module.exports = { sendSms, sendBulkSms, getCredit, normalizePhone };
