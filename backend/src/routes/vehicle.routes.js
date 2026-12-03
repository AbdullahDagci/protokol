const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch } = require('../middleware/auth');
const PricingService = require('../services/pricing.service');
const { SystemLogService } = require('../services/systemLog.service');
const { HikvisionISAPI } = require('../services/hikvision.service');
const logger = require('../config/logger');
const { PaymentService } = require('../services/payment.service');

// Aktif (park halinde) araçlar
router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, search } = req.query;
    const where = { status: 'PARKED' };
    if (branchId) where.branchId = branchId;
    if (search) where.plateNumber = { equals: search.replace(/\s/g, ''), mode: 'insensitive' };

    const vehicles = await prisma.vehicleLog.findMany({
      where,
      include: {
        branch: { select: { name: true } },
        subscriber: { select: { name: true, phone: true } },
        tariff: { select: { name: true, price: true } },
      },
      orderBy: { entryTime: 'desc' },
    });
    res.json(vehicles);
  } catch (err) { next(err); }
});

// Giriş/çıkış geçmişi
router.get('/logs', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, date, sinceHours, limit = 50, offset = 0 } = req.query;
    const where = {};
    if (branchId) where.branchId = branchId;
    if (date) {
      const d = new Date(date);
      const nextD = new Date(d);
      nextD.setDate(nextD.getDate() + 1);
      where.entryTime = { gte: d, lt: nextD };
    } else if (sinceHours) {
      // Son N saat — ANPR ekranı için (entryTime VEYA exitTime N saat içinde)
      const since = new Date(Date.now() - parseInt(sinceHours) * 60 * 60 * 1000);
      where.OR = [
        { entryTime: { gte: since } },
        { exitTime: { gte: since } },
        { status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } }, // aktif olanlar dahil (kaç saat önce girmiş olursa olsun)
      ];
    }

    const [logs, total] = await Promise.all([
      prisma.vehicleLog.findMany({
        where,
        include: {
          branch: { select: { name: true } },
          subscriber: { select: { name: true } },
          tariff: { select: { name: true } },
          payment: { select: { id: true, paymentMethod: true, amount: true, status: true } },
        },
        orderBy: { entryTime: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.vehicleLog.count({ where }),
    ]);

    // Ücretsiz plaka eşleşmelerini topluca getir — plateNumber'a göre, branchId eşleşen veya global (null)
    const uniquePlates = [...new Set(logs.map(l => l.plateNumber))];
    const uniqueBranches = [...new Set(logs.map(l => l.branchId))];
    const freePlates = uniquePlates.length ? await prisma.freePlate.findMany({
      where: {
        isActive: true,
        plateNumber: { in: uniquePlates },
        OR: [{ branchId: null }, { branchId: { in: uniqueBranches } }],
      },
      select: { branchId: true, plateNumber: true, name: true, description: true, reason: true, type: true, exemptionType: { select: { label: true, freeMinutes: true } } },
    }) : [];
    // Önce branch-spesifik eşleşmeyi tercih et, yoksa global
    const fpMap = new Map();
    for (const fp of freePlates) {
      const specificKey = `${fp.branchId || ''}::${fp.plateNumber}`;
      const globalKey = `__global__::${fp.plateNumber}`;
      fpMap.set(fp.branchId ? specificKey : globalKey, fp);
    }
    const enriched = logs.map(l => {
      const specific = fpMap.get(`${l.branchId}::${l.plateNumber}`);
      const global = fpMap.get(`__global__::${l.plateNumber}`);
      return { ...l, freePlate: specific || global || null };
    });

    res.json({ logs: enriched, total });
  } catch (err) { next(err); }
});

// ===== GEÇİŞ RAPORU (tarih aralığı + Excel export) =====
// Sube izolasyonu: enforceBranch non-admin kullaniciyi kendi subesine sabitler,
// ADMIN ise istekteki branchId'yi (bos ise tum subeler) kullanir.

const VEHICLE_STATUS_TR = {
  PARKED: 'Parkta', EXITED: 'Çıktı', CANCELLED: 'İptal',
  EXITING: 'Çıkıyor', PAYMENT_PENDING: 'Ödeme Bekliyor', ENTRY_PENDING: 'Giriş Bekliyor',
};

function buildReportWhere({ branchId, startDate, endDate, plate }) {
  const where = {};
  const range = {};
  if (startDate) range.gte = new Date(startDate);
  if (endDate) { const e = new Date(endDate); e.setDate(e.getDate() + 1); range.lt = e; } // bitiş günü dahil
  if (range.gte || range.lt) where.entryTime = range;
  if (branchId) where.branchId = branchId;
  if (plate && plate.trim()) where.plateNumber = { contains: plate.replace(/\s/g, ''), mode: 'insensitive' };
  return where;
}

async function fetchReportLogs({ branchId, startDate, endDate, plate, take, skip }) {
  const where = buildReportWhere({ branchId, startDate, endDate, plate });
  const [logs, total] = await Promise.all([
    prisma.vehicleLog.findMany({
      where,
      include: { branch: { select: { name: true } } },
      orderBy: { entryTime: 'desc' },
      ...(take != null ? { take } : {}),
      ...(skip != null ? { skip } : {}),
    }),
    prisma.vehicleLog.count({ where }),
  ]);
  // Ücretsiz plaka + kurum/şirket eşleştir (branch-spesifik önce, yoksa global)
  const uniquePlates = [...new Set(logs.map(l => l.plateNumber))];
  const uniqueBranches = [...new Set(logs.map(l => l.branchId))];
  const freePlates = uniquePlates.length ? await prisma.freePlate.findMany({
    where: {
      isActive: true,
      plateNumber: { in: uniquePlates },
      OR: [{ branchId: null }, { branchId: { in: uniqueBranches } }],
    },
    select: {
      branchId: true, plateNumber: true, name: true,
      institution: { select: { name: true } },
      company: { select: { name: true } },
    },
  }) : [];
  const fpMap = new Map();
  for (const fp of freePlates) {
    const key = fp.branchId ? `${fp.branchId}::${fp.plateNumber}` : `__global__::${fp.plateNumber}`;
    fpMap.set(key, fp);
  }
  const enriched = logs.map(l => {
    const fp = fpMap.get(`${l.branchId}::${l.plateNumber}`) || fpMap.get(`__global__::${l.plateNumber}`) || null;
    return {
      ...l,
      freePlateName: fp?.name || null,
      institution: fp?.institution?.name || null,
      company: fp?.company?.name || null,
    };
  });
  return { logs: enriched, total };
}

// Rapor listesi (sayfalı)
router.get('/report', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, startDate, endDate, plate, limit = 100, offset = 0 } = req.query;
    const { logs, total } = await fetchReportLogs({
      branchId, startDate, endDate, plate,
      take: parseInt(limit), skip: parseInt(offset),
    });
    res.json({ logs, total });
  } catch (err) { next(err); }
});

// Rapor Excel export (filtreli tüm kayıtlar, sayfalama yok)
router.get('/report/export', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, startDate, endDate, plate } = req.query;
    const { logs } = await fetchReportLogs({ branchId, startDate, endDate, plate });
    const { ExportService } = require('../services/export.service');
    const fmt = (d) => d ? new Date(d).toLocaleString('tr-TR') : '';
    const rows = logs.map(l => ({
      plateNumber: l.plateNumber,
      branchName: l.branch?.name || '',
      vehicleType: l.vehicleType === 'BINEK' ? 'Binek' : (l.vehicleType || ''),
      entryTime: fmt(l.entryTime),
      exitTime: fmt(l.exitTime),
      duration: l.duration != null ? `${l.duration} dk` : '',
      status: VEHICLE_STATUS_TR[l.status] || l.status,
      freePlateName: l.freePlateName || '',
      institution: l.institution || '',
      company: l.company || '',
    }));
    const columns = [
      { key: 'plateNumber', header: 'Plaka', width: 14 },
      { key: 'branchName', header: 'Şube', width: 20 },
      { key: 'vehicleType', header: 'Araç Tipi', width: 12 },
      { key: 'entryTime', header: 'Giriş', width: 20 },
      { key: 'exitTime', header: 'Çıkış', width: 20 },
      { key: 'duration', header: 'Süre', width: 10 },
      { key: 'status', header: 'Durum', width: 16 },
      { key: 'freePlateName', header: 'İzinli Kişi/İsim', width: 22 },
      { key: 'institution', header: 'Kurum', width: 24 },
      { key: 'company', header: 'Şirket', width: 24 },
    ];
    const buffer = await ExportService.generateExcel(rows, columns, 'Geçiş Raporu');
    const period = (startDate && endDate) ? `_${startDate}_${endDate}` : '';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Gecis_Raporu${period}.xlsx"`);
    res.send(buffer);
  } catch (err) { next(err); }
});

// Manuel giriş kaydı
router.post('/entry', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, plateNumber, notes, entryTime: customEntryTime, force, overrideReason } = req.body;
    if (!branchId || !plateNumber) return res.status(400).json({ error: 'Şube ve plaka gerekli' });

    // Kara liste kontrolü — force=true değilse engelle
    const _normalized = plateNumber.toUpperCase().replace(/\s/g, '').trim();
    if (!force) {
      const blacklisted = await prisma.blacklistedPlate.findFirst({
        where: {
          plateNumber: { equals: _normalized, mode: 'insensitive' },
          isActive: true,
          OR: [{ branchId }, { branchId: null }],
        },
      });
      if (blacklisted) {
        return res.status(409).json({
          error: 'BLACKLIST',
          blacklisted: {
            id: blacklisted.id,
            plateNumber: blacklisted.plateNumber,
            reason: blacklisted.reason,
            notes: blacklisted.notes,
            isGlobal: !blacklisted.branchId,
          },
          message: `${blacklisted.plateNumber} kara listede — sebep: ${blacklisted.reason}`,
        });
      }
    } else if (force) {
      // Override audit log
      try {
        const { SystemLogService } = require('../services/systemLog.service');
        SystemLogService.warn(
          'BLACKLIST',
          `Manuel giriş override: ${_normalized}`,
          { plateNumber: _normalized, branchId, overrideReason: overrideReason || '-' },
          { userId: req.user.id, branchId, action: 'OVERRIDE_MANUAL_ENTRY' }
        );
      } catch (_) {}
    }

    // Opsiyonel manuel giriş tarihi — gelecekte olmasın, şimdiden çok eski olmasın (max 24 saat geriye)
    let entryTimeOverride = null;
    if (customEntryTime) {
      const d = new Date(customEntryTime);
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'Geçersiz giriş tarihi' });
      const now = Date.now();
      if (d.getTime() > now + 60 * 1000) return res.status(400).json({ error: 'Giriş tarihi gelecekte olamaz' });
      if (d.getTime() < now - 24 * 60 * 60 * 1000) return res.status(400).json({ error: 'Giriş tarihi 24 saatten eski olamaz' });
      entryTimeOverride = d;
    }

    const plate = plateNumber.toUpperCase().replace(/\s/g, '').trim();

    // Abone kontrolü — sadece bu şubeye ait abonelik geçerli (diğer şubelerde tarife uygulanır)
    // Not: Plaka DB'de boşluklu saklanabilir (ör: "25 ABC 123"), normalize karşılaştırma gerekli
    const subscriberRows = await prisma.$queryRaw`
      SELECT id FROM subscribers
      WHERE UPPER(REPLACE("plateNumber", ' ', '')) = ${plate}
        AND "branchId"::text = ${branchId}
        AND status = 'ACTIVE'
        AND "endDate" >= NOW()
      LIMIT 1`;
    let subscriber = null;
    if (subscriberRows.length > 0) {
      subscriber = await prisma.subscriber.findUnique({
        where: { id: subscriberRows[0].id },
        include: { tariff: true },
      });
    }

    // Abonelik zaman penceresi kontrolü (gecelik, kamu personeli vb.)
    const isSubscriberActive = subscriber
      ? PricingService.isTimeWindowActive(subscriber.tariff, new Date())
      : false;

    // Ücretsiz plaka kontrolü
    const freePlate = !isSubscriberActive ? await prisma.freePlate.findFirst({
        include: { exemptionType: true },
      where: {
        plateNumber: { equals: plate, mode: 'insensitive' },
        isActive: true,
        OR: [
          { branchId },
          { branchId: null },
        ],
      },
    }) : null;

    const isFree = isSubscriberActive || (!!freePlate && !freePlate.exemptionTypeId);

    const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { capacity: true, name: true } });

    const hourlyTariff = await prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true } });

    // ===== ATOMİK GİRİŞ: Duplicate + Kapasite kontrolü + Create tek transaction içinde =====
    // Advisory lock ile şube bazlı seri giriş — farklı şubeler paralel kalır
    let vehicleLog;
    try {
      vehicleLog = await prisma.$transaction(async (tx) => {
        // Şube bazlı advisory lock — aynı şubeye eşzamanlı girişleri sıralar
        // hashCode: basit string→int32 hash (pg_advisory_xact_lock int8 bekler)
        let hash = 0;
        for (let i = 0; i < branchId.length; i++) hash = ((hash << 5) - hash + branchId.charCodeAt(i)) | 0;
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1)', hash);

        // Zaten içeride mi? (tüm aktif durumları kontrol et)
        const existing = await tx.vehicleLog.findFirst({
          where: { branchId, plateNumber: { equals: plate, mode: 'insensitive' }, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
        });
        if (existing && existing.status !== 'PAYMENT_PENDING') {
          throw Object.assign(new Error('Bu araç zaten park halinde'), { statusCode: 409 });
        }

        // Kapasite kontrolü
        if (branch?.capacity > 0) {
          const parkedCount = await tx.vehicleLog.count({
            where: { branchId, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
          });
          if (parkedCount >= branch.capacity) {
            throw Object.assign(new Error(`Otopark kapasitesi dolu (${parkedCount}/${branch.capacity})`), { statusCode: 409 });
          }
        }

        // Araç giriş kaydı oluştur
        return tx.vehicleLog.create({
          data: {
            branchId,
            plateNumber: plate,
            isSubscriber: isSubscriberActive,
            subscriberId: isSubscriberActive ? subscriber?.id : null,
            tariffId: isSubscriberActive ? subscriber?.tariffId : hourlyTariff?.id,
            status: 'PARKED',
            notes,
            ...(entryTimeOverride ? { entryTime: entryTimeOverride } : {}),
          },
          include: { branch: { select: { name: true } }, subscriber: { select: { name: true } } },
        });
      }, {
        timeout: 10000,
      });
    } catch (txErr) {
      if (txErr.statusCode === 409) {
        return res.status(409).json({ error: txErr.message });
      }
      throw txErr;
    }
    // ===== /ATOMİK GİRİŞ =====

    req.io?.to(`branch:${branchId}`).emit('vehicle-entry', vehicleLog);
    req.io?.emit('occupancy-update', { branchId });

    // Giriş bariyerini aç (fire-and-forget — response'u bloklamaz)
    (async () => {
      try {
        const entryCamera = await prisma.camera.findFirst({
          where: { branchId, type: 'ENTRY', isActive: true },
        });
        if (entryCamera) {
          const isapi = new HikvisionISAPI(entryCamera);
          const barrierResult = await isapi.triggerAlarmOutput();
          logger.info(`[Manuel Giriş] Bariyer ${barrierResult ? 'açıldı' : 'açılamadı'}: ${plate} (${entryCamera.ipAddress})`);
          if (!barrierResult) {
            const bd = { plateNumber: plate, branchId, cameraId: entryCamera.id, cameraName: entryCamera.name, gateId: entryCamera.gateId, direction: 'in' };
            req.io?.to([`branch:${branchId}`, 'control-center']).emit('barrier-error', bd);
            try {
              const { AlertService } = require('../services/alert.service');
              await AlertService.createAlert({ branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Giriş bariyeri açılamadı: ${plate}`, details: { direction: 'in' }, plateNumber: plate, cameraId: entryCamera.id, gateId: entryCamera.gateId }, req.io);
            } catch (_) {}
          }
        }
      } catch (barrierErr) {
        logger.error(`[Manuel Giriş] Bariyer hatası: ${plate} — ${barrierErr.message}`);
      }
    })();

    SystemLogService.info('VEHICLE', `Araç giriş: ${plate}`, { plateNumber: plate, isSubscriber: isSubscriberActive, isFree }, { branchId, userId: req.user?.id });
    res.status(201).json(vehicleLog);
  } catch (err) { next(err); }
});

// İstisna tipini DB'den resolve et (hem kod hem id ile bulma)
async function resolveExemption(input) {
  if (!input) return null;
  const where = typeof input === 'string' && /^[0-9a-f-]{36}$/i.test(input)
    ? { id: input }
    : { code: String(input).toUpperCase().replace(/\s+/g, '_').trim() };
  const type = await prisma.exemptionType.findFirst({ where: { ...where, isActive: true } });
  return type;
}

// Manuel çıkış kaydı
router.post('/exit', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId, exemptionType, exemptionNote } = req.body;
    const resolvedExemption = await resolveExemption(exemptionType);
    const cleanExemptionNote = typeof exemptionNote === 'string' ? exemptionNote.trim().slice(0, 500) : '';

    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { tariff: { include: { timeRules: { where: { isActive: true } } } }, subscriber: true },
    });

    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    if (vehicleLog.status !== 'PARKED') return res.status(400).json({ error: 'Bu araç zaten çıkış yapmış veya işlem devam ediyor' });

    // Atomik kilit: aracı EXITING yap — çift çıkış işlemini engelle
    const lockResult = await prisma.vehicleLog.updateMany({
      where: { id: vehicleLogId, status: 'PARKED' },
      data: { status: 'EXITING' },
    });
    if (lockResult.count === 0) {
      return res.status(409).json({ error: 'Bu araç için çıkış zaten işleniyor' });
    }

    const now = new Date();
    const durationMinutes = Math.ceil((now - new Date(vehicleLog.entryTime)) / (1000 * 60));

    // Abone kontrolü — girişte eşleşmemiş olsa bile çıkışta tekrar kontrol et
    let isFree = vehicleLog.isSubscriber;
    let freePlateDiscountMinutes = 0;
    if (!isFree) {
      const cleanPlate = vehicleLog.plateNumber.replace(/\s/g, '').toUpperCase();
      const [activeSub, freePlate] = await Promise.all([
        prisma.$queryRawUnsafe(
          `SELECT id, name, "tariffId" FROM subscribers WHERE UPPER(REPLACE("plateNumber", ' ', '')) = $1 AND "branchId"::text = $2 AND status = 'ACTIVE' AND "endDate" >= NOW() LIMIT 1`,
          cleanPlate, vehicleLog.branchId
        ).then(rows => rows[0] || null),
        prisma.freePlate.findFirst({
        include: { exemptionType: true },
          where: {
            plateNumber: { equals: cleanPlate, mode: 'insensitive' },
            isActive: true,
            OR: [{ branchId: vehicleLog.branchId }, { branchId: null }],
          },
        }),
      ]);
      if (activeSub) {
        isFree = true;
        await prisma.vehicleLog.update({
          where: { id: vehicleLogId },
          data: { isSubscriber: true, subscriberId: activeSub?.id || null },
        });
      } else if (freePlate) {
        const { getFreePlateDiscount } = require('../services/exemption.service');
        const d = await getFreePlateDiscount(freePlate);
        if (d.isFree) isFree = true;
        else freePlateDiscountMinutes = d.freeMinutes;
      }
    }

    // İstisna kural ezme (operatör beyanı) — DB'den freeMinutes oku
    if (resolvedExemption) {
      if (resolvedExemption.freeMinutes === 0) {
        isFree = true;
      } else {
        freePlateDiscountMinutes = Math.max(freePlateDiscountMinutes, resolvedExemption.freeMinutes);
      }
    }

    // Araç yıkama indirimi kontrolü
    const { CarWashService } = require('../services/car-wash.service');
    let carWashDiscount = null;
    if (!isFree) {
      carWashDiscount = await CarWashService.findActiveDiscount(vehicleLog.plateNumber, vehicleLog.branchId);
    }

    // Tariff yoksa aktif HOURLY tariff kullan
    let tariff = vehicleLog.tariff;
    if (!tariff && !isFree) {
      tariff = await prisma.tariff.findFirst({
        where: { type: 'HOURLY', isActive: true },
        include: { timeRules: { where: { isActive: true } } },
      });
    }

    let amount = 0;
    if (!isFree && tariff) {
      const totalDiscountMinutes = (carWashDiscount?.freeMinutes || 0) + freePlateDiscountMinutes;
      if (totalDiscountMinutes > 0) {
        amount = await PricingService.calculateAmountWithDiscount(tariff, vehicleLog.entryTime, now, vehicleLog.vehicleType, totalDiscountMinutes);
      } else {
        amount = await PricingService.calculateAmount(tariff, vehicleLog.entryTime, now);
      }
    }

    // Araç yıkama indirimi kullanıldıysa USED olarak işaretle
    if (carWashDiscount) {
      await CarWashService.applyDiscount(carWashDiscount.id, vehicleLogId);
    }

    // Branch'in paymentEnabled bayrağını kontrol et
    const branch = await prisma.branch.findUnique({ where: { id: vehicleLog.branchId }, select: { name: true, paymentEnabled: true } });
    const paymentEnabled = branch?.paymentEnabled === true;
    const requiresPayment = !isFree && amount > 0 && paymentEnabled;

    // Notes append (istisna bilgisi)
    const operatorName = req.user?.name || req.user?.email || 'Operatör';
    const existingNotes = vehicleLog.notes ? `${vehicleLog.notes} | ` : '';
    const exitTag = `Manuel çıkış`;
    const exemptionTag = resolvedExemption
      ? ` [İstisna: ${resolvedExemption.label}${cleanExemptionNote ? ` — ${cleanExemptionNote}` : ''}]`
      : '';
    const newNotes = `${existingNotes}${exitTag}${exemptionTag}`;

    const updated = await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: {
        exitTime: now,
        duration: durationMinutes,
        amount,
        status: requiresPayment ? 'PAYMENT_PENDING' : 'EXITED',
        notes: newNotes,
      },
    });

    // Ücret 0 / ücretsiz / istisna — Payment kaydı (raporlama ve denetim için)
    if (!requiresPayment) {
      try {
        await prisma.payment.create({
          data: {
            branchId: vehicleLog.branchId,
            vehicleLogId,
            amount: 0,
            paymentMethod: 'FREE',
            status: 'COMPLETED',
            paidAt: now,
            description: resolvedExemption
              ? `Manuel çıkış — İstisna: ${resolvedExemption.label} (Operatör: ${operatorName})${cleanExemptionNote ? ' — ' + cleanExemptionNote : ''}`
              : `Manuel çıkış — Ücretsiz (Operatör: ${operatorName})`,
          },
        });
      } catch (_) {}
    }

    { const exitData = {
      ...updated,
      branchName: branch?.name || '',
      durationMinutes,
      requiresPayment,
    }; req.io?.to(`branch:${vehicleLog.branchId}`).emit('vehicle-exit', exitData); }

    // Ödeme gerekli → autoCharge başlat (backend tarafında ödeme + bariyer)
    if (requiresPayment) {
      // Kara liste kontrolü — autoCharge'dan ÖNCE
      const cleanPlateUpper = vehicleLog.plateNumber.replace(/\s/g, '').toUpperCase();
      const blacklistedExit = await prisma.blacklistedPlate.findFirst({
        where: {
          plateNumber: { equals: cleanPlateUpper, mode: 'insensitive' },
          isActive: true,
          OR: [{ branchId: vehicleLog.branchId }, { branchId: null }],
        },
      });

      const exitCamera = await prisma.camera.findFirst({
        where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
        include: { branch: true, gate: true },
      });

      if (blacklistedExit) {
        logger.warn(`[Manuel Çıkış] KARA LİSTE: ${vehicleLog.plateNumber} (${blacklistedExit.reason}) — operatör onayı bekleniyor`);

        // Geçmiş PAYMENT_PENDING borçları topla (bu kayıt hariç)
        const pastDebts = await prisma.vehicleLog.findMany({
          where: {
            branchId: vehicleLog.branchId,
            plateNumber: { equals: vehicleLog.plateNumber, mode: 'insensitive' },
            status: 'PAYMENT_PENDING',
            id: { not: vehicleLogId },
            amount: { gt: 0 },
          },
          select: { id: true, amount: true, entryTime: true, exitTime: true, duration: true, notes: true },
          orderBy: { exitTime: 'desc' },
        });

        req.io?.to(`branch:${vehicleLog.branchId}`).emit('blacklist-exit-alert', {
          vehicleLogId,
          plateNumber: vehicleLog.plateNumber,
          branchId: vehicleLog.branchId,
          branchName: branch?.name || '',
          gateId: exitCamera?.gateId || null,
          gateName: exitCamera?.gate?.name || null,
          cameraId: exitCamera?.id || null,
          cameraName: exitCamera?.name || null,
          amount: parseFloat(amount),
          duration: durationMinutes,
          entryTime: vehicleLog.entryTime,
          blacklistId: blacklistedExit.id,
          reason: blacklistedExit.reason,
          notes: blacklistedExit.notes,
          isGlobal: !blacklistedExit.branchId,
          pastDebts: pastDebts.map(d => ({
            id: d.id,
            amount: parseFloat(d.amount || 0),
            entryTime: d.entryTime,
            exitTime: d.exitTime,
            duration: d.duration,
            notes: d.notes,
          })),
          pastDebtTotal: pastDebts.reduce((s, d) => s + parseFloat(d.amount || 0), 0),
          source: 'manual',
          timestamp: new Date().toISOString(),
        });

        try {
          const { AlertService } = require('../services/alert.service');
          AlertService.createAlert({
            branchId: vehicleLog.branchId, type: 'BLACKLIST_EXIT', severity: 'CRITICAL',
            title: `Kara liste manuel çıkış: ${vehicleLog.plateNumber} (₺${amount}) — onay bekleniyor`,
            plateNumber: vehicleLog.plateNumber, cameraId: exitCamera?.id || null, gateId: exitCamera?.gateId || null,
            details: { reason: blacklistedExit.reason, vehicleLogId, amount, blacklistId: blacklistedExit.id, source: 'manual' },
          }, req.io);
        } catch (_) {}

        SystemLogService.warn(
          'BLACKLIST',
          `Manuel çıkış — operatör onayı bekleniyor: ${vehicleLog.plateNumber} (₺${amount})`,
          { reason: blacklistedExit.reason, vehicleLogId, amount, source: 'manual' },
          { userId: req.user?.id, branchId: vehicleLog.branchId, action: 'EXIT_PENDING', entityType: 'BlacklistedPlate', entityId: blacklistedExit.id }
        );

        // autoCharge BAŞLATMA — operatör /blacklist-exit-charge ile başlatacak
        return res.json({ ...updated, durationMinutes, amount: parseFloat(amount), requiresPayment, blacklistAlert: true });
      }

      req.io?.to(`branch:${vehicleLog.branchId}`).emit('payment-required', {
        vehicleLogId,
        plateNumber: vehicleLog.plateNumber,
        amount: parseFloat(amount),
        branchId: vehicleLog.branchId,
        autoCharging: true,
      });

      const { PaymentService } = require('../services/payment.service');
      PaymentService.autoCharge({
        vehicleLogId,
        amount: parseFloat(amount),
        branchId: vehicleLog.branchId,
        io: req.io,
        camera: exitCamera,
      }).catch(err => {
        logger.error(`autoCharge hatası (manuel çıkış ${vehicleLog.plateNumber}): ${err.message}`);
      });
    }

    req.io?.emit('occupancy-update', { branchId: vehicleLog.branchId });

    // Ödeme gerekmiyorsa çıkış bariyerini aç (fire-and-forget — response'u bloklamaz)
    if (!requiresPayment) {
      (async () => {
        try {
          const exitCamera = await prisma.camera.findFirst({
            where: { branchId: vehicleLog.branchId, type: 'EXIT', isActive: true },
          });
          if (exitCamera) {
            const isapi = new HikvisionISAPI(exitCamera);
            const barrierResult = await isapi.triggerAlarmOutput();
            logger.info(`[Manuel Çıkış] Bariyer ${barrierResult ? 'açıldı' : 'açılamadı'}: ${vehicleLog.plateNumber} (${exitCamera.ipAddress})`);
            if (!barrierResult) {
              const bd = { plateNumber: vehicleLog.plateNumber, branchId: vehicleLog.branchId, cameraId: exitCamera.id, cameraName: exitCamera.name, gateId: exitCamera.gateId, direction: 'out' };
              req.io?.to([`branch:${vehicleLog.branchId}`, 'control-center']).emit('barrier-error', bd);
              try {
                const { AlertService } = require('../services/alert.service');
                await AlertService.createAlert({ branchId: vehicleLog.branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Çıkış bariyeri açılamadı: ${vehicleLog.plateNumber}`, details: { vehicleLogId, direction: 'out' }, plateNumber: vehicleLog.plateNumber, cameraId: exitCamera.id, gateId: exitCamera.gateId }, req.io);
              } catch (_) {}
            }
          }
        } catch (barrierErr) {
          logger.error(`[Manuel Çıkış] Bariyer hatası: ${vehicleLog.plateNumber} — ${barrierErr.message}`);
          try {
            const exitCamera = await prisma.camera.findFirst({ where: { branchId: vehicleLog.branchId, type: 'EXIT', isActive: true }, select: { id: true, name: true, gateId: true } });
            const bd = { plateNumber: vehicleLog.plateNumber, branchId: vehicleLog.branchId, cameraId: exitCamera?.id, cameraName: exitCamera?.name, gateId: exitCamera?.gateId, direction: 'out', error: barrierErr.message };
            req.io?.to([`branch:${vehicleLog.branchId}`, 'control-center']).emit('barrier-error', bd);
            const { AlertService } = require('../services/alert.service');
            await AlertService.createAlert({ branchId: vehicleLog.branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Çıkış bariyeri hatası: ${vehicleLog.plateNumber}`, details: { vehicleLogId, error: barrierErr.message, direction: 'out' }, plateNumber: vehicleLog.plateNumber, cameraId: exitCamera?.id, gateId: exitCamera?.gateId }, req.io);
          } catch (_) {}
        }
      })();
    }

    const logFn = resolvedExemption ? 'warn' : 'info';
    SystemLogService[logFn]('VEHICLE', `Araç çıkış: ${vehicleLog.plateNumber} (${durationMinutes} dk, ₺${amount})${resolvedExemption ? ` [İstisna: ${resolvedExemption.label}]` : ''}`, { plateNumber: vehicleLog.plateNumber, durationMinutes, amount: parseFloat(amount), requiresPayment, exemptionCode: resolvedExemption?.code || null, exemptionLabel: resolvedExemption?.label || null, exemptionNote: cleanExemptionNote }, { branchId: vehicleLog.branchId, userId: req.user?.id });
    res.json({ ...updated, durationMinutes, amount: parseFloat(amount), requiresPayment, exemptionApplied: resolvedExemption?.code || null, exemptionLabel: resolvedExemption?.label || null });
  } catch (err) { next(err); }
});

// Plaka düzenleme (içerideki araç)
router.put('/edit-plate', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId, newPlateNumber } = req.body;
    if (!vehicleLogId || !newPlateNumber) return res.status(400).json({ error: 'vehicleLogId ve newPlateNumber gerekli' });

    const newPlate = newPlateNumber.toUpperCase().replace(/\s/g, '').trim();

    const vehicleLog = await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId } });
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    if (!['PARKED', 'PAYMENT_PENDING', 'EXITING'].includes(vehicleLog.status)) {
      return res.status(400).json({ error: 'Sadece içeride/ödeme bekleyen araçlar düzenlenebilir' });
    }

    const oldPlate = vehicleLog.plateNumber;
    if (oldPlate === newPlate) return res.json({ success: true, vehicleLog });

    // Yeni plaka zaten içeride mi? (PARKED/PAYMENT_PENDING/EXITING — aktif durumlar)
    const existing = await prisma.vehicleLog.findFirst({
      where: {
        plateNumber: { equals: newPlate, mode: 'insensitive' },
        status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING'] },
        id: { not: vehicleLogId },
      },
    });
    if (existing) return res.status(400).json({ error: `${newPlate} zaten aktif` });

    const updated = await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: {
        plateNumber: newPlate,
        originalPlateNumber: vehicleLog.originalPlateNumber || oldPlate,
      },
    });

    SystemLogService.info('VEHICLE', `Plaka düzenlendi: ${oldPlate} → ${newPlate}`, { oldPlate, newPlate, vehicleLogId }, { branchId: vehicleLog.branchId, userId: req.user?.id });

    req.io?.to(`branch:${vehicleLog.branchId}`).emit('plate-edited', { vehicleLogId, oldPlate, newPlate });

    res.json({ success: true, vehicleLog: updated });
  } catch (err) { next(err); }
});

// Çıkış ücreti önizleme (dry-run) — 3 senaryo: normal, gazi, şehit yakını
router.get('/exit-preview/:vehicleLogId', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId } = req.params;
    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { tariff: { include: { timeRules: { where: { isActive: true } } } } },
    });
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });

    const now = new Date();
    // Araç çıkış yapmış (PAYMENT_PENDING) — exitTime referans alınır; değilse şu anki zaman
    const exitRef = vehicleLog.exitTime ? new Date(vehicleLog.exitTime) : now;
    const durationMinutes = Math.ceil((exitRef - new Date(vehicleLog.entryTime)) / 60000);

    const cleanPlate = vehicleLog.plateNumber.replace(/\s/g, '').toUpperCase();
    const [activeSub, freePlate] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT id FROM subscribers WHERE UPPER(REPLACE("plateNumber", ' ', '')) = $1 AND "branchId"::text = $2 AND status = 'ACTIVE' AND "endDate" >= NOW() LIMIT 1`,
        cleanPlate, vehicleLog.branchId
      ).then(rows => rows[0] || null),
      prisma.freePlate.findFirst({
        include: { exemptionType: true },
        where: {
          plateNumber: { equals: cleanPlate, mode: 'insensitive' },
          isActive: true,
          OR: [{ branchId: vehicleLog.branchId }, { branchId: null }],
        },
      }),
    ]);

    const isSubscriber = vehicleLog.isSubscriber || !!activeSub;
    const hasFreePlate = !!freePlate;
    const alreadyFree = isSubscriber || hasFreePlate;

    let tariff = vehicleLog.tariff;
    if (!tariff) {
      tariff = await prisma.tariff.findFirst({
        where: { type: 'HOURLY', isActive: true },
        include: { timeRules: { where: { isActive: true } } },
      });
    }

    const exemptionTypes = await prisma.exemptionType.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });

    let normalAmount = 0;
    if (!alreadyFree && tariff) {
      // Daima pricing service'den hesapla — istisna uygulandıktan sonra amount düşmüş olsa bile orijinal normal tutarı göster
      normalAmount = await PricingService.calculateAmount(tariff, vehicleLog.entryTime, exitRef);
    }

    const amountsByCode = {};
    for (const et of exemptionTypes) {
      if (alreadyFree || !tariff) {
        amountsByCode[et.code] = 0;
      } else if (et.freeMinutes === 0) {
        amountsByCode[et.code] = 0;
      } else {
        amountsByCode[et.code] = parseFloat(await PricingService.calculateAmountWithDiscount(
          tariff, vehicleLog.entryTime, exitRef, vehicleLog.vehicleType, et.freeMinutes
        )) || 0;
      }
    }

    res.json({
      durationMinutes,
      normalAmount: parseFloat(normalAmount) || 0,
      amountsByCode,
      exemptionTypes,
      alreadyFree,
      isSubscriber,
      hasFreePlate: !!freePlate,
      // freePlateType alanı kaldırıldı — FreePlate artık tek tip (tam muafiyet)
    });
  } catch (err) { next(err); }
});

// Geriye dönük çıkış ücreti önizleme (henüz vehicleLog yok)
router.get('/retroactive-preview', authenticate, async (req, res, next) => {
  try {
    const { branchId, plateNumber, minutesBack } = req.query;
    if (!branchId || !plateNumber) return res.status(400).json({ error: 'branchId ve plateNumber gerekli' });
    const mins = Math.max(1, Math.min(parseInt(minutesBack || 15, 10), 48 * 60));
    const plate = plateNumber.toUpperCase().replace(/\s/g, '').trim();
    const entryTime = new Date(Date.now() - mins * 60 * 1000);
    const now = new Date();

    const [activeSub, freePlate, tariff] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT id FROM subscribers WHERE UPPER(REPLACE("plateNumber", ' ', '')) = $1 AND "branchId"::text = $2 AND status = 'ACTIVE' AND "endDate" >= NOW() LIMIT 1`,
        plate, branchId
      ).then(rows => rows[0] || null),
      prisma.freePlate.findFirst({
        include: { exemptionType: true },
        where: { plateNumber: { equals: plate, mode: 'insensitive' }, isActive: true, OR: [{ branchId }, { branchId: null }] },
      }),
      prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true }, include: { timeRules: { where: { isActive: true } } } }),
    ]);

    const isSubscriber = !!activeSub;
    const hasFreePlate = !!freePlate;
    const alreadyFree = isSubscriber || hasFreePlate;

    const exemptionTypes = await prisma.exemptionType.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });

    let normalAmount = 0;
    if (tariff && !alreadyFree) {
      normalAmount = await PricingService.calculateAmount(tariff, entryTime, now);
    }

    const amountsByCode = {};
    for (const et of exemptionTypes) {
      if (alreadyFree || !tariff) {
        amountsByCode[et.code] = 0;
      } else if (et.freeMinutes === 0) {
        amountsByCode[et.code] = 0;
      } else {
        amountsByCode[et.code] = parseFloat(await PricingService.calculateAmountWithDiscount(
          tariff, entryTime, now, null, et.freeMinutes
        )) || 0;
      }
    }

    res.json({
      durationMinutes: mins,
      normalAmount: parseFloat(normalAmount) || 0,
      amountsByCode,
      exemptionTypes,
      alreadyFree,
      isSubscriber,
      hasFreePlate: !!freePlate,
      // freePlateType alanı kaldırıldı — FreePlate artık tek tip (tam muafiyet)
    });
  } catch (err) { next(err); }
});

// Plaka arama
router.get('/search', authenticate, async (req, res, next) => {
  try {
    const { plate } = req.query;
    if (!plate) return res.status(400).json({ error: 'Plaka parametresi gerekli' });

    const normalized = plate.replace(/\s/g, '');
    const [logs, subscriber] = await Promise.all([
      prisma.vehicleLog.findMany({
        where: { plateNumber: { equals: normalized, mode: 'insensitive' } },
        include: { branch: { select: { name: true } }, payment: true },
        orderBy: { entryTime: 'desc' },
        take: 20,
      }),
      prisma.subscriber.findFirst({
        where: { plateNumber: { equals: normalized, mode: 'insensitive' } },
        include: { branch: { select: { name: true } }, tariff: { select: { name: true, price: true } } },
      }),
    ]);

    res.json({ plateNumber: plate, subscriber, recentLogs: logs });
  } catch (err) { next(err); }
});

// Geçiş kaydı sil — hatalı plaka okumalarını temizlemek için.
// COMPLETED ödemesi olan kayıtlar silinemez (gelir kaybı); ADMIN bypass edebilir.
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR'), async (req, res, next) => {
  try {
    const log = await prisma.vehicleLog.findUnique({
      where: { id: req.params.id },
      include: { payment: { select: { id: true, status: true, amount: true } } },
    });
    if (!log) return res.status(404).json({ error: 'Kayıt bulunamadı' });

    // Tahsil edilmiş ödeme varsa → OPERATOR/MANAGER silemez (gelir kaybı riski)
    const hasCompletedPayment = log.payment && log.payment.status === 'COMPLETED' && parseFloat(log.payment.amount) > 0;
    if (hasCompletedPayment && req.user.role !== 'ADMIN') {
      return res.status(400).json({
        error: `Bu kayıtta tahsil edilmiş ₺${log.payment.amount} ödeme var. Sadece ADMIN silebilir.`,
      });
    }

    // Aktif autoCharge varsa iptal et — validatör ekranı temizlenir, payment modal kapanır
    const wasCharging = PaymentService.cancelAutoCharge(log.id);
    if (wasCharging) {
      logger.warn(`[Vehicle] Kayıt silinirken aktif autoCharge iptal edildi: ${log.id} (${log.plateNumber})`);
      req.io?.to(`branch:${log.branchId}`).emit('payment-failed', {
        vehicleLogId: log.id,
        plateNumber: log.plateNumber,
        branchId: log.branchId,
        paused: true,
      });
    }

    // Bağlı kayıtları temizle
    await prisma.payment.deleteMany({ where: { vehicleLogId: log.id } });
    try { await prisma.carWashDiscount.deleteMany({ where: { vehicleLogId: log.id } }); } catch (_) {}
    await prisma.vehicleLog.delete({ where: { id: log.id } });
    logger.info(`[Vehicle] Geçiş kaydı silindi: ${log.id} (${log.plateNumber}, ${log.status}, ${req.user.email})`);
    res.json({ success: true });
  } catch (err) { next(err); }
});

module.exports = router;
