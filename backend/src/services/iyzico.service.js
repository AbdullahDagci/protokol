/**
 * İyzico Online Ödeme Servisi
 * Abonelik başvuruları için 3D Secure ödeme formu oluşturur ve callback işler.
 */

const Iyzipay = require('iyzipay');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

const iyzipay = new Iyzipay({
  apiKey: process.env.IYZICO_API_KEY || 'sandbox-afXhYFrfnGpVFKYp31sSKbzFCBiDmc2L',
  secretKey: process.env.IYZICO_SECRET_KEY || 'sandbox-zWkizFkiGAGGGKClXEoiUWOHXcQRfWpK',
  uri: process.env.IYZICO_BASE_URL || 'https://sandbox-api.iyzipay.com',
});

/**
 * Abonelik için iyzico 3D Secure ödeme formu oluşturur.
 * Subscriber kaydı APPROVED statüsünde olmalıdır.
 */
async function initPayment(subscriberId, callbackUrl, ip) {
  const subscriber = await prisma.subscriber.findUnique({
    where: { id: subscriberId },
    include: { tariff: true, branch: true },
  });

  if (!subscriber) throw new Error('Abone kaydı bulunamadı');
  if (subscriber.status !== 'APPROVED') throw new Error('Abonelik henüz onaylanmamış');
  if (subscriber.onlinePaymentStatus === 'SUCCESS') throw new Error('Bu abonelik için ödeme zaten tamamlandı');

  const amount = parseFloat(subscriber.tariff.price);
  if (amount <= 0) throw new Error('Geçersiz tarife tutarı');

  // İsimsiz kullanıcı için güvenli değerler
  const nameParts = (subscriber.name || 'Abone').split(' ');
  const firstName = nameParts[0] || 'Abone';
  const lastName = nameParts.slice(1).join(' ') || 'Kullanıcı';

  const conversationId = `SUB-${subscriberId}-${Date.now()}`;

  const request = {
    locale: Iyzipay.LOCALE.TR,
    conversationId,
    price: amount.toFixed(2),
    paidPrice: amount.toFixed(2),
    currency: Iyzipay.CURRENCY.TRY,
    basketId: subscriberId,
    paymentGroup: Iyzipay.PAYMENT_GROUP.SUBSCRIPTION,
    callbackUrl,
    enabledInstallments: [1],
    buyer: {
      id: subscriberId,
      name: firstName,
      surname: lastName,
      gsmNumber: subscriber.phone || '+905000000000',
      email: subscriber.email || `${subscriber.plateNumber.toLowerCase().replace(/\s/g, '')}@parknet.local`,
      identityNumber: subscriber.tcNo || '00000000000',
      registrationAddress: subscriber.branch?.address || 'Erzurum',
      ip: ip || '85.34.78.112',
      city: 'Erzurum',
      country: 'Turkey',
    },
    shippingAddress: {
      contactName: subscriber.name,
      city: 'Erzurum',
      country: 'Turkey',
      address: subscriber.branch?.address || 'Erzurum',
    },
    billingAddress: {
      contactName: subscriber.name,
      city: 'Erzurum',
      country: 'Turkey',
      address: subscriber.branch?.address || 'Erzurum',
    },
    basketItems: [
      {
        id: `TARIFF-${subscriber.tariffId}`,
        name: `${subscriber.branch?.name} - ${subscriber.tariff.name}`,
        category1: 'Otopark Aboneliği',
        itemType: Iyzipay.BASKET_ITEM_TYPE.VIRTUAL,
        price: amount.toFixed(2),
      },
    ],
  };

  return new Promise((resolve, reject) => {
    iyzipay.checkoutFormInitialize.create(request, async (err, result) => {
      if (err) {
        logger.error(`[İyzico] Ödeme formu oluşturma hatası: ${subscriberId} — ${err.message || JSON.stringify(err)}`);
        return reject(new Error('Ödeme formu oluşturulamadı'));
      }

      if (result.status !== 'success') {
        logger.error(`[İyzico] Ödeme formu başarısız: ${result.errorMessage}`);
        return reject(new Error(result.errorMessage || 'Ödeme başlatılamadı'));
      }

      // Token ve conversationId'yi DB'ye kaydet
      await prisma.subscriber.update({
        where: { id: subscriberId },
        data: {
          iyzicoToken: result.token,
          iyzicoConversationId: conversationId,
          onlinePaymentStatus: 'INIT',
        },
      });

      logger.info(`[İyzico] Ödeme formu oluşturuldu: ${subscriberId} token=${result.token}`);
      resolve({ token: result.token, checkoutFormContent: result.checkoutFormContent });
    });
  });
}

/**
 * İyzico callback: ödeme sonucunu doğrular ve aboneliği aktifleştirir.
 */
async function handleCallback(token) {
  return new Promise((resolve, reject) => {
    iyzipay.checkoutForm.retrieve({ locale: Iyzipay.LOCALE.TR, token }, async (err, result) => {
      if (err) {
        logger.error(`[İyzico] Callback hatası: ${err.message}`);
        return reject(new Error('Ödeme doğrulaması başarısız'));
      }

      const subscriber = await prisma.subscriber.findFirst({
        where: { iyzicoToken: token },
        include: { tariff: true },
      });

      if (!subscriber) {
        logger.error(`[İyzico] Token için abone bulunamadı: ${token}`);
        return reject(new Error('Abone kaydı bulunamadı'));
      }

      if (result.status !== 'success' || result.paymentStatus !== 'SUCCESS') {
        // Ödeme başarısız
        await prisma.subscriber.update({
          where: { id: subscriber.id },
          data: { onlinePaymentStatus: 'FAILED' },
        });
        logger.warn(`[İyzico] Ödeme başarısız: ${subscriber.id} — ${result.errorMessage}`);
        return resolve({ success: false, subscriberId: subscriber.id, error: result.errorMessage });
      }

      // Abonelik tarihlerini hesapla
      const now = new Date();
      let endDate = new Date(now);
      if (subscriber.tariff.type === 'YEARLY') {
        endDate.setFullYear(endDate.getFullYear() + 1);
      } else {
        endDate.setMonth(endDate.getMonth() + 1);
      }

      // Aboneliği aktifleştir
      const updated = await prisma.subscriber.update({
        where: { id: subscriber.id },
        data: {
          status: 'ACTIVE',
          onlinePaymentStatus: 'SUCCESS',
          startDate: now,
          endDate,
          paymentMethod: 'ONLINE_IYZICO',
          activatedAt: now,
        },
      });

      // Ödeme kaydı oluştur
      await prisma.payment.create({
        data: {
          branchId: subscriber.branchId,
          subscriberId: subscriber.id,
          amount: subscriber.tariff.price,
          currency: 'TRY',
          paymentMethod: 'ONLINE_IYZICO',
          status: 'COMPLETED',
          transactionId: result.paymentId,
          providerData: { iyzico: { paymentId: result.paymentId, conversationId: result.conversationId } },
          description: `Online abonelik ödemesi: ${subscriber.plateNumber}`,
          paidAt: now,
        },
      });

      logger.info(`[İyzico] Ödeme başarılı, abonelik aktifleştirildi: ${subscriber.id} → ${endDate.toISOString()}`);
      resolve({ success: true, subscriberId: subscriber.id, endDate });
    });
  });
}

module.exports = { initPayment, handleCallback };
