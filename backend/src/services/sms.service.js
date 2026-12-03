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

/**
 * E-posta ile fatura gönder
 */
async function sendInvoiceEmail(email, { invoiceNumber, totalAmount, branchName, buyerName, invoiceUrl }) {
  try {
    const nodemailer = require('nodemailer');
    const smtpHost = process.env.SMTP_HOST;
    const smtpPort = process.env.SMTP_PORT || 587;
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    const smtpFrom = process.env.SMTP_FROM || 'noreply@parknet.com.tr';

    if (!smtpHost || !smtpUser) {
      logger.warn('[Email] SMTP yapılandırması eksik, e-posta gönderilmedi');
      return { success: false, error: 'E-posta yapılandırması eksik' };
    }

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: parseInt(smtpPort),
      secure: parseInt(smtpPort) === 465,
      auth: { user: smtpUser, pass: smtpPass },
    });

    const html = `
      <div style="font-family:'Segoe UI',system-ui,sans-serif;max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0">
        <div style="background:linear-gradient(135deg,#0ea5e9,#6366f1);color:#fff;padding:24px 28px;text-align:center">
          <h2 style="margin:0;font-size:20px">ParkNet e-Fatura</h2>
          <p style="margin:4px 0 0;font-size:13px;opacity:0.85">${branchName}</p>
        </div>
        <div style="padding:24px 28px">
          <p style="margin:0 0 16px;font-size:14px;color:#475569">Sayın ${buyerName || 'Müşterimiz'},</p>
          <p style="margin:0 0 20px;font-size:14px;color:#475569">Otopark kullanımınıza ait e-faturanız oluşturulmuştur.</p>
          <div style="background:#f8fafc;border-radius:10px;padding:16px;border:1px solid #e2e8f0;margin-bottom:20px">
            <div style="display:flex;justify-content:space-between;margin-bottom:8px">
              <span style="color:#64748b;font-size:13px">Fatura No</span>
              <span style="font-weight:700;font-family:monospace;font-size:14px">${invoiceNumber}</span>
            </div>
            <div style="display:flex;justify-content:space-between">
              <span style="color:#64748b;font-size:13px">Toplam Tutar</span>
              <span style="font-weight:700;font-size:18px;color:#0ea5e9">₺${totalAmount}</span>
            </div>
          </div>
          <a href="${invoiceUrl}" style="display:block;text-align:center;padding:12px 24px;background:#0ea5e9;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px">
            Faturayı Görüntüle
          </a>
        </div>
        <div style="text-align:center;padding:16px 28px;border-top:1px solid #f1f5f9;color:#94a3b8;font-size:11px">
          ParkNet Otopark Yönetim Sistemi
        </div>
      </div>
    `;

    await transporter.sendMail({
      from: `"ParkNet" <${smtpFrom}>`,
      to: email,
      subject: `ParkNet e-Fatura — ${invoiceNumber}`,
      html,
    });

    logger.info(`[Email] Fatura e-postası gönderildi → ${email} (${invoiceNumber})`);
    return { success: true };
  } catch (err) {
    logger.error(`[Email] Gönderim hatası → ${email}: ${err.message}`);
    return { success: false, error: err.message };
  }
}

module.exports = { sendSms, sendBulkSms, getCredit, normalizePhone, sendInvoiceEmail };
