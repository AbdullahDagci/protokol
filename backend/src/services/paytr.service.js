/**
 * PayTR Online Ödeme Servisi
 * Abonelik başvuruları için PayTR iFrame ödeme formu oluşturur ve callback işler.
 *
 * Akış:
 *  1. initPayment()  → PayTR'dan token alır, iframe URL döner
 *  2. Frontend iframe embed eder, kullanıcı kartını girer
 *  3. PayTR callback URL'ye POST atar
 *  4. handleCallback() → hash doğrular, aboneliği aktifleştirir
 */

const https = require('https');
const crypto = require('crypto');
const qs = require('querystring');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

const MERCHANT_ID   = process.env.PAYTR_MERCHANT_ID;
const MERCHANT_KEY  = process.env.PAYTR_MERCHANT_KEY;
const MERCHANT_SALT = process.env.PAYTR_MERCHANT_SALT;
const TEST_MODE     = process.env.PAYTR_TEST_MODE === '1' ? '1' : '0';

/**
 * PayTR iFrame token oluştur.
 */
async function initPayment(subscriberId, okUrl, failUrl, userIp) {
  const subscriber = await prisma.subscriber.findUnique({
    where: { id: subscriberId },
    include: { tariff: true, branch: true },
  });

  if (!subscriber) throw new Error('Abone kaydı bulunamadı');
  if (subscriber.status !== 'APPROVED') throw new Error('Abonelik henüz onaylanmamış');
  if (subscriber.onlinePaymentStatus === 'SUCCESS') throw new Error('Bu abonelik için ödeme zaten tamamlandı');

  const amount = Math.round(parseFloat(subscriber.tariff.price) * 100); // kuruş
  if (amount <= 0) throw new Error('Geçersiz tarife tutarı');

  const merchantOid = `SUB-${subscriberId}-${Date.now()}`;
  const email = subscriber.email || `${subscriber.plateNumber.toLowerCase().replace(/\s/g, '')}@parknet.local`;
  const userName = subscriber.name || 'Abone';
  const userPhone = subscriber.phone || '05000000000';
  const userAddress = subscriber.branch?.address || 'Erzurum';

  // Sepet: [[ürün adı, birim fiyat (kuruş string), adet]]
  const userBasket = Buffer.from(
    JSON.stringify([[`${subscriber.branch?.name} - ${subscriber.tariff.name}`, String(amount), 1]])
  ).toString('base64');

  // Hash oluştur
  const hashStr = `${MERCHANT_ID}${userIp}${merchantOid}${email}${amount}card01${TEST_MODE}`;
  const paytrToken = crypto
    .createHmac('sha256', MERCHANT_KEY)
    .update(hashStr + MERCHANT_SALT)
    .digest('base64');

  const params = qs.stringify({
    merchant_id:       MERCHANT_ID,
    user_ip:           userIp,
    merchant_oid:      merchantOid,
    email,
    payment_amount:    amount,
    paytr_token:       paytrToken,
    user_basket:       userBasket,
    debug_on:          TEST_MODE === '1' ? '1' : '0',
    no_installment:    '1',
    max_installment:   '1',
    user_name:         userName,
    user_address:      userAddress,
    user_phone:        userPhone,
    merchant_ok_url:   okUrl,
    merchant_fail_url: failUrl,
    payment_type:      'card',
    currency:          'TL',
    test_mode:         TEST_MODE,
    lang:              'tr',
  });

  // PayTR API'ye token isteği at
  const token = await new Promise((resolve, reject) => {
    const options = {
      hostname: 'www.paytr.com',
      path: '/odeme/api/v1',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(params),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const result = JSON.parse(data);
          if (result.status === 'success') {
            resolve(result.token);
          } else {
            reject(new Error(result.reason || 'PayTR token alınamadı'));
          }
        } catch (e) {
          reject(new Error('PayTR yanıtı işlenemedi'));
        }
      });
    });

    req.on('error', reject);
    req.write(params);
    req.end();
  });

  // merchantOid ve token DB'ye kaydet
  await prisma.subscriber.update({
    where: { id: subscriberId },
    data: {
      iyzicoToken: token,                 // paytr token için aynı alanı kullanıyoruz
      iyzicoConversationId: merchantOid,  // merchantOid için aynı alanı kullanıyoruz
      onlinePaymentStatus: 'INIT',
    },
  });

  logger.info(`[PayTR] Token oluşturuldu: ${subscriberId} oid=${merchantOid}`);

  return {
    token,
    iframeUrl: `https://www.paytr.com/odeme/guvenli/${token}`,
  };
}

/**
 * PayTR callback: POST ile gelen sonucu doğrular ve aboneliği aktifleştirir.
 * PayTR'ın beklediği yanıt: "OK"
 */
async function handleCallback(body) {
  const { merchant_oid, status, total_amount, hash } = body;

  // Hash doğrula
  const hashStr = `${merchant_oid}${MERCHANT_SALT}${status}${total_amount}`;
  const expectedHash = crypto
    .createHmac('sha256', MERCHANT_KEY)
    .update(hashStr)
    .digest('base64');

  if (hash !== expectedHash) {
    logger.error(`[PayTR] Geçersiz hash: oid=${merchant_oid}`);
    throw new Error('Geçersiz hash');
  }

  const subscriber = await prisma.subscriber.findFirst({
    where: { iyzicoConversationId: merchant_oid },
    include: { tariff: true },
  });

  if (!subscriber) {
    logger.error(`[PayTR] merchantOid için abone bulunamadı: ${merchant_oid}`);
    throw new Error('Abone bulunamadı');
  }

  if (status === 'failed') {
    await prisma.subscriber.update({
      where: { id: subscriber.id },
      data: { onlinePaymentStatus: 'FAILED' },
    });
    logger.warn(`[PayTR] Ödeme başarısız: ${subscriber.id}`);
    return { success: false, subscriberId: subscriber.id };
  }

  // Ödeme başarılı — aboneliği aktifleştir
  const now = new Date();
  const endDate = new Date(now);
  if (subscriber.tariff.type === 'YEARLY') {
    endDate.setFullYear(endDate.getFullYear() + 1);
  } else {
    endDate.setMonth(endDate.getMonth() + 1);
  }

  await prisma.subscriber.update({
    where: { id: subscriber.id },
    data: {
      status: 'ACTIVE',
      onlinePaymentStatus: 'SUCCESS',
      startDate: now,
      endDate,
      paymentMethod: 'ONLINE_IYZICO', // ONLINE_PAYTR olarak güncellenebilir
      activatedAt: now,
    },
  });

  await prisma.payment.create({
    data: {
      branchId: subscriber.branchId,
      subscriberId: subscriber.id,
      amount: subscriber.tariff.price,
      currency: 'TRY',
      paymentMethod: 'ONLINE_IYZICO',
      status: 'COMPLETED',
      transactionId: merchant_oid,
      providerData: { paytr: { merchant_oid, total_amount } },
      description: `Online abonelik ödemesi (PayTR): ${subscriber.plateNumber}`,
      paidAt: now,
    },
  });

  logger.info(`[PayTR] Ödeme başarılı, abonelik aktifleştirildi: ${subscriber.id} → ${endDate.toISOString()}`);
  return { success: true, subscriberId: subscriber.id, endDate };
}

module.exports = { initPayment, handleCallback };
