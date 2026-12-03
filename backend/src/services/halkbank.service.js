/**
 * Halkbank Sanal POS Servisi (Asseco/NestPay 3D Pay Hosting)
 *
 * 3D Pay Hosting modeli: Kart bilgileri banka sayfasında girilir.
 * PCI DSS gerektirmez — müşteri bankaya yönlendirilir.
 *
 * Akış:
 *  1. initPayment() → Ödeme formu parametrelerini + hash oluşturur
 *  2. Frontend bu parametrelerle banka 3D gateway'ine form POST yapar
 *  3. Müşteri banka sayfasında kart bilgilerini girer
 *  4. Banka okUrl veya failUrl'e POST ile callback yapar
 *  5. handleCallback() → Hash doğrular, aboneliği aktifleştirir
 */

const crypto = require('crypto');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

const CLIENT_ID  = () => process.env.HALKBANK_CLIENT_ID || '';
const STORE_KEY  = () => process.env.HALKBANK_STORE_KEY || '';
const STORE_TYPE = '3D_PAY_HOSTING';
const CURRENCY = '949';
const TRAN_TYPE = 'Auth';
const GATEWAY_URL_TEST = 'https://entegrasyon.asseco-see.com.tr/fim/est3Dgate';
const GATEWAY_URL_PROD = 'https://sanalpos.halkbank.com.tr/fim/est3Dgate';
const TEST_MODE  = () => process.env.HALKBANK_TEST_MODE === '1';

function getGatewayUrl() {
  return TEST_MODE() ? GATEWAY_URL_TEST : GATEWAY_URL_PROD;
}

// PHP natcasesort eşleniği — case-insensitive alfabetik (byte-wise)
function natcasesortKeys(keys) {
  return [...keys].sort((a, b) => {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    if (al < bl) return -1;
    if (al > bl) return 1;
    return 0;
  });
}

function escapeHashValue(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

/**
 * NestPay Hash v3 — tüm POST parametrelerini kapsar.
 * Key'ler case-insensitive alfabetik sıralanır, değerler pipe ile birleştirilip
 * sonuna store key eklenir, sha512 → base64.
 *
 * @param {object} params — hash'lenecek parametreler
 * @param {string} storeKey — üye işyeri anahtarı
 * @param {string[]} extraExclude — hash'ten hariç tutulacak ek alanlar (lower-case)
 */
function generateHash(params, storeKey, extraExclude = []) {
  const excluded = new Set(['hash', 'encoding', ...extraExclude.map(s => s.toLowerCase())]);
  const keys = Object.keys(params).filter(k => !excluded.has(k.toLowerCase()));
  const sorted = natcasesortKeys(keys);

  const parts = sorted.map(k => {
    const val = params[k];
    return escapeHashValue(val === undefined || val === null ? '' : val);
  });

  const hashString = parts.join('|') + '|' + escapeHashValue(storeKey);
  return crypto.createHash('sha512').update(hashString, 'utf-8').digest('base64');
}

/**
 * Callback hash doğrulama — response'ta `countdown` da hariç tutulur (PDF 2.2).
 */
function verifyCallbackHash(body, storeKey) {
  const receivedHash = body.HASH || body.hash || '';
  if (!receivedHash) return false;
  const calculated = generateHash(body, storeKey, ['countdown']);
  const match = calculated === receivedHash;
  if (!match) {
    logger.warn(`[Halkbank VerifyHash] MISMATCH`);
    logger.warn(`[Halkbank VerifyHash] received: ${receivedHash}`);
    logger.warn(`[Halkbank VerifyHash] calculated: ${calculated}`);
    logger.warn(`[Halkbank VerifyHash] body keys: ${Object.keys(body).join(',')}`);
    logger.warn(`[Halkbank VerifyHash] body: ${JSON.stringify(body)}`);
  }
  return match;
}

/**
 * Ödeme başlat — frontend'e form parametreleri döner.
 * Frontend bu parametreleri hidden form ile banka gateway'ine POST eder.
 */
async function initPayment(id, okUrl, failUrl, callbackUrl, opts = {}) {
  const clientId = CLIENT_ID();
  const storeKey = STORE_KEY();

  if (!clientId || !storeKey) {
    throw new Error('Ödeme sistemi yapılandırması eksik. Lütfen yönetici ile iletişime geçin.');
  }

  // YENİ MİMARİ: Yenileme akışı için id = Payment.id, abone yeni başvuru için id = Subscriber.id
  let subscriber;
  let paymentRecord = null;
  let amount;
  let isRenewal = false;

  if (opts.isRenewal) {
    paymentRecord = await prisma.payment.findUnique({
      where: { id },
      include: { subscriber: { include: { tariff: true, branch: true } } },
    });
    if (!paymentRecord) throw new Error('Yenileme ödemesi bulunamadı');
    if (paymentRecord.status !== 'PENDING') throw new Error('Yenileme ödemesi PENDING durumda değil');
    subscriber = paymentRecord.subscriber;
    if (!subscriber) throw new Error('Yenilemeye bağlı abone bulunamadı');
    amount = parseFloat(paymentRecord.amount).toFixed(2);
    isRenewal = true;
  } else {
    subscriber = await prisma.subscriber.findUnique({
      where: { id },
      include: { tariff: true, branch: true },
    });
    if (!subscriber) throw new Error('Abone kaydı bulunamadı');
    if (subscriber.status !== 'APPROVED') throw new Error('Abonelik henüz onaylanmamış');
    if (subscriber.onlinePaymentStatus === 'SUCCESS') throw new Error('Bu abonelik için ödeme zaten tamamlandı');
    const basePrice = parseFloat(subscriber.tariff.price);
    const finalPrice = subscriber.isStaff ? basePrice * 0.75 : basePrice;
    if (finalPrice <= 0) throw new Error('Geçersiz tarife tutarı');
    amount = finalPrice.toFixed(2);
  }

  const idShort = (paymentRecord ? paymentRecord.id : subscriber.id).slice(0, 8);
  const oid = `PKN-${idShort}-${Date.now()}`;
  const rnd = crypto.randomBytes(16).toString('hex');
  if (!callbackUrl || !okUrl || !failUrl) {
    throw new Error('Ödeme callback URL\'leri eksik');
  }

  const params = {
    clientid: clientId,
    amount,
    okurl: okUrl,
    failUrl,
    TranType: TRAN_TYPE,
    Instalment: '',
    callbackUrl,
    currency: CURRENCY,
    rnd,
    storetype: STORE_TYPE,
    lang: 'tr',
    hashAlgorithm: 'ver3',
    BillToName: (subscriber.name || 'ParkNet').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, ''),
    BillToCompany: '',
    refreshtime: '5',
    oid,
  };

  const hash = generateHash(params, storeKey);

  if (isRenewal) {
    // Payment.transactionId'ye oid yaz, callback'te bununla bulacağız
    await prisma.payment.update({
      where: { id: paymentRecord.id },
      data: { transactionId: oid },
    });
  } else {
    await prisma.subscriber.update({
      where: { id: subscriber.id },
      data: {
        iyzicoToken: null,
        iyzicoConversationId: oid,
        onlinePaymentStatus: 'INIT',
      },
    });
  }

  logger.info(`[Halkbank] Ödeme başlatıldı: ${isRenewal ? 'RENEWAL payment=' + paymentRecord.id : 'NEW subscriber=' + subscriber.id} oid=${oid} tutar=₺${amount}`);

  return {
    gatewayUrl: getGatewayUrl(),
    formParams: { ...params, HASH: hash },
  };
}

/**
 * Yenileme callback'i — YENİ MİMARİ
 * Mevcut subscriber satırını uzatır, ayrı satır oluşturmaz.
 */
async function handleRenewalCallback(body, payment, ctx) {
  const { mdStatus, procReturnCode, response, authCode, transId, hostRefNum, oid } = ctx;
  const subscriber = payment.subscriber;

  // İdempotency
  if (payment.status === 'COMPLETED') {
    logger.info(`[Halkbank Renewal] Callback tekrarı atlandı (zaten COMPLETED): payment=${payment.id} oid=${oid}`);
    return { success: true, subscriberId: subscriber.id, endDate: subscriber.endDate, duplicate: true };
  }

  const is3DSuccess = mdStatus === '1';
  const isApproved = procReturnCode === '00' && response === 'Approved';

  if (!is3DSuccess || !isApproved) {
    const reason = !is3DSuccess
      ? `3D doğrulama başarısız (mdStatus: ${mdStatus})`
      : `Banka onaylamadı (${procReturnCode}: ${body.ErrMsg || response})`;
    // Yenileme Payment'ı sil — duplikasyon kalmasın, abone tekrar yenileme yapabilsin
    await prisma.payment.delete({ where: { id: payment.id } }).catch(() => {});
    logger.warn(`[Halkbank Renewal] Ödeme başarısız, Payment silindi: ${subscriber.plateNumber} — ${reason}`);
    return { success: false, subscriberId: subscriber.id, reason };
  }

  // Başarılı → Subscriber'ın endDate'ini providerData'daki renewalEnd'e uzat
  const now = new Date();
  const meta = payment.providerData || {};
  const newEndDate = meta.renewalEnd ? new Date(meta.renewalEnd) : null;
  if (!newEndDate || isNaN(newEndDate.getTime())) {
    logger.error(`[Halkbank Renewal] providerData.renewalEnd eksik/geçersiz: payment=${payment.id}`);
    throw new Error('Yenileme tarihi geçersiz');
  }

  // Tarife değişikliği varsa uygula
  const updateData = {
    status: 'ACTIVE',
    endDate: newEndDate,
    paymentMethod: 'ONLINE_HALKBANK',
    onlinePaymentStatus: 'SUCCESS',
    activatedAt: now,
  };
  if (meta.tariffId && meta.tariffId !== subscriber.tariffId) {
    updateData.tariffId = meta.tariffId;
  }
  if (meta.isExpired && meta.renewalStart) {
    // Süresi dolmuş abonelik yenilenince startDate de güncellenir
    updateData.startDate = new Date(meta.renewalStart);
  }

  await prisma.subscriber.update({ where: { id: subscriber.id }, data: updateData });

  // Payment'ı COMPLETED yap, ek bilgi ekle
  const updatedPayment = await prisma.payment.update({
    where: { id: payment.id },
    data: {
      status: 'COMPLETED',
      paidAt: now,
      providerData: {
        ...meta,
        halkbank: { oid, authCode, transId, hostRefNum, mdStatus, procReturnCode, response },
      },
      description: `Abonelik yenileme — ${subscriber.plateNumber} (${meta.isExpired ? 'expired' : 'active'})`,
    },
  });

  // E-Fatura
  try {
    const { InvoiceService } = require('./invoice.service');
    InvoiceService.createInvoiceForPayment(updatedPayment.id).catch(e => logger.error(`[Fatura] ${e.message}`));
  } catch (_) {}

  // SMS
  try {
    const { sendSms } = require('./sms.service');
    if (subscriber.phone) {
      const ad = (subscriber.name || '').trim();
      const sube = subscriber.branch?.name || '';
      const bitis = newEndDate.toLocaleDateString('tr-TR');
      const msg = `Sayın ${ad}, ${subscriber.plateNumber} plakalı aracınızın ${sube} otoparkı aboneliği başarıyla yenilenmiştir. Üyeliğiniz ${bitis} tarihine kadar geçerlidir. İyi günler dileriz.`;
      sendSms(subscriber.phone, msg).catch(() => {});
    }
  } catch (_) {}

  logger.info(`[Halkbank Renewal] Yenileme başarılı: ${subscriber.plateNumber} subscriber=${subscriber.id} → endDate=${newEndDate.toISOString().slice(0,10)}`);
  return { success: true, subscriberId: subscriber.id, endDate: newEndDate };
}

/**
 * Banka callback: POST ile gelen sonucu doğrular ve aboneliği aktifleştirir.
 */
async function handleCallback(body) {
  const storeKey = STORE_KEY();
  const oid = body.oid || body.ReturnOid;
  const mdStatus = body.mdStatus;
  const procReturnCode = body.ProcReturnCode;
  const response = body.Response;
  const authCode = body.AuthCode;
  const transId = body.TransId;
  const hostRefNum = body.HostRefNum;

  logger.info(`[Halkbank] Callback: oid=${oid}, mdStatus=${mdStatus}, response=${response}, procReturnCode=${procReturnCode}`);

  // Hash doğrula — callback gerçekten Halkbank'tan geldi mi?
  // Mismatch = sahte callback olabilir → kabul etme (güvenlik)
  if (!verifyCallbackHash(body, storeKey)) {
    logger.error(`[Halkbank] Hash DOĞRULANAMADI — callback reddedildi: oid=${oid}`);
    return { success: false, reason: 'Hash doğrulama başarısız (güvenlik)', hashInvalid: true };
  }

  // YENİ MİMARİ: Önce Payment olarak ara (yenileme akışı)
  const renewalPayment = await prisma.payment.findFirst({
    where: { transactionId: oid, paymentMethod: 'ONLINE_HALKBANK' },
    include: { subscriber: { include: { tariff: true, branch: true } } },
  });

  // Yenileme ödemesi bulundu mu? → Payment + bağlı subscriber'la çalış
  if (renewalPayment && renewalPayment.subscriber && renewalPayment.providerData?.kind === 'renewal') {
    return handleRenewalCallback(body, renewalPayment, { mdStatus, procReturnCode, response, authCode, transId, hostRefNum, oid });
  }

  // ESKİ MİMARİ (yeni abone başvurusu): Subscriber.iyzicoConversationId üzerinden bul
  const subscriber = await prisma.subscriber.findFirst({
    where: { iyzicoConversationId: oid },
    include: { tariff: true, branch: true },
  });

  if (!subscriber) {
    logger.error(`[Halkbank] Abone/Payment bulunamadı: oid=${oid}`);
    throw new Error('Abone bulunamadı');
  }

  // 3D authentication başarılı mı?
  // mdStatus: 1 = başarılı, 2,3,4,5,6,7,8 = başarısız
  // İdempotency: aynı ödeme zaten tamamlandıysa tekrar işleme, SMS spam'i engelle
  if (subscriber.onlinePaymentStatus === 'SUCCESS') {
    logger.info(`[Halkbank] Callback tekrarı atlandı (zaten SUCCESS): ${subscriber.id} oid=${oid}`);
    return { success: true, subscriberId: subscriber.id, endDate: subscriber.endDate, duplicate: true };
  }

  const is3DSuccess = mdStatus === '1';
  const isApproved = procReturnCode === '00' && response === 'Approved';

  if (!is3DSuccess || !isApproved) {
    const reason = !is3DSuccess
      ? `3D doğrulama başarısız (mdStatus: ${mdStatus})`
      : `Banka onaylamadı (${procReturnCode}: ${body.ErrMsg || response})`;

    // Eski mimaride kalan renewal satırları (geriye dönük uyumluluk)
    if (subscriber.notes === 'active_renewal' || subscriber.notes === 'expired_renewal') {
      await prisma.subscriber.delete({ where: { id: subscriber.id } }).catch(() => {});
      logger.warn(`[Halkbank] Renewal (legacy) ödeme başarısız, satır silindi: ${subscriber.id} (${subscriber.plateNumber}) — ${reason}`);
    } else {
      await prisma.subscriber.update({
        where: { id: subscriber.id },
        data: { onlinePaymentStatus: 'FAILED' },
      });
      logger.warn(`[Halkbank] Ödeme başarısız: ${subscriber.id} — ${reason}`);
    }

    return { success: false, subscriberId: subscriber.id, reason };
  }

  // Ödeme başarılı — aboneliği aktifleştir
  const now = new Date();
  const isExpiredRenewal = subscriber.notes === 'expired_renewal';
  const isActiveRenewal = subscriber.notes === 'active_renewal';

  let startDate, endDate;
  if (isActiveRenewal) {
    startDate = subscriber.startDate;
    endDate = subscriber.endDate;
  } else {
    startDate = now;
    endDate = new Date(now);
    if (subscriber.tariff.type === 'YEARLY') {
      endDate.setFullYear(endDate.getFullYear() + 1);
    } else {
      endDate.setMonth(endDate.getMonth() + 1);
    }
  }

  // ACTIVE renewal: eski (mevcut) aboneyi bul → endDate'ini uzat, yeni renewal kaydını sil.
  // Böylece tek subscriber kalır, vehicleLogs ID değişmez, geçmiş bütün hâlinde olur.
  let targetSubscriberId = subscriber.id;
  if (isActiveRenewal) {
    // Eski abone ACTIVE veya cron ile EXPIRED'e geçmiş olabilir — ikisini de yakala
    const previousSub = await prisma.subscriber.findFirst({
      where: {
        plateNumber: subscriber.plateNumber,
        branchId: subscriber.branchId,
        id: { not: subscriber.id },
        status: { in: ['ACTIVE', 'EXPIRED'] },
      },
      orderBy: { endDate: 'desc' },
    });
    if (previousSub) {
      logger.info(`[Halkbank] active_renewal merge: ${subscriber.plateNumber} eski abone ${previousSub.id} (${previousSub.status}) → endDate ${endDate.toISOString().slice(0,10)}`);
      // Eski kaydın endDate'ini uzat ve ACTIVE'e çek (EXPIRED ise yeniden aktive edilir)
      await prisma.subscriber.update({
        where: { id: previousSub.id },
        data: { status: 'ACTIVE', endDate, paymentMethod: 'ONLINE_HALKBANK', onlinePaymentStatus: 'SUCCESS', activatedAt: now },
      });
      // Yeni renewal kaydını sil (henüz payment bağlı değil — payment aşağıda eski'ye yazılacak)
      await prisma.subscriber.delete({ where: { id: subscriber.id } });
      targetSubscriberId = previousSub.id;
    } else {
      // Eski kayıt bulunamadı (beklenmedik) — yeni renewal'ı normal aktifleştir
      await prisma.subscriber.update({
        where: { id: subscriber.id },
        data: { status: 'ACTIVE', onlinePaymentStatus: 'SUCCESS', startDate, endDate, paymentMethod: 'ONLINE_HALKBANK', activatedAt: now, notes: null },
      });
    }
  } else if (isExpiredRenewal) {
    // Expired renewal: eski EXPIRED satırı bul → endDate uzat + ACTIVE'e çek, yeni satırı sil
    const previousSub = await prisma.subscriber.findFirst({
      where: {
        plateNumber: subscriber.plateNumber,
        branchId: subscriber.branchId,
        id: { not: subscriber.id },
        status: { in: ['EXPIRED', 'ACTIVE'] },
      },
      orderBy: { endDate: 'desc' },
    });
    if (previousSub) {
      logger.info(`[Halkbank] expired_renewal merge: ${subscriber.plateNumber} eski abone ${previousSub.id} (${previousSub.status}) → endDate ${endDate.toISOString().slice(0,10)}`);
      await prisma.subscriber.update({
        where: { id: previousSub.id },
        data: { status: 'ACTIVE', startDate, endDate, paymentMethod: 'ONLINE_HALKBANK', onlinePaymentStatus: 'SUCCESS', activatedAt: now, notes: null },
      });
      await prisma.subscriber.delete({ where: { id: subscriber.id } });
      targetSubscriberId = previousSub.id;
    } else {
      await prisma.subscriber.update({
        where: { id: subscriber.id },
        data: { status: 'ACTIVE', onlinePaymentStatus: 'SUCCESS', startDate, endDate, paymentMethod: 'ONLINE_HALKBANK', activatedAt: now, notes: null },
      });
    }
  } else {
    // Yeni abone — direkt aktifleştir
    await prisma.subscriber.update({
      where: { id: subscriber.id },
      data: { status: 'ACTIVE', onlinePaymentStatus: 'SUCCESS', startDate, endDate, paymentMethod: 'ONLINE_HALKBANK', activatedAt: now, notes: null },
    });
  }

  const basePrice = parseFloat(subscriber.tariff.price);
  const finalPrice = subscriber.isStaff ? basePrice * 0.75 : basePrice;

  const payment = await prisma.payment.create({
    data: {
      branchId: subscriber.branchId,
      subscriberId: targetSubscriberId,
      amount: finalPrice,
      currency: 'TRY',
      paymentMethod: 'ONLINE_HALKBANK',
      status: 'COMPLETED',
      transactionId: transId || oid,
      providerData: {
        halkbank: {
          oid,
          authCode,
          transId,
          hostRefNum,
          mdStatus,
          procReturnCode,
          response,
        },
      },
      description: `Online abonelik ödemesi (Halkbank): ${subscriber.plateNumber}`,
      paidAt: now,
    },
  });

  // E-Fatura oluştur (fire-and-forget)
  try {
    const { InvoiceService } = require('./invoice.service');
    InvoiceService.createInvoiceForPayment(payment.id).catch(e => logger.error(`[Fatura] ${e.message}`));
  } catch (_) {}

  // SMS bilgilendirme
  try {
    const { sendSms } = require('./sms.service');
    if (subscriber.phone) {
      const ad = (subscriber.name || '').trim();
      const sube = subscriber.branch?.name || '';
      const bitis = endDate.toLocaleDateString('tr-TR');
      const msg = `Sayın ${ad}, ${subscriber.plateNumber} plakalı aracınızın ${sube} otoparkı aboneliği başarıyla aktifleştirilmiştir. Üyeliğiniz ${bitis} tarihine kadar geçerlidir. İyi günler dileriz.`;
      sendSms(subscriber.phone, msg).catch(() => {});
    }
  } catch (_) {}

  logger.info(`[Halkbank] Ödeme başarılı, abonelik aktifleştirildi: ${subscriber.id} → ${endDate.toISOString()}`);
  return { success: true, subscriberId: subscriber.id, endDate };
}

/**
 * Park ücreti ödemesi başlat (PAYMENT_PENDING durumundaki araç için)
 */
async function initParkingPayment(vehicleLogId, okUrl, failUrl, callbackUrl) {
  const clientId = CLIENT_ID();
  const storeKey = STORE_KEY();

  if (!clientId || !storeKey) {
    throw new Error('Ödeme sistemi yapılandırması eksik');
  }

  const vehicleLog = await prisma.vehicleLog.findUnique({
    where: { id: vehicleLogId },
    include: { branch: true, tariff: true },
  });

  if (!vehicleLog) throw new Error('Araç kaydı bulunamadı');
  if (!['PARKED', 'PAYMENT_PENDING'].includes(vehicleLog.status)) throw new Error('Bu araç için ödeme yapılamaz');

  // Ücreti hesapla
  const PricingService = require('./pricing.service');
  const amount = await PricingService.calculateAmount(vehicleLog.tariff, vehicleLog.entryTime, new Date(), vehicleLog.vehicleType);
  if (amount <= 0) throw new Error('Ödeme tutarı sıfır');

  const oid = `PARK-${vehicleLogId.slice(0, 8)}-${Date.now()}`;
  const amountStr = amount.toFixed(2);
  const rnd = crypto.randomBytes(16).toString('hex');
  if (!callbackUrl || !okUrl || !failUrl) {
    throw new Error('Ödeme callback URL\'leri eksik');
  }

  const params = {
    clientid: clientId,
    storetype: STORE_TYPE,
    TranType: TRAN_TYPE,
    amount: amountStr,
    currency: CURRENCY,
    oid,
    okurl: okUrl,
    failUrl,
    callbackUrl,
    rnd,
    lang: 'tr',
    hashAlgorithm: 'ver3',
    BillToName: vehicleLog.plateNumber,
    encoding: 'UTF-8',
    refreshtime: '5',
  };

  const hash = generateHash(params, storeKey);

  // VehicleLog'a oid kaydet (callback'te bulmak için)
  await prisma.vehicleLog.update({
    where: { id: vehicleLogId },
    data: { notes: `halkbank_oid:${oid}`, status: 'PAYMENT_PENDING' },
  });

  const gatewayUrl = getGatewayUrl();
  logger.info(`[Halkbank Park] Ödeme başlatıldı: ${vehicleLog.plateNumber}, ₺${amountStr}, oid=${oid}`);

  return {
    gatewayUrl,
    formParams: { ...params, HASH: hash },
    amount: parseFloat(amountStr),
    plateNumber: vehicleLog.plateNumber,
  };
}

/**
 * Park ücreti callback
 */
async function handleParkingCallback(body) {
  const storeKey = STORE_KEY();
  const oid = body.oid || body.ReturnOid;
  const mdStatus = body.mdStatus;
  const procReturnCode = body.ProcReturnCode;
  const response = body.Response;
  const transId = body.TransId;
  const hostRefNum = body.HostRefNum;
  const authCode = body.AuthCode;

  logger.info(`[Halkbank Park] Callback: oid=${oid}, mdStatus=${mdStatus}, response=${response}`);

  if (!verifyCallbackHash(body, storeKey)) {
    logger.error(`[Halkbank Park] Hash DOĞRULANAMADI — callback reddedildi: oid=${oid}`);
    return { success: false, reason: 'Hash doğrulama başarısız (güvenlik)', hashInvalid: true };
  }

  // VehicleLog'u oid ile bul
  const vehicleLog = await prisma.vehicleLog.findFirst({
    where: { notes: { contains: oid } },
    include: { branch: true },
  });

  if (!vehicleLog) {
    logger.error(`[Halkbank Park] Araç bulunamadı: oid=${oid}`);
    throw new Error('Araç kaydı bulunamadı');
  }

  const is3DSuccess = mdStatus === '1';
  const isApproved = procReturnCode === '00' && response === 'Approved';

  if (!is3DSuccess || !isApproved) {
    const reason = !is3DSuccess
      ? `3D doğrulama başarısız (mdStatus: ${mdStatus})`
      : `Banka onaylamadı (${procReturnCode}: ${body.ErrMsg || response})`;
    logger.warn(`[Halkbank Park] Ödeme başarısız: ${vehicleLog.plateNumber} — ${reason}`);
    return { success: false, vehicleLogId: vehicleLog.id, reason };
  }

  // Ödeme başarılı — aracı çıkış yaptır
  const now = new Date();
  const durationMin = Math.ceil((now - new Date(vehicleLog.entryTime)) / 60000);
  const amount = parseFloat(body.amount || vehicleLog.amount || 0);

  await prisma.vehicleLog.update({
    where: { id: vehicleLog.id },
    data: {
      status: 'EXITED',
      exitTime: now,
      duration: durationMin,
      amount,
      notes: null,
    },
  });

  const payment = await prisma.payment.create({
    data: {
      branchId: vehicleLog.branchId,
      vehicleLogId: vehicleLog.id,
      amount,
      currency: 'TRY',
      paymentMethod: 'ONLINE_HALKBANK',
      status: 'COMPLETED',
      transactionId: transId || oid,
      providerData: { halkbank: { oid, authCode, transId, hostRefNum, mdStatus, procReturnCode, response } },
      description: `Mobil park ücreti: ${vehicleLog.plateNumber}`,
      paidAt: now,
    },
  });

  // Bariyer aç
  try {
    const { HikvisionISAPI } = require('./hikvision.service');
    const exitCamera = await prisma.camera.findFirst({
      where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
    });
    if (exitCamera) {
      const isapi = new HikvisionISAPI(exitCamera);
      await isapi.triggerAlarmOutput();
      logger.info(`[Halkbank Park] Bariyer açıldı: ${exitCamera.ipAddress}`);
    }
  } catch (e) {
    logger.error(`[Halkbank Park] Bariyer açma hatası: ${e.message}`);
  }

  logger.info(`[Halkbank Park] Ödeme başarılı: ${vehicleLog.plateNumber}, ₺${amount}`);
  return { success: true, vehicleLogId: vehicleLog.id, amount };
}

module.exports = { initPayment, handleCallback, initParkingPayment, handleParkingCallback, getGatewayUrl };
