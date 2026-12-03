/**
 * ParkNet Mobile API — Musteri mobil uygulamasi icin endpoint'ler
 */

const router = require('express').Router();
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

// Rate limiting
const smsLimiter = rateLimit({ windowMs: 60 * 1000, max: 3, message: { error: 'Cok fazla istek, 1 dakika bekleyin' } });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: { error: 'Cok fazla deneme' } });

// Mobile JWT dogrulama
function mobileAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token gerekli' });
  }
  try {
    const decoded = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET);
    if (decoded.type !== 'mobile') return res.status(401).json({ error: 'Gecersiz token tipi' });
    req.mobileUser = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Gecersiz veya suresi dolmus token' });
  }
}

// ========== AUTH ==========

// SMS dogrulama kodu gonder
router.post('/auth/send-code', smsLimiter, async (req, res, next) => {
  try {
    let { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Telefon numarasi gerekli' });

    phone = phone.replace(/\D/g, '');
    if (phone.startsWith('0')) phone = phone.slice(1);
    if (phone.length !== 10) return res.status(400).json({ error: 'Gecerli bir telefon numarasi girin' });

    // Test modu: 5555555555 numarasi icin SMS gondermeden 123456 kodu kullan
    const isTestPhone = phone === '5555555555' || phone === '5334745056';
    const code = isTestPhone ? '123456' : Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 dakika

    // Eski kodlari gecersiz yap
    await prisma.smsVerification.updateMany({
      where: { phone, used: false },
      data: { used: true },
    });

    await prisma.smsVerification.create({
      data: { phone, code, expiresAt },
    });

    // SMS gonder (test numarasi haric)
    if (!isTestPhone) {
      try {
        const { SmsService } = require('../services/sms.service');
        await SmsService.send(phone, `ParkNet dogrulama kodunuz: ${code}`);
      } catch (smsErr) {
        logger.error(`[Mobile SMS] Gonderim hatasi: ${smsErr.message}`);
      }
    }

    logger.info(`[Mobile Auth] Kod gonderildi: ${phone.slice(0, 3)}***${phone.slice(-2)}${isTestPhone ? ' (TEST)' : ''}`);
    res.json({ success: true, message: 'Dogrulama kodu gonderildi' });
  } catch (err) { next(err); }
});

// Kodu dogrula ve giris yap
router.post('/auth/verify', authLimiter, async (req, res, next) => {
  try {
    let { phone, code } = req.body;
    if (!phone || !code) return res.status(400).json({ error: 'Telefon ve kod gerekli' });

    phone = phone.replace(/\D/g, '');
    if (phone.startsWith('0')) phone = phone.slice(1);

    const verification = await prisma.smsVerification.findFirst({
      where: { phone, code, used: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });

    if (!verification) {
      return res.status(400).json({ error: 'Gecersiz veya suresi dolmus kod' });
    }

    // Kodu kullanildi isaretle
    await prisma.smsVerification.update({
      where: { id: verification.id },
      data: { used: true },
    });

    // Kullanici bul veya olustur
    let user = await prisma.mobileUser.findUnique({ where: { phone } });
    if (!user) {
      user = await prisma.mobileUser.create({ data: { phone, plates: [] } });
    }

    // Abonelik kayıtlarındaki plakaları ve ismi otomatik eşleştir
    const subscribers = await prisma.subscriber.findMany({
      where: { phone: { in: [phone, `0${phone}`] } },
      select: { plateNumber: true, name: true },
      orderBy: { createdAt: 'desc' },
    });
    const subPlates = subscribers.map(s => s.plateNumber);
    const newPlates = subPlates.filter(p => !user.plates.includes(p));
    const mergedPlates = newPlates.length > 0 ? [...user.plates, ...newPlates] : undefined;
    const subName = subscribers.length > 0 ? subscribers[0].name : undefined;

    const updateData = { lastLoginAt: new Date() };
    if (mergedPlates) updateData.plates = mergedPlates;
    if (subName && !user.name) updateData.name = subName;

    await prisma.mobileUser.update({ where: { id: user.id }, data: updateData });
    if (mergedPlates) user.plates = mergedPlates;
    if (updateData.name) user.name = updateData.name;

    const token = jwt.sign(
      { id: user.id, phone: user.phone, type: 'mobile' },
      process.env.JWT_SECRET,
      { expiresIn: '90d' }
    );

    logger.info(`[Mobile Auth] Giris: ${phone.slice(0, 3)}***${phone.slice(-2)}`);
    res.json({ token, user: { id: user.id, phone: user.phone, name: user.name, plates: user.plates } });
  } catch (err) { next(err); }
});

// ========== PROFIL ==========

router.get('/profile', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id } });
    if (!user) return res.status(404).json({ error: 'Kullanici bulunamadi' });
    res.json({ id: user.id, phone: user.phone, name: user.name, plates: user.plates });
  } catch (err) { next(err); }
});

router.put('/profile', mobileAuth, async (req, res, next) => {
  try {
    const { name } = req.body;
    const user = await prisma.mobileUser.update({
      where: { id: req.mobileUser.id },
      data: { name: name?.trim() || undefined },
    });
    res.json({ id: user.id, phone: user.phone, name: user.name, plates: user.plates });
  } catch (err) { next(err); }
});

// ========== PLAKALAR ==========

router.get('/plates', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true, vehicleTypes: true } });
    const types = user?.vehicleTypes || {};
    res.json((user?.plates || []).map(p => ({ plateNumber: p, vehicleType: types[p] || 'BINEK' })));
  } catch (err) { next(err); }
});

router.post('/plates', mobileAuth, async (req, res, next) => {
  try {
    let { plateNumber, vehicleType } = req.body;
    if (!plateNumber) return res.status(400).json({ error: 'Plaka gerekli' });
    plateNumber = plateNumber.toUpperCase().replace(/\s/g, '');
    if (plateNumber.length < 6) return res.status(400).json({ error: 'Gecerli bir plaka girin' });
    if (!['BINEK', 'BUYUK'].includes(vehicleType)) vehicleType = 'BINEK';

    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id } });
    if (user.plates.includes(plateNumber)) return res.status(400).json({ error: 'Bu plaka zaten kayitli' });
    if (user.plates.length >= 5) return res.status(400).json({ error: 'En fazla 5 plaka ekleyebilirsiniz' });

    // Başka kullanıcıya ait plaka kontrolü
    const otherUser = await prisma.mobileUser.findFirst({
      where: { plates: { has: plateNumber }, id: { not: user.id } },
    });
    if (otherUser) return res.status(400).json({ error: 'Bu plaka başka bir hesapta kayıtlı' });

    const types = user.vehicleTypes || {};
    types[plateNumber] = vehicleType;
    await prisma.mobileUser.update({
      where: { id: req.mobileUser.id },
      data: { plates: { push: plateNumber }, vehicleTypes: types },
    });
    res.json({ success: true, plates: [...user.plates, plateNumber] });
  } catch (err) { next(err); }
});

router.delete('/plates/:plate', mobileAuth, async (req, res, next) => {
  try {
    const plate = decodeURIComponent(req.params.plate).toUpperCase().replace(/\s/g, '');
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id } });
    const newPlates = user.plates.filter(p => p !== plate);
    const types = user.vehicleTypes || {};
    delete types[plate];
    await prisma.mobileUser.update({
      where: { id: req.mobileUser.id },
      data: { plates: newPlates, vehicleTypes: types },
    });
    res.json({ success: true, plates: newPlates });
  } catch (err) { next(err); }
});

// ========== PARK DURUMU ==========

router.get('/parking/active', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true } });
    if (!user?.plates?.length) return res.json([]);

    const parked = await prisma.vehicleLog.findMany({
      where: {
        plateNumber: { in: user.plates },
        status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING'] },
      },
      include: {
        branch: { select: { id: true, name: true } },
        tariff: { select: { name: true, price: true, firstHourPrice: true, extraHourPrice: true } },
        subscriber: { select: { id: true } },
      },
      orderBy: { entryTime: 'desc' },
    });

    const result = [];
    for (const v of parked) {
      const exitOrNow = v.exitTime || new Date();
      const durationSec = Math.floor((new Date(exitOrNow).getTime() - new Date(v.entryTime).getTime()) / 1000);

      // Aktif abonelik kontrolü (girişte eşleşmemiş olsa bile)
      let isSubscriber = v.isSubscriber;
      if (!isSubscriber) {
        const cleanPlate = v.plateNumber.replace(/\s/g, '').toUpperCase();
        const activeSub = await prisma.$queryRawUnsafe(
          `SELECT id FROM subscribers WHERE UPPER(REPLACE("plateNumber", ' ', '')) = $1 AND "branchId"::text = $2 AND status = 'ACTIVE' AND "endDate" >= NOW() LIMIT 1`,
          cleanPlate, v.branch.id
        );
        if (activeSub.length > 0) isSubscriber = true;
      }

      let estimated = null;
      if (!isSubscriber) {
        try {
          const PricingService = require('../services/pricing.service');
          estimated = await PricingService.calculateAmount(v.tariff, v.entryTime, exitOrNow, v.vehicleType);
        } catch (e) {
          logger.error(`[Mobile Parking] Ucret hesaplama hatasi: ${e.message}`);
        }
      }

      result.push({
        id: v.id,
        plateNumber: v.plateNumber,
        branchName: v.branch.name,
        entryTime: v.entryTime,
        exitTime: v.exitTime,
        duration: durationSec,
        status: v.status,
        isSubscriber,
        estimatedAmount: isSubscriber ? 0 : estimated,
      });
    }

    res.json(result);
  } catch (err) { next(err); }
});

router.get('/parking/history', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true } });
    if (!user?.plates?.length) return res.json([]);

    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: user.plates }, status: 'EXITED' },
      include: {
        branch: { select: { name: true } },
        payment: { select: { amount: true, paymentMethod: true } },
      },
      orderBy: { exitTime: 'desc' },
      take: 50,
    });

    res.json(logs.map(l => ({
      id: l.id, plateNumber: l.plateNumber, branchName: l.branch.name,
      entryTime: l.entryTime, exitTime: l.exitTime, duration: l.duration,
      amount: l.payment?.amount || l.amount || 0,
      paymentMethod: l.payment?.paymentMethod,
    })));
  } catch (err) { next(err); }
});

// ========== SUBELER + DOLULUK ==========

router.get('/branches', async (req, res, next) => {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      select: { id: true, name: true, address: true, city: true, capacity: true, latitude: true, longitude: true },
      orderBy: { name: 'asc' },
    });

    const occupancy = await prisma.vehicleLog.groupBy({
      by: ['branchId'],
      where: { status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING'] } },
      _count: true,
    });
    const occMap = Object.fromEntries(occupancy.map(o => [o.branchId, o._count]));

    res.json(branches.map(b => ({
      ...b,
      occupied: occMap[b.id] || 0,
      available: Math.max(0, b.capacity - (occMap[b.id] || 0)),
    })));
  } catch (err) { next(err); }
});

// ========== ABONELiKLER ==========

router.get('/subscriptions', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true } });
    if (!user?.plates?.length) return res.json([]);

    const subs = await prisma.subscriber.findMany({
      where: { plateNumber: { in: user.plates } },
      include: {
        branch: { select: { name: true } },
        tariff: { select: { name: true, price: true, type: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const thirtyDays = new Date();
    thirtyDays.setDate(thirtyDays.getDate() + 30);

    res.json(subs.map(s => ({
      id: s.id, plateNumber: s.plateNumber, status: s.status,
      branchName: s.branch.name, tariffName: s.tariff.name,
      tariffPrice: Number(s.tariff.price),
      startDate: s.startDate, endDate: s.endDate,
      canRenew: s.status === 'ACTIVE' && new Date(s.endDate) <= thirtyDays,
      canPay: s.status === 'APPROVED' && s.onlinePaymentStatus !== 'SUCCESS',
    })));
  } catch (err) { next(err); }
});

router.post('/subscriptions/:id/pay', mobileAuth, async (req, res, next) => {
  try {
    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL
      : `${req.protocol}://${req.get('host')}`;
    const okUrl = `${baseUrl}/abone-odeme-sonuc?status=success`;
    const failUrl = `${baseUrl}/abone-odeme-sonuc?status=failed`;
    const callbackUrl = `${baseUrl}/api/subscription-registration/payment/callback`;

    const { initPayment } = require('../services/halkbank.service');
    const result = await initPayment(req.params.id, okUrl, failUrl, callbackUrl);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ========== PARK UCRET ODEME ==========

// Park ücretini online öde (PAYMENT_PENDING araç için)
router.post('/parking/pay/:vehicleLogId', mobileAuth, async (req, res, next) => {
  try {
    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL
      : `${req.protocol}://${req.get('host')}`;
    const okUrl = `${baseUrl}/abone-odeme-sonuc?status=success&type=parking`;
    const failUrl = `${baseUrl}/abone-odeme-sonuc?status=failed&type=parking`;
    const callbackUrl = `${baseUrl}/api/mobile/parking-payment/callback`;

    const { initParkingPayment } = require('../services/halkbank.service');
    const result = await initParkingPayment(req.params.vehicleLogId, okUrl, failUrl, callbackUrl);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Halkbank park ödeme callback
router.post('/parking-payment/callback', async (req, res) => {
  try {
    const { handleParkingCallback } = require('../services/halkbank.service');
    const result = await handleParkingCallback(req.body);
    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL : '';
    if (result.success) {
      res.redirect(`${baseUrl}/abone-odeme-sonuc?status=success&type=parking`);
    } else {
      res.redirect(`${baseUrl}/abone-odeme-sonuc?status=failed&type=parking&reason=${encodeURIComponent(result.reason || '')}`);
    }
  } catch (err) {
    logger.error(`[Mobile Park Payment] Callback hatası: ${err.message}`);
    const baseUrl = process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL : '';
    res.redirect(`${baseUrl}/abone-odeme-sonuc?status=failed&type=parking&reason=${encodeURIComponent(err.message)}`);
  }
});

// ========== BORCLARIM ==========

router.get('/debts', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true } });
    if (!user?.plates?.length) return res.json([]);

    // Ödeme bekleyen araçlar (PAYMENT_PENDING, EXITING)
    const pendingVehicles = await prisma.vehicleLog.findMany({
      where: {
        plateNumber: { in: user.plates },
        status: { in: ['PAYMENT_PENDING', 'EXITING'] },
      },
      include: {
        branch: { select: { name: true } },
      },
      orderBy: { entryTime: 'desc' },
    });

    // Çıkmış ama ödenmemiş (EXITED + payment yok + amount > 0)
    const unpaidExited = await prisma.vehicleLog.findMany({
      where: {
        plateNumber: { in: user.plates },
        status: 'EXITED',
        amount: { gt: 0 },
        payment: { is: null },
        isSubscriber: false,
      },
      include: {
        branch: { select: { name: true } },
      },
      orderBy: { exitTime: 'desc' },
      take: 50,
    });

    const PricingService = require('../services/pricing.service');

    const debts = [];

    for (const v of pendingVehicles) {
      let amount = Number(v.amount) || 0;
      if (amount <= 0) {
        try {
          amount = await PricingService.calculateAmount(null, v.entryTime, new Date(), v.vehicleType);
        } catch {}
      }
      if (amount > 0) {
        const exitOrNow = v.exitTime || new Date();
        debts.push({
          id: v.id,
          type: 'PENDING',
          plateNumber: v.plateNumber,
          branchName: v.branch.name,
          entryTime: v.entryTime,
          exitTime: v.exitTime,
          duration: Math.floor((new Date(exitOrNow).getTime() - new Date(v.entryTime).getTime()) / 1000),
          amount,
          canPay: true,
        });
      }
    }

    for (const v of unpaidExited) {
      const durSec = v.exitTime && v.entryTime
        ? Math.floor((new Date(v.exitTime).getTime() - new Date(v.entryTime).getTime()) / 1000)
        : (v.duration || 0) * 60;
      debts.push({
        id: v.id,
        type: 'UNPAID',
        plateNumber: v.plateNumber,
        branchName: v.branch.name,
        entryTime: v.entryTime,
        exitTime: v.exitTime,
        duration: durSec,
        amount: Number(v.amount),
        canPay: true,
      });
    }

    res.json(debts);
  } catch (err) { next(err); }
});

// ========== ODEMELER ==========

router.get('/payments', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true } });
    if (!user?.plates?.length) return res.json([]);

    const payments = await prisma.payment.findMany({
      where: {
        status: 'COMPLETED',
        vehicleLog: { plateNumber: { in: user.plates } },
      },
      include: {
        branch: { select: { name: true } },
        vehicleLog: { select: { plateNumber: true, duration: true } },
      },
      orderBy: { paidAt: 'desc' },
      take: 50,
    });

    res.json(payments.map(p => ({
      id: p.id, amount: p.amount, paymentMethod: p.paymentMethod,
      paidAt: p.paidAt, branchName: p.branch.name,
      plateNumber: p.vehicleLog?.plateNumber, duration: p.vehicleLog?.duration,
    })));
  } catch (err) { next(err); }
});

// ========== FATURALAR ==========

router.get('/invoices', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id }, select: { plates: true } });
    if (!user?.plates?.length) return res.json([]);

    const invoices = await prisma.invoice.findMany({
      where: {
        status: { not: 'CANCELLED' },
        plateNumber: { in: user.plates },
      },
      select: {
        id: true, invoiceNumber: true, totalAmount: true, plateNumber: true,
        status: true, createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.json(invoices);
  } catch (err) { next(err); }
});

router.get('/invoices/:id', mobileAuth, async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      include: { branch: { select: { name: true } } },
    });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadi' });
    res.json(invoice);
  } catch (err) { next(err); }
});

// ========== PUSH TOKEN ==========

router.post('/push-token', mobileAuth, async (req, res, next) => {
  try {
    const { token } = req.body;
    await prisma.mobileUser.update({
      where: { id: req.mobileUser.id },
      data: { pushToken: token || null },
    });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// ========== YARDIMCI ==========

function estimateAmount(tariff, durationMin) {
  if (!tariff) return 0;
  const hours = Math.max(1, Math.ceil(durationMin / 60));
  if (tariff.firstHourPrice) {
    const first = Number(tariff.firstHourPrice);
    const extra = Number(tariff.extraHourPrice || tariff.firstHourPrice);
    return first + Math.max(0, hours - 1) * extra;
  }
  return hours * Number(tariff.price);
}

// ========== QR KOD ==========
const { QRService } = require('../services/qr.service');

// Giriş QR kodu oluştur
router.get('/qr/entry/:branchId', mobileAuth, async (req, res, next) => {
  try {
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id } });
    if (!user?.plates?.length) return res.status(400).json({ error: 'Önce plaka ekleyin' });
    const plate = req.query.plate || user.plates[0];
    if (!user.plates.includes(plate)) return res.status(403).json({ error: 'Bu plaka size ait değil' });
    const result = await QRService.generateEntryQR(user.id, plate, req.params.branchId);
    res.json(result);
  } catch (err) { next(err); }
});

// Çıkış QR kodu oluştur
router.get('/qr/exit/:vehicleLogId', mobileAuth, async (req, res, next) => {
  try {
    const log = await prisma.vehicleLog.findUnique({ where: { id: req.params.vehicleLogId } });
    if (!log) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    const user = await prisma.mobileUser.findUnique({ where: { id: req.mobileUser.id } });
    if (!user?.plates?.includes(log.plateNumber)) return res.status(403).json({ error: 'Bu araç size ait değil' });
    const result = await QRService.generateExitQR(user.id, log.plateNumber, log.id);
    res.json(result);
  } catch (err) { next(err); }
});

// QR kodu doğrula (kamera/tarayıcı cihaz tarafından çağrılır)
router.post('/qr/verify', async (req, res, next) => {
  try {
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Token gerekli' });
    const decoded = QRService.verifyQR(token);
    res.json({ valid: true, ...decoded });
  } catch (err) {
    res.status(400).json({ valid: false, error: err.message });
  }
});

module.exports = router;
