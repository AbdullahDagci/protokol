/**
 * ParkNet - Abone Kayıt (Public / Auth gerektirmeyen)
 *
 * Vatandaşlar bu endpoint'ler üzerinden abone başvurusu yapar.
 * Yeni akış: Başvuru → Admin Onayı → Online Ödeme (iyzico) → Otomatik Aktifleşme
 */

const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

// Rate limiting for public registration endpoints
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 saat
  max: 10, // Her IP'den max 10 istek/saat
  message: { error: 'Çok fazla istek gönderildi, lütfen daha sonra tekrar deneyin' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Aktif şubeleri ve abone kapasitelerini getir
router.get('/branches', async (req, res, next) => {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      select: { id: true, name: true, address: true, subscriberCapacity: true },
      orderBy: { name: 'asc' },
    });

    const counts = await prisma.subscriber.groupBy({
      by: ['branchId'],
      where: { status: { in: ['ACTIVE', 'PENDING', 'APPROVED'] } },
      _count: true,
    });
    const countMap = Object.fromEntries(counts.map(c => [c.branchId, c._count]));

    const result = branches.map(b => ({
      id: b.id,
      name: b.name,
      address: b.address,
      subscriberCapacity: b.subscriberCapacity,
      currentSubscribers: countMap[b.id] || 0,
      available: b.subscriberCapacity ? Math.max(0, b.subscriberCapacity - (countMap[b.id] || 0)) : null,
      isFull: b.subscriberCapacity ? (countMap[b.id] || 0) >= b.subscriberCapacity : false,
    }));

    res.json(result);
  } catch (err) { next(err); }
});

// Abonelik tarifelerini getir (sadece MONTHLY ve YEARLY)
router.get('/tariffs', async (req, res, next) => {
  try {
    const tariffs = await prisma.tariff.findMany({
      where: { isActive: true, type: { in: ['MONTHLY', 'YEARLY'] } },
      select: { id: true, name: true, type: true, price: true, unit: true, vehicleType: true },
      orderBy: { sortOrder: 'asc' },
    });
    res.json(tariffs);
  } catch (err) { next(err); }
});

// Abone başvurusu oluştur
router.post('/register', registrationLimiter, async (req, res, next) => {
  try {
    const { plateNumber, name, phone, email, tcNo, branchId, tariffId, vehicleType, isStaff } = req.body;

    if (!plateNumber || !name || !phone || !branchId || !tariffId) {
      return res.status(400).json({ error: 'Plaka, ad soyad, telefon, şube ve tarife zorunludur' });
    }

    const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { subscriberCapacity: true, name: true, isActive: true } });
    if (!branch || !branch.isActive) {
      return res.status(400).json({ error: 'Geçersiz veya aktif olmayan şube' });
    }

    if (branch.subscriberCapacity) {
      const currentCount = await prisma.subscriber.count({
        where: { branchId, status: { in: ['ACTIVE', 'PENDING', 'APPROVED'] } },
      });
      if (currentCount >= branch.subscriberCapacity) {
        return res.status(400).json({ error: 'Bu şubenin abone kapasitesi dolmuştur' });
      }
    }

    const existing = await prisma.subscriber.findFirst({
      where: { plateNumber: plateNumber.toUpperCase().replace(/\s/g, ''), branchId, status: { in: ['ACTIVE', 'PENDING', 'APPROVED'] } },
    });
    if (existing) {
      return res.status(400).json({ error: 'Bu plaka için zaten aktif veya bekleyen bir abonelik başvurusu mevcut' });
    }

    const tariff = await prisma.tariff.findUnique({ where: { id: tariffId }, select: { id: true, type: true, name: true } });
    if (!tariff) return res.status(400).json({ error: 'Geçersiz tarife' });

    const subscriber = await prisma.subscriber.create({
      data: {
        plateNumber: plateNumber.toUpperCase().replace(/\s/g, ''),
        name: name.trim(),
        phone: phone.trim(),
        email: email?.trim() || null,
        tcNo: tcNo?.trim() || null,
        branchId,
        tariffId,
        vehicleType: vehicleType || 'BINEK',
        isStaff: isStaff || false,
        status: 'PENDING',
        startDate: new Date(),
        endDate: new Date(),
      },
    });

    logger.info(`[Abone Kayıt] Yeni başvuru: ${subscriber.plateNumber} → ${branch.name} (${tariff.name})`);

    // Aynı telefona sahip mobil kullanıcı varsa plakayı otomatik ekle
    try {
      const normalizedPhone = phone.replace(/\D/g, '').replace(/^0/, '');
      const mobileUser = await prisma.mobileUser.findUnique({ where: { phone: normalizedPhone } });
      if (mobileUser && !mobileUser.plates.includes(subscriber.plateNumber)) {
        await prisma.mobileUser.update({
          where: { id: mobileUser.id },
          data: { plates: { push: subscriber.plateNumber } },
        });
        logger.info(`[Abone Kayıt] Plaka mobil kullanıcıya eklendi: ${subscriber.plateNumber} → ${normalizedPhone}`);
      }
    } catch (e) { logger.error(`[Abone Kayıt] Mobil plaka eşleştirme hatası: ${e.message}`); }

    res.status(201).json({
      message: 'Başvurunuz alınmıştır. Admin onayının ardından ödeme yapabileceksiniz.',
      id: subscriber.id,
      plateNumber: subscriber.plateNumber,
    });
  } catch (err) { next(err); }
});

// Başvuru durumu sorgula (plaka ile)
router.get('/status/:plateNumber', async (req, res, next) => {
  try {
    const plate = req.params.plateNumber.toUpperCase().replace(/\s/g, '');
    // DB'de plaka boşluklu olabilir, boşluksuz normalize ederek ara
    const matchingIds = await prisma.$queryRaw`
      SELECT id FROM subscribers
      WHERE UPPER(REPLACE("plateNumber", ' ', '')) = ${plate}
        AND status IN ('PENDING', 'APPROVED', 'ACTIVE', 'EXPIRED')
      ORDER BY "createdAt" DESC
      LIMIT 1
    `;
    const subscriber = matchingIds.length > 0
      ? await prisma.subscriber.findUnique({
          where: { id: matchingIds[0].id },
          select: {
            id: true, plateNumber: true, name: true, status: true, isStaff: true, vehicleType: true,
            onlinePaymentStatus: true, createdAt: true, activatedAt: true,
            startDate: true, endDate: true,
            tariff: { select: { id: true, name: true, price: true, type: true } },
            branch: { select: { id: true, name: true } },
          },
        })
      : null;

    if (!subscriber) return res.status(404).json({ error: 'Bu plakaya ait başvuru bulunamadı' });

    const statusLabels = {
      PENDING: 'Admin Onayı Bekleniyor',
      APPROVED: 'Onaylandı — Ödeme Bekleniyor',
      ACTIVE: 'Aktif',
      EXPIRED: 'Süresi Dolmuş',
    };

    const basePrice = Number(subscriber.tariff.price);
    const finalPrice = subscriber.isStaff ? basePrice * 0.75 : basePrice;

    // Bekleyen yenileme Payment'ı var mı? (yeni mimari)
    const pendingRenewal = (subscriber.status === 'ACTIVE' || subscriber.status === 'EXPIRED')
      ? await prisma.payment.findFirst({
          where: {
            subscriberId: subscriber.id,
            status: 'PENDING',
            paymentMethod: 'ONLINE_HALKBANK',
            createdAt: { gt: new Date(Date.now() - 30 * 60 * 1000) }, // son 30dk içinde — abandoned olanları sayma
          },
        })
      : null;

    // Yenileme: aktif (son 7 gün içinde bitecek) veya süresi dolmuş abonelikler yenilenebilir
    const sevenDaysFromNow = new Date();
    sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);
    const canRenew = !pendingRenewal && (
      (subscriber.status === 'ACTIVE' && new Date(subscriber.endDate) <= sevenDaysFromNow) ||
      subscriber.status === 'EXPIRED'
    );

    res.json({
      id: subscriber.id,
      plateNumber: subscriber.plateNumber,
      name: subscriber.name,
      status: subscriber.status,
      isStaff: subscriber.isStaff,
      statusLabel: statusLabels[subscriber.status] || subscriber.status,
      vehicleType: subscriber.vehicleType,
      canPay: subscriber.status === 'APPROVED' && subscriber.onlinePaymentStatus !== 'SUCCESS',
      canRenew,
      pendingRenewal: pendingRenewal ? {
        id: pendingRenewal.id,
        amount: parseFloat(pendingRenewal.amount),
        createdAt: pendingRenewal.createdAt,
      } : null,
      branchId: subscriber.branch.id,
      branchName: subscriber.branch.name,
      tariffId: subscriber.tariff.id,
      tariffName: subscriber.tariff.name,
      tariffPrice: finalPrice,
      tariffBasePrice: basePrice,
      tariffType: subscriber.tariff.type,
      startDate: subscriber.startDate,
      endDate: subscriber.endDate,
      createdAt: subscriber.createdAt,
      activatedAt: subscriber.activatedAt,
    });
  } catch (err) { next(err); }
});

// Abonelik yenileme başvurusu (ACTIVE veya EXPIRED → yeni PENDING kayıt oluşturur)
router.post('/renew/:subscriberId', async (req, res, next) => {
  try {
    const subscriber = await prisma.subscriber.findUnique({
      where: { id: req.params.subscriberId },
      include: { tariff: true, branch: { select: { name: true } } },
    });

    if (!subscriber) return res.status(404).json({ error: 'Abonelik bulunamadı' });
    if (subscriber.status !== 'ACTIVE' && subscriber.status !== 'EXPIRED') {
      return res.status(400).json({ error: 'Sadece aktif veya süresi dolmuş abonelikler yenilenebilir' });
    }

    // Süresi dolmuş abonelik yenilemesinde kapasite kontrolü kaldırıldı:
    // mevcut müşteri kendi aboneliğini yeniliyor — yeni kontenjan kullanmıyor.
    // Eski mantık dolmuş otoparkta abonenin geri dönmesini engelliyordu.

    // Zaten bekleyen yenileme Payment'ı var mı?
    const existingPendingPayment = await prisma.payment.findFirst({
      where: {
        subscriberId: subscriber.id,
        status: 'PENDING',
        paymentMethod: 'ONLINE_HALKBANK',
      },
    });
    if (existingPendingPayment) {
      // Eski INIT durumda kalmış olabilir — 30dk'dan eskiyse temizle, değilse blokla
      const ageMs = Date.now() - new Date(existingPendingPayment.createdAt).getTime();
      if (ageMs > 30 * 60 * 1000) {
        await prisma.payment.delete({ where: { id: existingPendingPayment.id } });
        logger.info(`[Abone Yenileme] Eski PENDING ödeme silindi: ${existingPendingPayment.id} (${Math.round(ageMs/60000)}dk)`);
      } else {
        return res.status(400).json({ error: 'Bu abonelik için zaten bekleyen bir yenileme ödemesi mevcut' });
      }
    }

    // Tarife değişikliği kontrolü
    const { tariffId: newTariffId } = req.body;
    let tariff = subscriber.tariff;
    let useTariffId = subscriber.tariffId;
    if (newTariffId && newTariffId !== subscriber.tariffId) {
      const newTariff = await prisma.tariff.findUnique({ where: { id: newTariffId }, select: { id: true, type: true, name: true, isActive: true } });
      if (!newTariff || !newTariff.isActive) {
        return res.status(400).json({ error: 'Geçersiz veya aktif olmayan tarife' });
      }
      tariff = newTariff;
      useTariffId = newTariff.id;
    }

    // Bitmiş abonelik → bugünden başla. Aktif abonelik → mevcut bitiş tarihinden devam
    const isExpired = subscriber.status === 'EXPIRED' || new Date(subscriber.endDate) < new Date();
    const renewalStart = isExpired ? new Date() : new Date(subscriber.endDate);
    const renewalEnd = new Date(renewalStart);
    if (tariff.type === 'YEARLY') {
      renewalEnd.setFullYear(renewalEnd.getFullYear() + 1);
    } else {
      renewalEnd.setMonth(renewalEnd.getMonth() + 1);
    }

    const basePrice = Number(tariff.price);
    const finalPrice = subscriber.isStaff ? basePrice * 0.75 : basePrice;

    // YENİ MİMARİ: Subscriber satırı yaratma. Payment(PENDING) oluştur.
    // Payment.providerData yenileme metadata'sını taşır, başarılı callback'te eski subscriber'ın endDate'i uzar.
    const payment = await prisma.payment.create({
      data: {
        branchId: subscriber.branchId,
        subscriberId: subscriber.id, // Mevcut tek satır — duplikasyon yok
        amount: finalPrice,
        paymentMethod: 'ONLINE_HALKBANK',
        status: 'PENDING',
        description: `Abonelik yenileme — ${subscriber.plateNumber} (${isExpired ? 'expired' : 'active'})`,
        providerData: {
          kind: 'renewal',
          isExpired,
          tariffId: useTariffId,
          tariffName: tariff.name,
          isStaff: !!subscriber.isStaff,
          renewalStart: renewalStart.toISOString(),
          renewalEnd: renewalEnd.toISOString(),
        },
      },
    });

    logger.info(`[Abone Yenileme] Payment oluşturuldu: ${payment.id} (${subscriber.plateNumber}, ${isExpired ? 'expired' : 'active'}) → ${renewalStart.toISOString().split('T')[0]} - ${renewalEnd.toISOString().split('T')[0]}`);

    res.status(201).json({
      message: 'Abonelik yenilemeniz için ödeme yapabilirsiniz.',
      id: payment.id, // Frontend bu id ile /payment/initiate/:id çağırır
      paymentId: payment.id, // Açık isimle de döndür
      isRenewal: true,
      plateNumber: subscriber.plateNumber,
      tariffName: tariff.name,
      tariffPrice: finalPrice,
      tariffBasePrice: basePrice,
      isStaff: !!subscriber.isStaff,
      startDate: renewalStart,
      endDate: renewalEnd,
      canPay: true,
    });
  } catch (err) { next(err); }
});

// Yenileme Payment'ını iptal et (ödeme başlatılamazsa frontend geri alır)
router.delete('/renew/:id', async (req, res, next) => {
  try {
    // Önce Payment olarak ara (yeni mimari)
    const payment = await prisma.payment.findUnique({ where: { id: req.params.id } });
    if (payment && payment.status === 'PENDING' && payment.paymentMethod === 'ONLINE_HALKBANK') {
      await prisma.payment.delete({ where: { id: payment.id } });
      return res.json({ success: true });
    }
    // Geriye dönük uyumluluk: eski yenileme Subscriber satırları (mimari öncesi)
    const sub = await prisma.subscriber.findUnique({ where: { id: req.params.id }, select: { status: true, notes: true } });
    if (sub && sub.status === 'APPROVED' && sub.notes?.includes('_renewal')) {
      await prisma.subscriber.delete({ where: { id: req.params.id } });
      return res.json({ success: true });
    }
    return res.status(404).json({ error: 'İptal edilebilecek kayıt bulunamadı' });
  } catch (err) { next(err); }
});

// Abonelik geçmişi (plaka ile tüm kayıtlar)
router.get('/history/:plateNumber', async (req, res, next) => {
  try {
    const plate = req.params.plateNumber.toUpperCase().replace(/\s/g, '');
    const history = await prisma.$queryRaw`
      SELECT s.id, s."plateNumber", s.status, s."startDate", s."endDate",
             s."createdAt", s."activatedAt", s.is_staff as "isStaff",
             t.name as "tariffName", t.price as "tariffPrice",
             b.name as "branchName"
      FROM subscribers s
      LEFT JOIN tariffs t ON s."tariffId" = t.id
      LEFT JOIN branches b ON s."branchId" = b.id
      WHERE UPPER(REPLACE(s."plateNumber", ' ', '')) = ${plate}
      ORDER BY s."createdAt" DESC
    `;
    res.json(history);
  } catch (err) { next(err); }
});

// Ödeme başlat — :id ya yeni abone (Subscriber.id) ya da yenileme Payment.id olabilir
router.post('/payment/initiate/:id', registrationLimiter, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { billing } = req.body || {};

    // Önce Payment olarak ara (yenileme akışı)
    const renewalPayment = await prisma.payment.findUnique({
      where: { id },
      select: { id: true, status: true, paymentMethod: true, subscriberId: true },
    });
    const isRenewal = !!(renewalPayment && renewalPayment.status === 'PENDING' && renewalPayment.paymentMethod === 'ONLINE_HALKBANK');
    const billingTargetSubscriberId = isRenewal ? renewalPayment.subscriberId : id;

    // Fatura bilgilerini ilgili subscriber'a yaz
    if (billing && billingTargetSubscriberId) {
      await prisma.subscriber.update({
        where: { id: billingTargetSubscriberId },
        data: {
          invoiceType: billing.type === 'KURUMSAL' ? 'KURUMSAL' : 'BIREYSEL',
          companyName: billing.companyName?.trim() || null,
          taxNo: billing.taxNo?.trim() || null,
          taxOffice: billing.taxOffice?.trim() || null,
          companyAddress: billing.type === 'KURUMSAL' ? billing.address?.trim() || null : null,
          billingAddress: billing.address?.trim() || null,
          billingCity: billing.city?.trim() || null,
          billingDistrict: billing.district?.trim() || null,
        },
      });
    }

    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL
      : `https://${req.get('host')}`;
    const okUrl   = `${baseUrl}/api/subscription-registration/payment/return`;
    const failUrl = `${baseUrl}/api/subscription-registration/payment/return`;
    const callbackUrl = `${baseUrl}/api/subscription-registration/payment/callback`;

    logger.info(`[Halkbank] Ödeme URL'leri: ok=${okUrl} fail=${failUrl} cb=${callbackUrl} ${isRenewal ? '(RENEWAL)' : '(NEW)'}`);

    const { initPayment } = require('../services/halkbank.service');
    const result = await initPayment(id, okUrl, failUrl, callbackUrl, { isRenewal });
    logger.info(`[Halkbank] Gateway: ${result.gatewayUrl} | formParams: ${Object.keys(result.formParams).join(',')}`);

    res.json(result);
  } catch (err) {
    logger.error(`[Ödeme] Başlatma hatası: ${err.message}`);
    res.status(400).json({ error: err.message });
  }
});

// Bankanın okUrl/failUrl'e tarayıcıdan POST ile gelmesi — SPA sayfasına
// query string ile 302 redirect ediyoruz. Hash kontrolü + DB işlemleri burada yapılır,
// çünkü banka server-to-server callback yerine tüm ödeme akışı browser post ile geliyor.
router.post('/payment/return', async (req, res) => {
  try {
    const { handleCallback } = require('../services/halkbank.service');
    const result = await handleCallback(req.body);

    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL
      : `https://${req.get('host')}`;

    const idParam = result.subscriberId ? `&id=${result.subscriberId}` : '';
    if (result.success) {
      return res.redirect(302, `${baseUrl}/abone-odeme-sonuc?status=success${idParam}`);
    }
    const reason = result.reason || req.body.ErrMsg || req.body.mdErrorMsg || 'Ödeme başarısız';
    return res.redirect(302, `${baseUrl}/abone-odeme-sonuc?status=failed&reason=${encodeURIComponent(reason)}${idParam}`);
  } catch (err) {
    logger.error(`[Halkbank Return] Hata: ${err.message}`);
    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL
      : `https://${req.get('host')}`;
    return res.redirect(302, `${baseUrl}/abone-odeme-sonuc?status=failed&reason=${encodeURIComponent(err.message)}`);
  }
});

// Halkbank 3D callback (server-to-server) — 200 OK döner, redirect YAPMAZ.
// Banka Java client'ı redirect'i başarısız sayıp tekrar deneyip SMS spam'ine yol açıyordu.
router.post('/payment/callback', async (req, res) => {
  try {
    const { handleCallback } = require('../services/halkbank.service');
    const result = await handleCallback(req.body);
    return res.status(200).json({ ok: true, success: result.success, subscriberId: result.subscriberId, duplicate: !!result.duplicate });
  } catch (err) {
    logger.error(`[Halkbank Callback] Hata: ${err.message}`);
    return res.status(200).json({ ok: false, error: err.message });
  }
});

// Ödeme durumu sorgula — :id ya Subscriber ya da yenileme Payment olabilir
router.get('/payment/status/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    // Önce Payment olarak ara (yenileme)
    const payment = await prisma.payment.findUnique({
      where: { id },
      include: { subscriber: { select: { id: true, plateNumber: true, status: true, startDate: true, endDate: true } } },
    });
    if (payment && payment.subscriber) {
      const onlineStatus = payment.status === 'COMPLETED' ? 'SUCCESS' : payment.status === 'FAILED' ? 'FAILED' : 'INIT';
      return res.json({
        id: payment.subscriber.id,
        paymentId: payment.id,
        plateNumber: payment.subscriber.plateNumber,
        status: payment.subscriber.status,
        onlinePaymentStatus: onlineStatus,
        paymentStatus: payment.status,
        startDate: payment.subscriber.startDate,
        endDate: payment.subscriber.endDate,
        isRenewal: true,
      });
    }
    // Yeni abone (eski mimari)
    const sub = await prisma.subscriber.findUnique({
      where: { id },
      select: { id: true, plateNumber: true, status: true, onlinePaymentStatus: true, startDate: true, endDate: true },
    });
    if (!sub) return res.status(404).json({ error: 'Bulunamadı' });
    res.json(sub);
  } catch (err) { next(err); }
});

module.exports = router;
