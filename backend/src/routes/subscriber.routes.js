const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch } = require('../middleware/auth');
const { HikvisionISAPI } = require('../services/hikvision.service');
const { sendSms } = require('../services/sms.service');
const logger = require('../config/logger');

router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, status, search, includeCancelled } = req.query;
    const where = {};
    if (branchId) where.branchId = branchId;
    if (status) {
      where.status = status;
    } else if (includeCancelled !== 'true') {
      // Varsayılan: iptal edilmiş aboneleri listede gösterme (geçmiş kayıt, audit için DB'de tutulur)
      where.status = { not: 'CANCELLED' };
    }
    if (search) {
      where.OR = [
        { plateNumber: { contains: search.replace(/\s/g, ''), mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
      ];
    }

    const subscribers = await prisma.subscriber.findMany({
      where,
      include: {
        branch: { select: { name: true } },
        tariff: { select: { name: true, price: true, type: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json(subscribers);
  } catch (err) { next(err); }
});

router.post('/', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE'), enforceBranch, async (req, res, next) => {
  try {
    const { plateNumber, name, phone, email, tcNo, branchId, tariffId, startDate, endDate, autoRenew } = req.body;

    if (!plateNumber || !name || !branchId || !tariffId) {
      return res.status(400).json({ error: 'Plaka, ad, şube ve tarife gerekli' });
    }

    const subscriber = await prisma.subscriber.create({
      data: {
        plateNumber: plateNumber.toUpperCase().replace(/\s/g, ''),
        name, phone, email, tcNo, branchId, tariffId,
        startDate: new Date(startDate || Date.now()),
        endDate: new Date(endDate),
        autoRenew: autoRenew || false,
        status: 'ACTIVE',
      },
      include: { branch: { select: { name: true } }, tariff: true },
    });

    // Şubeye ait kameralara whitelist olarak ekle
    const cameras = await prisma.camera.findMany({
      where: { branchId, isActive: true },
    });
    for (const camera of cameras) {
      try {
        const isapi = new HikvisionISAPI(camera);
        await isapi.addToWhitelist(plateNumber, name);
      } catch (err) {
        logger.warn(`Whitelist ekleme başarısız (${camera.ipAddress}): ${err.message}`);
      }
    }

    res.status(201).json(subscriber);
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, enforceBranch, async (req, res, next) => {
  try {
    // Operatör kendi şubesindeki aboneyi mi düzenliyor kontrol et
    if (req.user.role !== 'ADMIN' && req.user.branchId) {
      const existing = await prisma.subscriber.findUnique({ where: { id: req.params.id }, select: { branchId: true } });
      if (!existing || existing.branchId !== req.user.branchId) {
        return res.status(403).json({ error: 'Bu aboneyi düzenleme yetkiniz yok' });
      }
    }
    const data = { ...req.body };

    // Plaka normalize — boşluksuz + büyük harf
    if (data.plateNumber) {
      data.plateNumber = String(data.plateNumber).toUpperCase().replace(/\s/g, '');
    }

    // Bitiş tarihi güncelleniyorsa statüyü kontrol et
    if (data.endDate) {
      const newEndDate = new Date(data.endDate);
      if (newEndDate < new Date()) {
        data.status = 'EXPIRED';
      } else {
        // Süresi dolmuş bir abone bitiş tarihi ileri alınıyorsa aktifleştir
        const current = await prisma.subscriber.findUnique({ where: { id: req.params.id }, select: { status: true } });
        if (current?.status === 'EXPIRED') {
          data.status = 'ACTIVE';
        }
      }
    }

    const subscriber = await prisma.subscriber.update({
      where: { id: req.params.id },
      data,
      include: { branch: { select: { name: true } }, tariff: true },
    });
    res.json(subscriber);
  } catch (err) { next(err); }
});

router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE'), async (req, res, next) => {
  try {
    const subscriber = await prisma.subscriber.findUnique({ where: { id: req.params.id } });
    if (!subscriber) return res.status(404).json({ error: 'Abone bulunamadı' });

    // Operatör kendi şubesindeki aboneyi mi siliyor kontrol et
    if (req.user.role !== 'ADMIN' && req.user.branchId && subscriber.branchId !== req.user.branchId) {
      return res.status(403).json({ error: 'Bu aboneyi silme yetkiniz yok' });
    }

    await prisma.subscriber.update({ where: { id: req.params.id }, data: { status: 'CANCELLED' } });

    // Kamera whitelist'ten kaldır
    const cameras = await prisma.camera.findMany({
      where: { branchId: subscriber.branchId, isActive: true },
    });
    for (const camera of cameras) {
      try {
        const isapi = new HikvisionISAPI(camera);
        await isapi.removeFromWhitelist(subscriber.plateNumber);
      } catch (err) {
        logger.warn(`Whitelist silme başarısız: ${err.message}`);
      }
    }

    res.json({ message: 'Abonelik iptal edildi' });
  } catch (err) { next(err); }
});

// Bekleyen aboneliği aktifleştir (fiş numarası ile)
router.post('/:id/activate', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE'), async (req, res, next) => {
  try {
    const { receiptNumber, isStaff } = req.body;
    if (!receiptNumber) {
      return res.status(400).json({ error: 'Fiş numarası zorunludur' });
    }

    const subscriber = await prisma.subscriber.findUnique({
      where: { id: req.params.id },
      include: { tariff: true, branch: true },
    });
    if (!subscriber) return res.status(404).json({ error: 'Abone bulunamadı' });
    if (subscriber.status !== 'PENDING') {
      return res.status(400).json({ error: 'Sadece bekleyen başvurular aktifleştirilebilir' });
    }

    // Fiş numarası daha önce kullanılmış mı?
    const existingReceipt = await prisma.subscriber.findFirst({
      where: { receiptNumber, id: { not: subscriber.id } },
    });
    if (existingReceipt) {
      return res.status(400).json({ error: 'Bu fiş numarası zaten kullanılmış' });
    }

    // Kapasite kontrolü (aktivasyon anında da kontrol)
    if (subscriber.branch.subscriberCapacity) {
      const activeCount = await prisma.subscriber.count({
        where: { branchId: subscriber.branchId, status: 'ACTIVE' },
      });
      if (activeCount >= subscriber.branch.subscriberCapacity) {
        return res.status(400).json({ error: 'Bu şubenin abone kapasitesi dolmuştur' });
      }
    }

    // Tarife tipine göre bitiş tarihi hesapla
    const startDate = new Date();
    const endDate = new Date();
    if (subscriber.tariff.type === 'YEARLY') {
      endDate.setFullYear(endDate.getFullYear() + 1);
    } else {
      endDate.setMonth(endDate.getMonth() + 1);
    }

    const updated = await prisma.subscriber.update({
      where: { id: req.params.id },
      data: {
        status: 'ACTIVE',
        receiptNumber,
        isStaff: isStaff || false,
        startDate,
        endDate,
        activatedAt: new Date(),
        activatedBy: req.user.id,
      },
      include: { branch: { select: { name: true } }, tariff: true },
    });

    // Kamera whitelist'e ekle
    const cameras = await prisma.camera.findMany({
      where: { branchId: subscriber.branchId, isActive: true },
    });
    for (const camera of cameras) {
      try {
        const isapi = new HikvisionISAPI(camera);
        await isapi.addToWhitelist(subscriber.plateNumber, subscriber.name);
      } catch (err) {
        logger.warn(`Whitelist ekleme başarısız (${camera.ipAddress}): ${err.message}`);
      }
    }

    logger.info(`[Abone] Aktifleştirildi: ${subscriber.plateNumber} - Fiş: ${receiptNumber} - Operatör: ${req.user.name}`);
    res.json(updated);
  } catch (err) { next(err); }
});

// Admin: Bekleyen başvuruyu onayla (PENDING → APPROVED, online ödeme bekliyor)
router.post('/:id/approve', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const subscriber = await prisma.subscriber.findUnique({ where: { id: req.params.id } });
    if (!subscriber) return res.status(404).json({ error: 'Abone bulunamadı' });
    if (subscriber.status !== 'PENDING') {
      return res.status(400).json({ error: 'Sadece PENDING durumundaki başvurular onaylanabilir' });
    }

    const updated = await prisma.subscriber.update({
      where: { id: req.params.id },
      data: { status: 'APPROVED', approvedAt: new Date(), approvedBy: req.user.id },
      include: { branch: { select: { name: true } }, tariff: true },
    });

    logger.info(`[Abone] Başvuru onaylandı: ${subscriber.plateNumber} — Admin: ${req.user.name}`);

    // SMS gönder
    if (subscriber.phone) {
      const frontendUrl = (process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*') ? process.env.FRONTEND_URL : 'https://otopark.ertansa.com.tr';
      const paymentLink = `${frontendUrl}/abone-kayit`;
      const smsMessage = `Sayın ${updated.name}, ${updated.branch.name} otoparkı için abone başvurunuz onaylanmıştır. Aboneliğinizi başlatmak için aşağıdaki bağlantıdan ödemenizi yapabilirsiniz: ${paymentLink}`;
      sendSms(subscriber.phone, smsMessage).catch(() => {});
    }

    res.json(updated);
  } catch (err) { next(err); }
});

// Admin: Onayı geri al (APPROVED → PENDING)
router.post('/:id/unapprove', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const subscriber = await prisma.subscriber.findUnique({ where: { id: req.params.id } });
    if (!subscriber) return res.status(404).json({ error: 'Abone bulunamadı' });
    if (subscriber.status !== 'APPROVED') {
      return res.status(400).json({ error: 'Sadece APPROVED durumundaki başvurular geri alınabilir' });
    }
    if (subscriber.onlinePaymentStatus === 'SUCCESS') {
      return res.status(400).json({ error: 'Ödeme tamamlanmış başvurunun onayı geri alınamaz' });
    }

    const updated = await prisma.subscriber.update({
      where: { id: req.params.id },
      data: { status: 'PENDING', approvedAt: null, approvedBy: null, iyzicoToken: null, iyzicoConversationId: null, onlinePaymentStatus: null },
    });

    res.json(updated);
  } catch (err) { next(err); }
});

router.post('/:id/renew', authenticate, async (req, res, next) => {
  try {
    const subscriber = await prisma.subscriber.findUnique({
      where: { id: req.params.id },
      include: { tariff: true },
    });
    if (!subscriber) return res.status(404).json({ error: 'Abone bulunamadı' });

    if (req.user.role !== 'ADMIN' && req.user.branchId && subscriber.branchId !== req.user.branchId) {
      return res.status(403).json({ error: 'Bu aboneyi yenileme yetkiniz yok' });
    }

    const months = Math.min(Math.max(parseInt(req.body?.months) || 1, 1), 24);
    const newEnd = new Date(subscriber.endDate > new Date() ? subscriber.endDate : new Date());
    newEnd.setMonth(newEnd.getMonth() + months);

    const updated = await prisma.subscriber.update({
      where: { id: req.params.id },
      data: { endDate: newEnd, status: 'ACTIVE' },
    });

    res.json(updated);
  } catch (err) { next(err); }
});

// ========== NFC VALİDATÖR İLE ABONELİK ÖDEMESİ ==========
// Operatör vezneden aboneyi kabul eder → müşteri kapıdaki validatöre kart okutur → tek çekim
// Hem yeni abone hem yenileme için kullanılır
router.post('/pay-with-validator', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE'), async (req, res, next) => {
  try {
    const { subscriberId, newSubscriber, gateId, months, amount, isStaff, timeout } = req.body;

    if (!gateId) return res.status(400).json({ error: 'Kapı (validatör) seçimi zorunludur' });
    if (!months || months < 1) return res.status(400).json({ error: 'Geçerli bir süre seçin' });

    // Gate + bridgeUrl
    const gate = await prisma.gate.findUnique({ where: { id: gateId } });
    if (!gate) return res.status(404).json({ error: 'Kapı bulunamadı' });
    if (!gate.serialBridgeUrl) return res.status(400).json({ error: 'Bu kapıda validatör tanımlı değil' });
    if (!gate.isActive) return res.status(400).json({ error: 'Kapı aktif değil' });

    let subscriber;
    let isNew = false;

    // Mevcut abone yenileme
    if (subscriberId) {
      subscriber = await prisma.subscriber.findUnique({
        where: { id: subscriberId },
        include: { tariff: true, branch: true },
      });
      if (!subscriber) return res.status(404).json({ error: 'Abone bulunamadı' });
      if (req.user.role !== 'ADMIN' && req.user.branchId && subscriber.branchId !== req.user.branchId) {
        return res.status(403).json({ error: 'Bu abonenin ödemesini alma yetkiniz yok' });
      }
    }
    // Yeni abone oluştur (PENDING → ödeme başarılı olunca ACTIVE)
    else if (newSubscriber) {
      const { plateNumber, name, phone, email, tcNo, branchId, tariffId, vehicleType, invoiceType, companyName, taxNo, taxOffice, companyAddress } = newSubscriber;
      if (!plateNumber || !name || !branchId || !tariffId) {
        return res.status(400).json({ error: 'Plaka, ad, şube ve tarife zorunlu' });
      }
      if (gate.branchId !== branchId) {
        return res.status(400).json({ error: 'Seçilen kapı bu şubeye ait değil' });
      }
      isNew = true;
      subscriber = await prisma.subscriber.create({
        data: {
          plateNumber: plateNumber.toUpperCase().replace(/\s/g, ''),
          name, phone, email, tcNo,
          branchId, tariffId,
          vehicleType: vehicleType || 'BINEK',
          invoiceType: invoiceType || 'BIREYSEL',
          companyName, taxNo, taxOffice, companyAddress,
          isStaff: !!isStaff,
          status: 'PENDING',
          startDate: new Date(),
          endDate: new Date(),
        },
        include: { tariff: true, branch: true },
      });
    } else {
      return res.status(400).json({ error: 'subscriberId veya newSubscriber gerekli' });
    }

    // Gate ile şube uyumlu mu?
    if (gate.branchId !== subscriber.branchId) {
      if (isNew) await prisma.subscriber.delete({ where: { id: subscriber.id } }).catch(() => {});
      return res.status(400).json({ error: 'Kapı seçilen abonenin şubesinde değil' });
    }

    // Tutar: gönderildiyse al, yoksa tariff × months × (personel ise 0.75)
    const monthlyPrice = Number(subscriber.tariff?.price || 0) * (isStaff || subscriber.isStaff ? 0.75 : 1);
    const computedAmount = Math.round(monthlyPrice * months);
    const finalAmount = Number(amount) || computedAmount;
    if (finalAmount <= 0) {
      if (isNew) await prisma.subscriber.delete({ where: { id: subscriber.id } }).catch(() => {});
      return res.status(400).json({ error: 'Ödenecek tutar hesaplanamadı' });
    }

    // PENDING Payment kaydı oluştur — sonuç geldiğinde güncellenecek
    const payment = await prisma.payment.create({
      data: {
        branchId: subscriber.branchId,
        subscriberId: subscriber.id,
        amount: finalAmount,
        paymentMethod: 'KENTKART',
        status: 'PENDING',
        description: isNew ? `Yeni abonelik (${months} ay)` : `Abonelik yenileme (${months} ay)`,
      },
    });

    // Validatörden çek (60sn default timeout)
    const SerialBridgeClient = require('../services/serial-bridge-client.service');
    const debitTimeout = Math.min(Math.max(parseInt(timeout) || 60000, 10000), 180000);

    logger.info(`[Abone Ödeme] ${subscriber.plateNumber} → ${gate.name} (${gate.serialBridgeUrl}) — ₺${finalAmount}`);

    let debitResult;
    try {
      debitResult = await SerialBridgeClient.debit(gate.serialBridgeUrl, finalAmount, debitTimeout);
    } catch (err) {
      debitResult = { success: false, error: err.message };
    }

    if (!debitResult.success) {
      // Payment FAILED
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', description: `${payment.description} — Hata: ${debitResult.error || 'Bilinmeyen'}` },
      });
      // Yeni abone ise kaydı sil (başarısız ödeme için boş kayıt kalmasın)
      if (isNew) await prisma.subscriber.delete({ where: { id: subscriber.id } }).catch(() => {});
      logger.warn(`[Abone Ödeme] Başarısız: ${subscriber.plateNumber} — ${debitResult.error}`);
      return res.status(400).json({ error: debitResult.error || 'Ödeme başarısız', payment: { id: payment.id, status: 'FAILED' } });
    }

    // Başarılı → abone aktifleştir, endDate uzat, payment tamamla
    const base = !isNew && subscriber.endDate && new Date(subscriber.endDate) > new Date()
      ? new Date(subscriber.endDate)
      : new Date();
    const newEndDate = new Date(base);
    newEndDate.setMonth(newEndDate.getMonth() + months);

    const [updatedSub, updatedPayment] = await Promise.all([
      prisma.subscriber.update({
        where: { id: subscriber.id },
        data: {
          status: 'ACTIVE',
          startDate: isNew ? new Date() : (subscriber.startDate || new Date()),
          endDate: newEndDate,
          isStaff: isStaff !== undefined ? !!isStaff : subscriber.isStaff,
          activatedAt: isNew ? new Date() : (subscriber.activatedAt || new Date()),
          activatedBy: isNew ? req.user.id : (subscriber.activatedBy || req.user.id),
        },
        include: { tariff: true, branch: { select: { name: true } } },
      }),
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'COMPLETED',
          paidAt: new Date(),
          transactionId: debitResult.data?.transactionId || debitResult.data?.RefNumber || null,
          providerData: debitResult.data || null,
        },
      }),
    ]);

    // Kameralara whitelist (fire-and-forget)
    (async () => {
      try {
        const cameras = await prisma.camera.findMany({ where: { branchId: subscriber.branchId, isActive: true } });
        for (const cam of cameras) {
          try {
            const isapi = new HikvisionISAPI(cam);
            await isapi.addToWhitelist(subscriber.plateNumber, subscriber.name);
          } catch (e) { logger.warn(`Whitelist ekleme başarısız (${cam.ipAddress}): ${e.message}`); }
        }
      } catch (_) {}
    })();

    // Bilgilendirme SMS (fire-and-forget)
    if (subscriber.phone) {
      const msg = `Sayin ${subscriber.name}, ${subscriber.plateNumber} plakali aracinizin aboneligi ${newEndDate.toLocaleDateString('tr-TR')} tarihine kadar aktifletirilmistir. ParkNet.`;
      sendSms(subscriber.phone, msg).catch(() => {});
    }

    logger.info(`[Abone Ödeme] Başarılı: ${subscriber.plateNumber} — ₺${finalAmount} — ${months} ay — ${isNew ? 'yeni' : 'yenileme'}`);

    res.json({
      success: true,
      subscriber: updatedSub,
      payment: updatedPayment,
      newEndDate,
    });
  } catch (err) {
    logger.error(`[Abone Ödeme] Hata: ${err.message}`);
    next(err);
  }
});

router.get('/expiring', authenticate, async (req, res, next) => {
  try {
    const daysAhead = parseInt(req.query.days) || 7;
    const future = new Date();
    future.setDate(future.getDate() + daysAhead);

    const subscribers = await prisma.subscriber.findMany({
      where: { status: 'ACTIVE', endDate: { gte: new Date(), lte: future } },
      include: { branch: { select: { name: true } }, tariff: { select: { name: true } } },
      orderBy: { endDate: 'asc' },
    });
    res.json(subscribers);
  } catch (err) { next(err); }
});

// Abone faturaları
router.get('/:id/invoices', authenticate, async (req, res, next) => {
  try {
    const payments = await prisma.payment.findMany({
      where: { subscriberId: req.params.id },
      include: {
        branch: { select: { name: true } },
        invoice: {
          select: {
            id: true, invoiceNumber: true, status: true, totalAmount: true,
            pdfUrl: true, errorMessage: true, createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json(payments);
  } catch (err) { next(err); }
});

// Toplu abone import (CSV/Excel)
const multer = require('multer');
const ExcelJS = require('exceljs');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.post('/bulk-import', authenticate, authorize('ADMIN', 'MANAGER'), upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya gerekli' });
    const { branchId, tariffId } = req.body;
    if (!branchId || !tariffId) return res.status(400).json({ error: 'branchId ve tariffId gerekli' });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'Excel dosyasında sayfa bulunamadı' });

    const rows = [];
    ws.eachRow((row, idx) => {
      if (idx === 1) return; // Header satırı atla
      const startVal = row.getCell(5).value;
      const endVal = row.getCell(6).value;
      rows.push({
        plateNumber: String(row.getCell(1).value || '').toUpperCase().replace(/\s/g, ''),
        name: String(row.getCell(2).value || '').trim(),
        phone: String(row.getCell(3).value || '').trim(),
        email: String(row.getCell(4).value || '').trim() || null,
        startDate: startVal instanceof Date ? startVal : (startVal ? new Date(startVal) : null),
        endDate: endVal instanceof Date ? endVal : (endVal ? new Date(endVal) : null),
      });
    });

    let imported = 0, skipped = 0;
    const errors = [];

    for (const [i, row] of rows.entries()) {
      if (!row.plateNumber || row.plateNumber.length < 5 || !row.name) {
        errors.push({ row: i + 2, message: 'Plaka veya isim eksik' });
        skipped++;
        continue;
      }
      if (!row.startDate || !row.endDate || isNaN(row.startDate.getTime()) || isNaN(row.endDate.getTime())) {
        errors.push({ row: i + 2, message: `Başlangıç/bitiş tarihi eksik veya hatalı (${row.plateNumber})` });
        skipped++;
        continue;
      }
      const existing = await prisma.subscriber.findFirst({
        where: { plateNumber: row.plateNumber, branchId, status: { in: ['ACTIVE', 'PENDING'] } },
      });
      if (existing) { skipped++; continue; }

      await prisma.subscriber.create({
        data: {
          plateNumber: row.plateNumber, name: row.name, phone: row.phone || '',
          email: row.email, branchId, tariffId,
          status: 'ACTIVE', startDate: row.startDate, endDate: row.endDate,
        },
      });
      imported++;
    }

    res.json({ success: true, imported, skipped, errors, total: rows.length });
  } catch (err) { next(err); }
});

module.exports = router;
