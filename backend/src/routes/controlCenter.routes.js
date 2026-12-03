/**
 * ParkNet - Kontrol Merkezi Routes
 *
 * Uzaktan kontrol operatörleri için:
 * - Tüm şubelerin genel durumu
 * - Uyarı yönetimi (sahiplen/çöz)
 * - Son olaylar
 * - Uzaktan bariyer kontrolü
 * - Zorla çıkış
 */

const express = require('express');
const router = express.Router();
const { prisma } = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { AlertService } = require('../services/alert.service');
const { HikvisionISAPI } = require('../services/hikvision.service');
const { SystemLogService } = require('../services/systemLog.service');
const logger = require('../config/logger');

// Tüm endpoint'ler authentication gerektirir
router.use(authenticate);

// ========== ŞUBE GENEL DURUMU ==========
router.get('/overview', async (req, res, next) => {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      include: {
        cameras: { where: { isActive: true }, select: { id: true, name: true, type: true, lastSeen: true, ipAddress: true, gateId: true } },
        gates: { where: { isActive: true }, select: { id: true, name: true, serialBridgeUrl: true } },
      },
      orderBy: { name: 'asc' },
    });

    const branchIds = branches.map(b => b.id);

    // Her şubenin doluluk sayısı
    const occupancyCounts = await prisma.vehicleLog.groupBy({
      by: ['branchId'],
      where: { branchId: { in: branchIds }, status: { in: ['PARKED', 'EXITING', 'PAYMENT_PENDING'] } },
      _count: true,
    });
    const occupancyMap = Object.fromEntries(occupancyCounts.map(o => [o.branchId, o._count]));

    // Her şubenin açık uyarı sayısı
    const alertCounts = await prisma.operatorAlert.groupBy({
      by: ['branchId'],
      where: { branchId: { in: branchIds }, status: { in: ['OPEN', 'CLAIMED'] } },
      _count: true,
    });
    const alertMap = Object.fromEntries(alertCounts.map(a => [a.branchId, a._count]));

    // Her şubenin son olayı
    const lastEvents = await Promise.all(branchIds.map(async (branchId) => {
      const log = await prisma.vehicleLog.findFirst({
        where: { branchId },
        orderBy: { updatedAt: 'desc' },
        select: { plateNumber: true, status: true, updatedAt: true },
      });
      return [branchId, log];
    }));
    const lastEventMap = Object.fromEntries(lastEvents);

    const result = branches.map(b => ({
      id: b.id,
      name: b.name,
      capacity: b.capacity,
      occupied: occupancyMap[b.id] || 0,
      cameras: b.cameras.map(c => ({
        ...c,
        isOnline: c.lastSeen && (Date.now() - new Date(c.lastSeen).getTime()) < 5 * 60 * 1000,
      })),
      gates: b.gates,
      lastEvent: lastEventMap[b.id] ? {
        plateNumber: lastEventMap[b.id].plateNumber,
        status: lastEventMap[b.id].status,
        time: lastEventMap[b.id].updatedAt,
      } : null,
      alertCount: alertMap[b.id] || 0,
    }));

    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ========== UYARILAR ==========
router.get('/alerts', async (req, res, next) => {
  try {
    const alerts = await AlertService.getOpenAlerts();
    // Branch adlarını ekle
    const branchIds = [...new Set(alerts.map(a => a.branchId))];
    const branches = await prisma.branch.findMany({
      where: { id: { in: branchIds } },
      select: { id: true, name: true },
    });
    const branchMap = Object.fromEntries(branches.map(b => [b.id, b.name]));

    const result = alerts.map(a => ({ ...a, branchName: branchMap[a.branchId] || 'Bilinmeyen' }));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/alerts/:id/claim', async (req, res, next) => {
  try {
    const alert = await AlertService.claimAlert(req.params.id, req.user.id, req.io);
    res.json(alert);
  } catch (err) {
    next(err);
  }
});

router.post('/alerts/:id/resolve', async (req, res, next) => {
  try {
    const { resolution } = req.body;
    const alert = await AlertService.resolveAlert(req.params.id, req.user.id, resolution || '', req.io);
    res.json(alert);
  } catch (err) {
    next(err);
  }
});

// ========== SON OLAYLAR ==========
router.get('/events/recent', async (req, res, next) => {
  try {
    const { page = 1, limit = 50, search, branchId } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const take = parseInt(limit);

    // Bugünün başlangıcı
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const where = {
      updatedAt: { gte: todayStart },
    };

    if (branchId) where.branchId = branchId;
    if (search) {
      where.plateNumber = { contains: search.replace(/\s/g, ''), mode: 'insensitive' };
    }

    const [logs, total] = await Promise.all([
      prisma.vehicleLog.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          plateNumber: true,
          status: true,
          entryTime: true,
          exitTime: true,
          duration: true,
          amount: true,
          isSubscriber: true,
          branchId: true,
          branch: { select: { name: true } },
          payment: { select: { amount: true, paymentMethod: true, status: true, paidAt: true } },
          updatedAt: true,
        },
      }),
      prisma.vehicleLog.count({ where }),
    ]);

    const result = logs.map(l => ({
      id: l.id,
      plateNumber: l.plateNumber,
      status: l.status,
      entryTime: l.entryTime,
      exitTime: l.exitTime,
      duration: l.duration,
      amount: l.amount ? parseFloat(l.amount) : null,
      isSubscriber: l.isSubscriber,
      branchId: l.branchId,
      branchName: l.branch.name,
      payment: l.payment ? {
        amount: parseFloat(l.payment.amount),
        method: l.payment.paymentMethod,
        status: l.payment.status,
        paidAt: l.payment.paidAt,
      } : null,
      time: l.updatedAt,
    }));

    res.json({ data: result, total, page: parseInt(page), totalPages: Math.ceil(total / take) });
  } catch (err) {
    next(err);
  }
});

// ========== UZAKTAN BARİYER KONTROLÜ ==========
router.post('/barrier/open', async (req, res, next) => {
  try {
    const { cameraId, reason } = req.body;
    if (!cameraId) return res.status(400).json({ error: 'cameraId gerekli' });

    const camera = await prisma.camera.findUnique({
      where: { id: cameraId },
      include: { branch: true },
    });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

    const isapi = new HikvisionISAPI(camera);
    const barrierResult = await isapi.triggerAlarmOutput();

    if (!barrierResult) {
      logger.error(`[Kontrol Merkezi] Bariyer açılamadı: ${camera.name} (${camera.branch.name}) - Kameraya erişilemedi`);
      return res.status(502).json({ success: false, error: `Bariyer açılamadı: ${camera.name} — kameraya erişilemedi` });
    }

    // Giriş bariyeriyse: ENTRY_PENDING araçları PARKED'a çevir (operatör bariyeri açtı → araç girebilir)
    if (camera.type === 'ENTRY' || camera.type === 'BOTH') {
      const activated = await prisma.vehicleLog.updateMany({
        where: { branchId: camera.branchId, status: 'ENTRY_PENDING' },
        data: { status: 'PARKED', entryTime: new Date() },
      });
      if (activated.count > 0) {
        logger.info(`[Kontrol Merkezi] ${activated.count} ENTRY_PENDING araç PARKED yapıldı (bariyer uzaktan açıldı)`);
        req.io?.emit('occupancy-update', { branchId: camera.branchId });
      }
    }

    SystemLogService.info('SYSTEM', `Uzaktan bariyer açıldı: ${camera.name} (${camera.branch.name})`, {
      cameraId, reason, operatorId: req.user.id, operatorName: req.user.name,
    }, { branchId: camera.branchId });

    logger.info(`[Kontrol Merkezi] Bariyer açıldı: ${camera.name} - Operatör: ${req.user.name} - Sebep: ${reason || '-'}`);
    res.json({ success: true, message: 'Bariyer açıldı' });
  } catch (err) {
    next(err);
  }
});

// Kara liste manuel override — operatör bariyeri açar, giriş kaydı oluşturulur
router.post('/blacklist-override', async (req, res, next) => {
  try {
    const { cameraId, plateNumber, blacklistId, reason } = req.body;
    if (!cameraId || !plateNumber) {
      return res.status(400).json({ error: 'cameraId ve plateNumber gerekli' });
    }
    const normalized = plateNumber.toUpperCase().replace(/\s/g, '').trim();

    const camera = await prisma.camera.findUnique({ where: { id: cameraId }, include: { branch: true, gate: true } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

    // Aynı plaka için yakın zamanda (son 60sn) zaten kayıt var mı — race koruması
    const recentSince = new Date(Date.now() - 60 * 1000);
    const recentParked = await prisma.vehicleLog.findFirst({
      where: {
        branchId: camera.branchId,
        plateNumber: { equals: normalized, mode: 'insensitive' },
        status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] },
        createdAt: { gte: recentSince },
      },
    });

    // VehicleLog'u ÖNCE oluştur (PARKED) — sonra bariyer aç. Böylece bariyer açılınca
    // ANPR tekrar tetiklendiğinde existingParked bulunup ikinci kayıt oluşmaz.
    const vehicleLog = recentParked || await prisma.vehicleLog.create({
      data: {
        branchId: camera.branchId,
        cameraId: camera.id,
        plateNumber: normalized,
        status: 'PARKED',
        notes: `Kara liste override — operatör: ${req.user.name}, sebep: ${reason || '-'}`,
      },
    });

    const isapi = new HikvisionISAPI(camera);
    const opened = await isapi.triggerAlarmOutput();
    if (!opened) {
      logger.error(`[Kontrol Merkezi] Blacklist override: bariyer açılamadı (${camera.name})`);
      // Bariyer açılamadıysa kaydı temizle (sadece az önce yarattıysak)
      if (!recentParked) {
        try { await prisma.vehicleLog.delete({ where: { id: vehicleLog.id } }); } catch (_) {}
      }
      return res.status(502).json({ success: false, error: 'Bariyer açılamadı' });
    }

    // İlgili OperatorAlert'i RESOLVED yap (son 10 dakika içindeki BLACKLIST_ATTEMPT)
    const since = new Date(Date.now() - 10 * 60 * 1000);
    await prisma.operatorAlert.updateMany({
      where: {
        branchId: camera.branchId,
        type: 'BLACKLIST_ATTEMPT',
        plateNumber: normalized,
        status: { in: ['OPEN', 'CLAIMED'] },
        createdAt: { gte: since },
      },
      data: { status: 'RESOLVED', resolvedBy: req.user.id, resolvedAt: new Date(), resolution: 'Manuel override — bariyer açıldı' },
    });

    SystemLogService.warn(
      'BLACKLIST',
      `Kara liste override: ${normalized} (${camera.branch.name}) — operatör: ${req.user.name}`,
      { plateNumber: normalized, cameraId, blacklistId, reason, vehicleLogId: vehicleLog.id },
      { userId: req.user.id, branchId: camera.branchId, action: 'OVERRIDE', entityType: 'BlacklistedPlate', entityId: blacklistId || null }
    );

    // Frontend'e giriş event'i gönder
    req.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', {
      id: vehicleLog.id,
      plateNumber: normalized,
      branchId: camera.branchId,
      branchName: camera.branch.name,
      gateId: camera.gateId || null,
      gateName: camera.gate?.name || null,
      entryTime: vehicleLog.entryTime,
      barrierOpened: true,
      status: 'PARKED',
      blacklistOverride: true,
    });
    req.io?.emit('occupancy-update', { branchId: camera.branchId });

    logger.warn(`[Kontrol Merkezi] BLACKLIST OVERRIDE: ${normalized} (${camera.branch.name}) — Operatör: ${req.user.name}`);
    res.json({ success: true, vehicleLogId: vehicleLog.id });
  } catch (err) { next(err); }
});

// Kara liste çıkış ödemesi — operatör borç ekleyerek autoCharge başlatır
router.post('/blacklist-exit-charge', async (req, res, next) => {
  try {
    const { vehicleLogId, pastDebtIds = [], cameraId } = req.body;
    if (!vehicleLogId) return res.status(400).json({ error: 'vehicleLogId gerekli' });

    const log = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true },
    });
    if (!log) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    if (log.status === 'EXITED') return res.status(409).json({ error: 'Bu araç zaten çıkış yaptı' });

    // Seçilen geçmiş borçları doğrula (aynı plaka + aynı şube + PAYMENT_PENDING)
    let pastDebtRecords = [];
    if (pastDebtIds.length > 0) {
      pastDebtRecords = await prisma.vehicleLog.findMany({
        where: {
          id: { in: pastDebtIds },
          branchId: log.branchId,
          plateNumber: { equals: log.plateNumber, mode: 'insensitive' },
          status: 'PAYMENT_PENDING',
        },
      });
    }
    const pastDebtSum = pastDebtRecords.reduce((s, d) => s + parseFloat(d.amount || 0), 0);
    const newTotal = parseFloat(log.amount || 0) + pastDebtSum;
    if (newTotal <= 0) return res.status(400).json({ error: 'Tutar 0 olamaz' });

    // EXIT kamerasını bul (autoCharge için validator URL'i lazım)
    let exitCamera = null;
    if (cameraId) {
      exitCamera = await prisma.camera.findUnique({ where: { id: cameraId }, include: { branch: true, gate: true } });
    }
    if (!exitCamera) {
      // Fallback: branchId üzerinden EXIT kamerası bul
      exitCamera = await prisma.camera.findFirst({
        where: { branchId: log.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
        include: { branch: true, gate: true },
      });
    }

    // VehicleLog: amount KALICI GÜNCELLENMEZ (orijinal değer korunur — başarısızlıkta yeniden + geçmiş borç eklenmesin)
    // autoCharge'a newTotal parametre olarak geçirilir, Payment kaydı newTotal ile oluşur.
    const debtBreakdown = `Kara liste çıkış: orijinal ₺${log.amount} + geçmiş ₺${pastDebtSum} (${pastDebtRecords.length} kayıt) = ₺${newTotal} — operatör: ${req.user.name}`;
    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: {
        status: 'EXITING',
        notes: log.notes ? `${log.notes}\n${debtBreakdown}` : debtBreakdown,
      },
    });

    // OperatorAlert resolved (son 30dk içindeki BLACKLIST_EXIT)
    const since = new Date(Date.now() - 30 * 60 * 1000);
    await prisma.operatorAlert.updateMany({
      where: {
        type: 'BLACKLIST_EXIT',
        plateNumber: log.plateNumber,
        status: { in: ['OPEN', 'CLAIMED'] },
        createdAt: { gte: since },
      },
      data: { status: 'RESOLVED', resolvedBy: req.user.id, resolvedAt: new Date(), resolution: `Operatör ödeme başlattı (toplam ₺${newTotal})` },
    });

    SystemLogService.warn(
      'BLACKLIST',
      `Çıkış ödeme başlatıldı: ${log.plateNumber} — orijinal ₺${log.amount} + geçmiş ₺${pastDebtSum} = ₺${newTotal}`,
      { plateNumber: log.plateNumber, originalAmount: parseFloat(log.amount || 0), pastDebtSum, pastDebtIds: pastDebtRecords.map(r => r.id), newTotal, vehicleLogId },
      { userId: req.user.id, branchId: log.branchId, action: 'EXIT_CHARGE', entityType: 'VehicleLog', entityId: vehicleLogId }
    );

    // Frontend'e payment-required emit (modal sayaç başlatır)
    req.io?.to(`branch:${log.branchId}`).emit('payment-required', {
      vehicleLogId,
      plateNumber: log.plateNumber,
      amount: newTotal,
      branchId: log.branchId,
      autoCharging: true,
    });

    // autoCharge başlat — başarılı olursa geçmiş borçları kapat
    const { PaymentService } = require('../services/payment.service');
    PaymentService.autoCharge({
      vehicleLogId,
      amount: newTotal,
      branchId: log.branchId,
      io: req.io,
      camera: exitCamera,
    }).then(async (chargeResult) => {
      if (chargeResult?.success && pastDebtRecords.length > 0) {
        // Geçmiş borçları kapat — her biri EXITED + amount=0 + Payment(₺0, COVERED)
        // Çift sayım yok: autoCharge mevcut vehicleLog için tek Payment(newTotal) oluşturur.
        const now = new Date();
        for (const debt of pastDebtRecords) {
          try {
            await prisma.vehicleLog.update({
              where: { id: debt.id },
              data: {
                status: 'EXITED',
                amount: 0,
                notes: debt.notes
                  ? `${debt.notes}\nGeçmiş borç tahsil edildi: ${log.plateNumber} çıkışı (orijinal ₺${debt.amount}, vehicleLogId: ${vehicleLogId})`
                  : `Geçmiş borç tahsil edildi: ${log.plateNumber} çıkışı (orijinal ₺${debt.amount}, vehicleLogId: ${vehicleLogId})`,
              },
            });
            const existing = await prisma.payment.findFirst({ where: { vehicleLogId: debt.id, status: 'COMPLETED' } });
            if (!existing) {
              await prisma.payment.create({
                data: {
                  branchId: debt.branchId,
                  vehicleLogId: debt.id,
                  amount: 0,
                  paymentMethod: 'FREE',
                  status: 'COMPLETED',
                  paidAt: now,
                  description: `Geçmiş borç (orijinal ₺${debt.amount}) — ${log.plateNumber} çıkışında tahsil edildi (vehicleLogId: ${vehicleLogId})`,
                },
              });
            }
            logger.info(`[Kontrol Merkezi] Geçmiş borç tahsil edildi: ${log.plateNumber} (vehicleLog ${debt.id}, orijinal ₺${debt.amount} → 0)`);
          } catch (e) {
            logger.error(`[Kontrol Merkezi] Geçmiş borç kapatma hatası (${debt.id}): ${e.message}`);
          }
        }
      }
    }).catch(async (err) => {
      logger.error(`autoCharge hatası (blacklist-exit ${log.plateNumber}): ${err.message}`);
      try {
        await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'PAYMENT_PENDING' } });
      } catch (_) {}
      req.io?.to(`branch:${log.branchId}`).emit('payment-failed', {
        vehicleLogId, plateNumber: log.plateNumber, amount: newTotal, branchId: log.branchId, error: err.message,
      });
    });

    res.json({ success: true, vehicleLogId, totalAmount: newTotal, pastDebtSum });
  } catch (err) { next(err); }
});

router.post('/barrier/close', async (req, res, next) => {
  try {
    const { cameraId, reason } = req.body;
    if (!cameraId) return res.status(400).json({ error: 'cameraId gerekli' });

    const camera = await prisma.camera.findUnique({
      where: { id: cameraId },
      include: { branch: true },
    });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

    const isapi = new HikvisionISAPI(camera);
    const closeResult = await isapi.closeAlarmOutput();

    if (!closeResult) {
      return res.status(502).json({ success: false, error: `Bariyer kapatılamadı: ${camera.name} — kameraya erişilemedi` });
    }

    SystemLogService.info('SYSTEM', `Uzaktan bariyer kapatıldı: ${camera.name} (${camera.branch.name})`, {
      cameraId, reason, operatorId: req.user.id, operatorName: req.user.name,
    }, { branchId: camera.branchId });

    res.json({ success: true, message: 'Bariyer kapatıldı' });
  } catch (err) {
    next(err);
  }
});

// ========== ZORLA ÇIKIŞ ==========
router.post('/force-exit', async (req, res, next) => {
  try {
    const { vehicleLogId, reason } = req.body;
    if (!vehicleLogId) return res.status(400).json({ error: 'vehicleLogId gerekli' });
    if (!reason || reason.trim().length < 5) return res.status(400).json({ error: 'Zorla çıkış sebebi zorunludur (en az 5 karakter)' });

    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true, camera: true },
    });
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    if (!['PARKED', 'EXITING', 'PAYMENT_PENDING'].includes(vehicleLog.status)) return res.status(400).json({ error: 'Araç zaten çıkış yapmış' });

    // Kaybedilen tutar hesapla
    const lostAmount = vehicleLog.amount ? parseFloat(vehicleLog.amount) : 0;

    // Araç kaydını EXITED yap
    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: {
        status: 'EXITED',
        exitTime: new Date(),
        amount: 0,
        notes: `Zorla çıkış (Operatör: ${req.user.name}) - Sebep: ${reason.trim()} - Kayıp: ₺${lostAmount}`,
      },
    });

    // Ücretsiz ödeme kaydı
    await prisma.payment.create({
      data: {
        branchId: vehicleLog.branchId,
        vehicleLogId,
        amount: 0,
        paymentMethod: 'FREE',
        status: 'COMPLETED',
        paidAt: new Date(),
        description: `Zorla çıkış - ${vehicleLog.plateNumber} (Operatör: ${req.user.name}) - Kayıp: ₺${lostAmount}`,
      },
    });

    // Çıkış kamerasının bariyerini aç (varsa)
    const exitCamera = await prisma.camera.findFirst({
      where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
    });
    let barrierOpened = false;
    if (exitCamera) {
      try {
        const isapi = new HikvisionISAPI(exitCamera);
        barrierOpened = await isapi.triggerAlarmOutput();
        if (!barrierOpened) {
          logger.warn(`[Kontrol Merkezi] Zorla çıkış bariyer açılamadı: ${exitCamera.name} — kameraya erişilemedi`);
        }
      } catch (barrierErr) {
        logger.warn(`[Kontrol Merkezi] Zorla çıkış bariyer hatası: ${barrierErr.message}`);
      }
    }

    // Doluluk güncelle
    req.io?.emit('occupancy-update', { branchId: vehicleLog.branchId });
    req.io?.to(`branch:${vehicleLog.branchId}`).emit('vehicle-exit', {
      vehicleLogId,
      plateNumber: vehicleLog.plateNumber,
      branchId: vehicleLog.branchId,
      branchName: vehicleLog.branch.name,
      forced: true,
    });

    // Önceki PAYMENT_FAILED / BARRIER_ERROR uyarılarını otomatik çöz (araç çıktı)
    try {
      await AlertService.autoResolveByPlate(vehicleLog.plateNumber, `Zorla çıkış yapıldı (Operatör: ${req.user.name})`, req.io);
    } catch (_) {}

    // Zorla çıkış kaydını history'de tutmak için doğrudan RESOLVED olarak oluştur
    try {
      await prisma.operatorAlert.create({
        data: {
          branchId: vehicleLog.branchId,
          type: 'FORCE_EXIT',
          severity: 'WARNING',
          title: `Zorla çıkış: ${vehicleLog.plateNumber} (₺${lostAmount} kayıp)`,
          details: { vehicleLogId, lostAmount, reason: reason.trim(), operatorName: req.user.name },
          plateNumber: vehicleLog.plateNumber,
          cameraId: exitCamera?.id,
          status: 'RESOLVED',
          resolvedBy: req.user.id,
          resolvedAt: new Date(),
          resolution: `Zorla çıkış: ${reason.trim()}`,
        },
      });
    } catch (_) {}

    SystemLogService.info('VEHICLE', `Zorla çıkış: ${vehicleLog.plateNumber} (${vehicleLog.branch.name}) - Kayıp: ₺${lostAmount} - Operatör: ${req.user.name} - Sebep: ${reason.trim()}`, {
      vehicleLogId, plateNumber: vehicleLog.plateNumber, lostAmount, reason: reason.trim(),
      operatorId: req.user.id, operatorName: req.user.name,
    }, { branchId: vehicleLog.branchId });

    logger.warn(`[Kontrol Merkezi] ZORLA ÇIKIŞ: ${vehicleLog.plateNumber} - Kayıp: ₺${lostAmount} - Operatör: ${req.user.name} - Sebep: ${reason.trim()}`);
    const barrierMsg = exitCamera ? (barrierOpened ? '' : ' (UYARI: Bariyer açılamadı — kameraya erişilemedi)') : ' (Çıkış kamerası bulunamadı)';
    res.json({ success: true, message: `${vehicleLog.plateNumber} zorla çıkış yapıldı (₺${lostAmount} kayıp)${barrierMsg}`, barrierOpened });
  } catch (err) {
    next(err);
  }
});

// ========== PLAKA DÜZELTME (aktif araç) ==========
router.put('/edit-plate', async (req, res, next) => {
  try {
    const { vehicleLogId, newPlateNumber } = req.body;
    if (!vehicleLogId || !newPlateNumber) return res.status(400).json({ error: 'vehicleLogId ve newPlateNumber gerekli' });

    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true },
    });
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    if (!['PARKED', 'EXITING', 'PAYMENT_PENDING'].includes(vehicleLog.status)) return res.status(400).json({ error: 'Sadece park halindeki araçların plakası düzenlenebilir' });

    const trimmedPlate = newPlateNumber.trim().toUpperCase();

    // Aynı plaka ile park halinde başka araç var mı?
    const existing = await prisma.vehicleLog.findFirst({
      where: { plateNumber: trimmedPlate, status: { in: ['PARKED', 'EXITING', 'PAYMENT_PENDING'] }, id: { not: vehicleLogId } },
    });
    if (existing) return res.status(400).json({ error: `${trimmedPlate} plakası ile zaten park halinde bir araç var` });

    const oldPlate = vehicleLog.plateNumber;
    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: {
        plateNumber: trimmedPlate,
        originalPlateNumber: vehicleLog.originalPlateNumber || oldPlate,
        notes: `${vehicleLog.notes || ''} | Plaka düzeltildi: ${oldPlate} → ${trimmedPlate} (Operatör: ${req.user.name})`.trim(),
      },
    });

    // Socket bildirim
    req.io?.to(`branch:${vehicleLog.branchId}`).emit('plate-edited', {
      vehicleLogId,
      oldPlateNumber: oldPlate,
      newPlateNumber: trimmedPlate,
      branchId: vehicleLog.branchId,
    });

    SystemLogService.info('VEHICLE', `Plaka düzeltildi: ${oldPlate} → ${trimmedPlate} (${vehicleLog.branch.name})`, {
      vehicleLogId, oldPlateNumber: oldPlate, newPlateNumber: trimmedPlate,
      operatorId: req.user.id, operatorName: req.user.name,
    }, { branchId: vehicleLog.branchId });

    logger.info(`[Kontrol Merkezi] Plaka düzeltildi: ${oldPlate} → ${trimmedPlate} - Operatör: ${req.user.name}`);
    res.json({ success: true, message: `Plaka düzeltildi: ${oldPlate} → ${trimmedPlate}` });
  } catch (err) {
    next(err);
  }
});

// ========== ÖDEME YENİDEN GÖNDERİM ==========
router.post('/retry-payment', async (req, res, next) => {
  try {
    const { vehicleLogId, gateId: requestGateId } = req.body;
    if (!vehicleLogId) return res.status(400).json({ error: 'vehicleLogId gerekli' });

    // Durum kontrolü: EXITED olan araç retry edilemez. PARKED ise PAYMENT_PENDING yap.
    // autoCharge konkürensi: service kendi içinde _activeCharges ile korunuyor
    let lockResult = await prisma.vehicleLog.updateMany({
      where: { id: vehicleLogId, status: 'PARKED' },
      data: { status: 'PAYMENT_PENDING', updatedAt: new Date() },
    });
    if (lockResult.count === 0) {
      const existing = await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId } });
      if (!existing) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
      if (existing.status === 'EXITED') return res.status(400).json({ error: 'Araç zaten çıkış yapmış' });
      if (existing.status !== 'PAYMENT_PENDING' && existing.status !== 'EXITING') {
        return res.status(400).json({ error: `Araç durumu uygun değil: ${existing.status}` });
      }
      // Önce mevcut autoCharge'ı iptal et (varsa), sonra yeni başlatılacak
      const { PaymentService: _PS } = require('../services/payment.service');
      _PS.cancelAutoCharge(vehicleLogId);
      // Plakanın açık PAYMENT_FAILED alert'lerini çöz (ses tekrarlanmasın)
      if (existing.plateNumber) {
        AlertService.autoResolveByPlate(existing.plateNumber, 'Operatör yeniden ödeme başlattı', req.io).catch(() => {});
      }
      // Eski autoCharge döngüsünün durması için kısa bekle
      await new Promise(r => setTimeout(r, 100));
      await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { updatedAt: new Date() } });
    }

    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true, camera: { include: { gate: true } }, payment: true },
    });

    if (vehicleLog.payment && vehicleLog.payment.status === 'COMPLETED') {
      // Status'u geri al
      await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'PARKED' } });
      return res.status(400).json({ error: 'Bu araç için ödeme zaten tamamlanmış' });
    }

    // Mevcut FAILED/PENDING ödeme varsa sil (yeniden deneme için)
    if (vehicleLog.payment && vehicleLog.payment.status !== 'COMPLETED') {
      await prisma.payment.delete({ where: { id: vehicleLog.payment.id } });
    }

    // Tutarı hesapla (vehicleLog.amount zaten varsa onu kullan, yoksa 0)
    const amount = vehicleLog.amount ? parseFloat(vehicleLog.amount) : 0;
    if (amount <= 0) return res.status(400).json({ error: 'Ödeme tutarı 0 veya hesaplanmamış' });

    // Çıkış kamerasını bul — öncelik: istekteki gateId > vehicleLog.camera > şubenin çıkış kamerası
    let exitCamera = null;
    if (requestGateId) {
      // Alert'teki kapıdan kamerayı bul (hatanın geldiği kapı)
      exitCamera = await prisma.camera.findFirst({
        where: { gateId: requestGateId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
        include: { gate: true },
      });
    }
    if (!exitCamera && vehicleLog.camera && ['EXIT', 'BOTH'].includes(vehicleLog.camera.type)) {
      exitCamera = vehicleLog.camera;
    }
    if (!exitCamera) {
      exitCamera = await prisma.camera.findFirst({
        where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
        include: { gate: true },
      });
    }

    // Kara liste kontrolü — autoCharge'dan ÖNCE
    const blacklistedRetry = await prisma.blacklistedPlate.findFirst({
      where: {
        plateNumber: { equals: vehicleLog.plateNumber, mode: 'insensitive' },
        isActive: true,
        OR: [{ branchId: vehicleLog.branchId }, { branchId: null }],
      },
    });
    if (blacklistedRetry) {
      logger.warn(`[Kontrol Merkezi] retry-payment KARA LİSTE: ${vehicleLog.plateNumber} (${blacklistedRetry.reason}) — operatör onayı bekleniyor`);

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
        branchName: vehicleLog.branch?.name || '',
        gateId: exitCamera?.gateId || null,
        gateName: exitCamera?.gate?.name || null,
        cameraId: exitCamera?.id || null,
        cameraName: exitCamera?.name || null,
        amount,
        duration: vehicleLog.duration,
        entryTime: vehicleLog.entryTime,
        blacklistId: blacklistedRetry.id,
        reason: blacklistedRetry.reason,
        notes: blacklistedRetry.notes,
        isGlobal: !blacklistedRetry.branchId,
        pastDebts: pastDebts.map(d => ({
          id: d.id,
          amount: parseFloat(d.amount || 0),
          entryTime: d.entryTime,
          exitTime: d.exitTime,
          duration: d.duration,
          notes: d.notes,
        })),
        pastDebtTotal: pastDebts.reduce((s, d) => s + parseFloat(d.amount || 0), 0),
        source: 'retry',
        timestamp: new Date().toISOString(),
      });

      try {
        AlertService.createAlert({
          branchId: vehicleLog.branchId, type: 'BLACKLIST_EXIT', severity: 'CRITICAL',
          title: `Kara liste retry: ${vehicleLog.plateNumber} (₺${amount}) — onay bekleniyor`,
          plateNumber: vehicleLog.plateNumber, cameraId: exitCamera?.id || null, gateId: exitCamera?.gateId || null,
          details: { reason: blacklistedRetry.reason, vehicleLogId, amount, blacklistId: blacklistedRetry.id, source: 'retry' },
        }, req.io);
      } catch (_) {}

      SystemLogService.warn(
        'BLACKLIST',
        `retry-payment — operatör onayı bekleniyor: ${vehicleLog.plateNumber} (₺${amount})`,
        { reason: blacklistedRetry.reason, vehicleLogId, amount, source: 'retry' },
        { userId: req.user?.id, branchId: vehicleLog.branchId, action: 'EXIT_PENDING', entityType: 'BlacklistedPlate', entityId: blacklistedRetry.id }
      );

      return res.json({ success: true, blacklistAlert: true, message: `${vehicleLog.plateNumber} kara listede — operatör onayı bekleniyor` });
    }

    // Hemen yanıt dön — ödeme arka planda çalışsın (tek debit denemesi, ~12sn)
    res.json({ success: true, message: `${vehicleLog.plateNumber} ödeme gönderildi — kartı okutun` });

    const { PaymentService } = require('../services/payment.service');
    const operatorName = req.user?.name || 'Operatör';
    PaymentService.autoCharge({
      vehicleLogId,
      amount,
      branchId: vehicleLog.branchId,
      io: req.io,
      camera: exitCamera,
    }).then(async (result) => {
      if (result.success) {
        await AlertService.autoResolveByPlate(
          vehicleLog.plateNumber,
          `Ödeme yeniden gönderim ile çözüldü (₺${amount}) - Operatör: ${operatorName}`,
          req.io
        );
        SystemLogService.info('PAYMENT', `Ödeme yeniden gönderim başarılı: ${vehicleLog.plateNumber} (₺${amount})`, {
          vehicleLogId, plateNumber: vehicleLog.plateNumber, amount,
        }, { branchId: vehicleLog.branchId });
        logger.info(`[Kontrol Merkezi] Ödeme retry başarılı: ${vehicleLog.plateNumber} ₺${amount}`);
      }
    }).catch(async (err) => {
      try { await prisma.vehicleLog.updateMany({ where: { id: vehicleLogId, status: { in: ['PAYMENT_PENDING', 'EXITING'] } }, data: { status: 'PAYMENT_PENDING' } }); } catch (_) {}
      logger.warn(`[Kontrol Merkezi] Ödeme retry başarısız: ${vehicleLog.plateNumber} - ${err.message}`);
    });
  } catch (err) {
    try { await prisma.vehicleLog.updateMany({ where: { id: vehicleLogId, status: 'PAYMENT_PENDING' }, data: { status: 'PARKED' } }); } catch (_) {}
    next(err);
  }
});

// ========== ŞUBEDEKİ AKTİF ARAÇLAR ==========
router.get('/branch/:branchId/parked-vehicles', async (req, res, next) => {
  try {
    const { branchId } = req.params;
    const { search } = req.query;

    const where = { branchId, status: { in: ['PARKED', 'EXITING', 'PAYMENT_PENDING'] } };
    if (search) {
      where.plateNumber = { contains: search.toUpperCase() };
    }

    const vehicles = await prisma.vehicleLog.findMany({
      where,
      orderBy: { entryTime: 'desc' },
      take: 50,
      select: {
        id: true,
        plateNumber: true,
        originalPlateNumber: true,
        entryTime: true,
        amount: true,
        status: true,
        entryImageUrl: true,
        exitImageUrl: true,
        payment: { select: { id: true, status: true, amount: true } },
      },
    });

    res.json(vehicles.map(v => ({
      ...v,
      amount: v.amount ? parseFloat(v.amount) : null,
      paymentStatus: v.payment?.status || null,
      paymentAmount: v.payment ? parseFloat(v.payment.amount) : null,
    })));
  } catch (err) {
    next(err);
  }
});

// Frontend'den ödeme hatası bildirimi (ANPR sayfası kendi ödeme akışında hata alınca buraya bildirir)
router.post('/report-payment-failure', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId, plateNumber, amount, error, branchId } = req.body;
    if (!vehicleLogId) {
      return res.status(400).json({ error: 'vehicleLogId gerekli' });
    }

    // vehicleLog'dan eksik bilgileri çek
    const vLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      select: { plateNumber: true, branchId: true, cameraId: true, camera: { select: { gateId: true } } },
    });
    if (!vLog) {
      return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    }
    const resolvedPlate = plateNumber || vLog.plateNumber;
    const resolvedBranchId = branchId || vLog.branchId;

    // Çıkış kamerasını bul (hata hangi kapıdan geldiyse o kapı)
    let exitCameraId = vLog.cameraId;
    let exitGateId = vLog.camera?.gateId;
    if (!exitCameraId) {
      const exitCam = await prisma.camera.findFirst({
        where: { branchId: resolvedBranchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
        select: { id: true, gateId: true },
      });
      exitCameraId = exitCam?.id;
      exitGateId = exitCam?.gateId;
    }

    const alert = await AlertService.createAlert({
      branchId: resolvedBranchId,
      type: 'PAYMENT_FAILED',
      severity: 'CRITICAL',
      title: `Ödeme başarısız: ${resolvedPlate} (₺${amount || 0})`,
      details: { error: error || 'Bilinmeyen hata', vehicleLogId, source: 'anpr-page' },
      plateNumber: resolvedPlate,
      cameraId: exitCameraId,
      gateId: exitGateId,
    }, req.io);

    // Control center room'una da payment-failed event'i emit et
    req.io?.to('control-center').emit('payment-failed', {
      vehicleLogId,
      plateNumber: resolvedPlate,
      branchId: resolvedBranchId,
      branchName: alert?.branchName,
      amount: parseFloat(amount || 0),
      error: error || 'Bilinmeyen hata',
    });

    // Push bildirim — ödeme başarısız
    try {
      let branchName = alert?.branchName || '';
      if (!branchName) {
        const b = await prisma.branch.findUnique({ where: { id: resolvedBranchId }, select: { name: true } });
        branchName = b?.name || '';
      }
      const { PushService } = require('../services/push.service');
      PushService.notifyPaymentFailed(resolvedPlate, branchName, parseFloat(amount || 0));
    } catch (_) {}

    logger.warn(`[Kontrol Merkezi] Ödeme hatası bildirimi: ${resolvedPlate} - ${error}`);
    SystemLogService.error('PAYMENT', `Ödeme başarısız (ANPR): ${plateNumber}`, { amount: parseFloat(amount || 0), plateNumber, error }, { branchId: resolvedBranchId, userId: req.user?.id });

    res.json({ ok: true, alertId: alert?.id });
  } catch (err) {
    next(err);
  }
});

// ========== PLAKA OKUNAMADI — MANUEL GİRİŞ/ÇIKIŞ ==========
async function resolveExemption(input) {
  if (!input) return null;
  const where = typeof input === 'string' && /^[0-9a-f-]{36}$/i.test(input)
    ? { id: input }
    : { code: String(input).toUpperCase().replace(/\s+/g, '_').trim() };
  return prisma.exemptionType.findFirst({ where: { ...where, isActive: true } });
}

router.post('/manual-plate-action', async (req, res, next) => {
  try {
    const { alertId, plateNumber, action, cameraId, exemptionType, exemptionNote, entryAgeMinutes } = req.body;
    // action: 'entry' | 'exit' | 'retroactive-exit'
    if (!plateNumber || !action) return res.status(400).json({ error: 'plateNumber ve action gerekli' });
    if (!['entry', 'exit', 'retroactive-exit'].includes(action)) {
      return res.status(400).json({ error: 'action: entry, exit veya retroactive-exit olmalı' });
    }

    const resolvedExemption = await resolveExemption(exemptionType);
    const cleanExemptionNote = typeof exemptionNote === 'string' ? exemptionNote.trim().slice(0, 500) : '';

    const plate = plateNumber.toUpperCase().replace(/\s/g, '').trim();
    if (plate.length < 3) return res.status(400).json({ error: 'Plaka en az 3 karakter olmalı' });

    // Kamera bilgisi al (branchId için)
    let branchId;
    let camera;
    if (cameraId) {
      camera = await prisma.camera.findUnique({ where: { id: cameraId }, include: { branch: true, gate: true } });
      if (camera) branchId = camera.branchId;
    }
    if (!branchId && alertId) {
      const alert = await prisma.operatorAlert.findUnique({ where: { id: alertId } });
      if (alert) {
        branchId = alert.branchId;
        if (!camera && alert.cameraId) {
          camera = await prisma.camera.findUnique({ where: { id: alert.cameraId }, include: { branch: true, gate: true } });
        }
      }
    }
    if (!branchId) return res.status(400).json({ error: 'Şube belirlenemedi' });

    const PricingService = require('../services/pricing.service');

    if (action === 'entry') {
      // Zaten içeride mi?
      const existing = await prisma.vehicleLog.findFirst({
        where: { branchId, plateNumber: { equals: plate, mode: 'insensitive' }, status: 'PARKED' },
      });
      if (existing) return res.status(409).json({ error: 'Bu araç zaten park halinde' });

      // Abone kontrolü (branchId filtresi ile — başka şubedeki abone burada geçersiz)
      const subscriber = await prisma.subscriber.findFirst({
        where: { plateNumber: { equals: plate, mode: 'insensitive' }, branchId, status: 'ACTIVE', endDate: { gte: new Date() } },
        include: { tariff: true },
      });
      const isSubscriberActive = subscriber ? PricingService.isTimeWindowActive(subscriber.tariff, new Date()) : false;

      const freePlate = !isSubscriberActive ? await prisma.freePlate.findFirst({
        include: { exemptionType: true },
        where: { plateNumber: { equals: plate, mode: 'insensitive' }, isActive: true, OR: [{ branchId }, { branchId: null }] },
      }) : null;
      const isFree = isSubscriberActive || (!!freePlate && !freePlate.exemptionTypeId);

      const branchInfo = await prisma.branch.findUnique({ where: { id: branchId }, select: { capacity: true, name: true } });

      // ===== KAPASİTE KONTROLÜ =====
      if (branchInfo?.capacity > 0) {
        const parkedCount = await prisma.vehicleLog.count({
          where: { branchId, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
        });
        if (parkedCount >= branchInfo.capacity) {
          return res.status(409).json({ error: `Otopark kapasitesi dolu (${parkedCount}/${branchInfo.capacity})` });
        }
      }
      // ===== /KAPASİTE KONTROLÜ =====

      const hourlyTariff = await prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true } });

      const vehicleLog = await prisma.vehicleLog.create({
        data: {
          branchId, plateNumber: plate, isSubscriber: isSubscriberActive,
          subscriberId: isSubscriberActive ? subscriber?.id : null,
          tariffId: isSubscriberActive ? subscriber?.tariffId : hourlyTariff?.id,
          status: 'PARKED',
          notes: `Kontrol merkezi manuel giriş (Operatör: ${req.user.name})`,
        },
        include: { branch: { select: { name: true } } },
      });

      // Giriş bariyeri aç
      let barrierOpened = false;
      const entryCamera = camera?.type === 'ENTRY' || camera?.type === 'BOTH'
        ? camera
        : await prisma.camera.findFirst({ where: { branchId, type: 'ENTRY', isActive: true } });
      if (entryCamera) {
        try {
          const isapi = new HikvisionISAPI(entryCamera);
          barrierOpened = await isapi.triggerAlarmOutput();
          if (!barrierOpened) {
            logger.warn(`[Kontrol Merkezi] Manuel giriş bariyer açılamadı: ${plate} — kameraya erişilemedi`);
          }
        } catch (barrierErr) {
          logger.warn(`[Kontrol Merkezi] Manuel giriş bariyer hatası: ${plate} — ${barrierErr.message}`);
        }
      }

      req.io?.to(`branch:${branchId}`).emit('vehicle-entry', vehicleLog);
      req.io?.emit('occupancy-update', { branchId });

      SystemLogService.info('VEHICLE', `Manuel giriş (Kontrol Merkezi): ${plate}`, {
        plateNumber: plate, isSubscriber: isSubscriberActive, isFree,
        operatorId: req.user.id, operatorName: req.user.name,
      }, { branchId, userId: req.user?.id });

      // Alert'i çöz
      if (alertId) {
        try {
          await AlertService.resolveAlert(alertId, req.user.id, `Manuel giriş yapıldı: ${plate}`, req.io);
        } catch (_) {}
      }

      const barrierMsg = entryCamera ? (barrierOpened ? '' : ' (UYARI: Bariyer açılamadı)') : '';
      res.json({ success: true, action: 'entry', message: `${plate} giriş kaydedildi${barrierMsg}`, vehicleLog, barrierOpened });

    } else if (action === 'retroactive-exit') {
      // Geriye dönük giriş + hemen çıkış
      // ÖNEMLİ: now ve retroactiveEntry'i AYNI ANDA hesapla, processExit'e de aynı now'ı geç.
      // Aksi halde DB yazma süresi (200-500ms) duration'ı 1 dk yukarı bracket atlatabiliyor.
      const minutesBack = Math.max(1, Math.min(parseInt(entryAgeMinutes || 15, 10), 48 * 60));
      const retroNow = new Date();
      const retroactiveEntry = new Date(retroNow.getTime() - minutesBack * 60 * 1000);

      // Zaten içeride mi?
      const existing = await prisma.vehicleLog.findFirst({
        where: { branchId, plateNumber: { equals: plate, mode: 'insensitive' }, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
      });
      if (existing) return res.status(409).json({ error: 'Bu araç zaten park halinde, normal çıkış akışını kullanın' });

      // Abone & ücretsiz plaka kontrolleri (girişteki ile aynı mantık)
      const subscriber = await prisma.subscriber.findFirst({
        where: { plateNumber: { equals: plate, mode: 'insensitive' }, branchId, status: 'ACTIVE', endDate: { gte: retroactiveEntry } },
        include: { tariff: true },
      });
      const isSubscriberActive = subscriber ? PricingService.isTimeWindowActive(subscriber.tariff, retroactiveEntry) : false;

      const fp = !isSubscriberActive ? await prisma.freePlate.findFirst({
        include: { exemptionType: true },
        where: { plateNumber: { equals: plate, mode: 'insensitive' }, isActive: true, OR: [{ branchId }, { branchId: null }] },
      }) : null;

      const hourlyTariff = await prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true } });

      const created = await prisma.vehicleLog.create({
        data: {
          branchId,
          plateNumber: plate,
          entryTime: retroactiveEntry,
          isSubscriber: isSubscriberActive,
          subscriberId: isSubscriberActive ? subscriber?.id : null,
          tariffId: isSubscriberActive ? subscriber?.tariffId : hourlyTariff?.id,
          status: 'PARKED',
          notes: `Geriye dönük giriş (${minutesBack}dk önce)`,
        },
        include: { tariff: { include: { timeRules: { where: { isActive: true } } } }, subscriber: true },
      });

      SystemLogService.warn('VEHICLE', `Geriye dönük giriş: ${plate} (${minutesBack}dk)`, {
        plateNumber: plate, minutesBack, operatorId: req.user.id, operatorName: req.user.name,
      }, { branchId, userId: req.user?.id });

      // Giriş fotoğrafını kaydet (giriş kamerasından anlık)
      try {
        const entryCamera = await prisma.camera.findFirst({
          where: { branchId, type: { in: ['ENTRY', 'BOTH'] }, isActive: true },
        });
        if (entryCamera) {
          const { captureEntry } = require('../services/snapshot.service');
          captureEntry(created.id, entryCamera, plate);
        }
      } catch (_) {}

      // FreePlate discount'ını dinamik helper'dan çöz
      let retroFpFree = false;
      let retroFpDiscount = 0;
      if (fp) {
        const { getFreePlateDiscount } = require('../services/exemption.service');
        const d = await getFreePlateDiscount(fp);
        retroFpFree = d.isFree;
        retroFpDiscount = d.freeMinutes;
      }

      // Çıkış akışını ortak helper ile tamamla — entry hesaplamasındaki retroNow'u geçir
      const result = await processExit({
        vehicleLog: created, plate, branchId, camera, now: retroNow,
        resolvedExemption, exemptionNote: cleanExemptionNote,
        fpBeforeExemption: fp, freePlateDiscountMinutes: retroFpDiscount,
        isFreeBase: isSubscriberActive || retroFpFree,
        user: req.user, req, alertId,
      });

      return res.json({
        success: true, action: 'retroactive-exit',
        message: `${plate} geriye dönük çıkış tamamlandı (${minutesBack}dk)`,
        vehicleLogId: created.id,
        ...result,
      });

    } else {
      // EXIT — park halindeki aracı bul
      const vehicleLog = await prisma.vehicleLog.findFirst({
        where: { branchId, plateNumber: { equals: plate, mode: 'insensitive' }, status: 'PARKED' },
        include: { tariff: { include: { timeRules: { where: { isActive: true } } } }, subscriber: true },
      });
      if (!vehicleLog) return res.status(404).json({ error: `${plate} plakası bu şubede park halinde bulunamadı` });

      let isFreeBase = vehicleLog.isSubscriber;
      let freePlateDiscountMinutes = 0;
      let fpBeforeExemption = null;
      if (!isFreeBase) {
        fpBeforeExemption = await prisma.freePlate.findFirst({
        include: { exemptionType: true },
          where: { plateNumber: { equals: plate, mode: 'insensitive' }, isActive: true, OR: [{ branchId }, { branchId: null }] },
        });
        if (fpBeforeExemption) {
          const { getFreePlateDiscount } = require('../services/exemption.service');
          const d = await getFreePlateDiscount(fpBeforeExemption);
          if (d.isFree) isFreeBase = true;
          else freePlateDiscountMinutes = d.freeMinutes;
        }
      }

      const result = await processExit({
        vehicleLog, plate, branchId, camera, now: new Date(),
        resolvedExemption, exemptionNote: cleanExemptionNote,
        fpBeforeExemption, freePlateDiscountMinutes, isFreeBase,
        user: req.user, req, alertId,
      });

      return res.json({
        success: true, action: 'exit',
        message: result.requiresPayment
          ? `${plate} çıkış — ₺${result.amount} ödeme bekliyor`
          : `${plate} çıkış tamamlandı${result.barrierOpened ? '' : (result.barrierAttempted ? ' (UYARI: Bariyer açılamadı)' : '')}`,
        vehicleLogId: vehicleLog.id,
        ...result,
      });
    }
  } catch (err) {
    next(err);
  }
});

/**
 * Manuel / geriye dönük çıkış akışının ortak bloğu
 * - Ücret hesaplama (abonelik + ücretsiz plaka + istisna + araç yıkama)
 * - vehicleLog güncelleme
 * - Payment kaydı (ücret 0 veya istisna ise FREE)
 * - Bariyer açma (ödeme gerekmiyorsa)
 * - SystemLog
 */
async function processExit({ vehicleLog, plate, branchId, camera, now, resolvedExemption, exemptionNote, fpBeforeExemption, freePlateDiscountMinutes, isFreeBase, user, req, alertId }) {
  const PricingService = require('../services/pricing.service');
  const { CarWashService } = require('../services/car-wash.service');

  // Süre hesabı: ms farkını dakikaya çevir, 1 saniyenin altındaki sızıntıyı yuvarla.
  // Math.ceil agresifti — operatörün "1 saat" seçimi 60.001 dk olunca bracket atlatıyordu.
  const diffMs = now - new Date(vehicleLog.entryTime);
  const diffMinutes = diffMs / 60000;
  // Eğer diff bir tam dakikaya çok yakınsa (1 sn altı) tam dakika kabul et — manuel/retroaktif çıkışlardaki ms slip'i nötrle.
  const fractional = diffMinutes - Math.floor(diffMinutes);
  const durationMinutes = (fractional < 0.0167)  // 1 saniye = 1/60 dk ≈ 0.0167
    ? Math.floor(diffMinutes)
    : Math.ceil(diffMinutes);

  // İstisna kural ezme
  let isFree = isFreeBase;
  let effectiveDiscountMinutes = freePlateDiscountMinutes;
  if (resolvedExemption) {
    if (resolvedExemption.freeMinutes === 0) {
      isFree = true;
    } else {
      effectiveDiscountMinutes = Math.max(effectiveDiscountMinutes, resolvedExemption.freeMinutes);
    }
  }

  // Araç yıkama indirimi (sadece istisna ile tamamen muaf değilse)
  const carWashDiscount = !isFree ? await CarWashService.findActiveDiscount(plate, branchId) : null;

  let amount = 0;
  if (!isFree && vehicleLog.tariff) {
    const totalDiscountMinutes = (carWashDiscount?.freeMinutes || 0) + effectiveDiscountMinutes;
    if (totalDiscountMinutes > 0) {
      amount = await PricingService.calculateAmountWithDiscount(vehicleLog.tariff, vehicleLog.entryTime, now, vehicleLog.vehicleType, totalDiscountMinutes);
    } else {
      amount = await PricingService.calculateAmount(vehicleLog.tariff, vehicleLog.entryTime, now);
    }
  }
  if (carWashDiscount) await CarWashService.applyDiscount(carWashDiscount.id, vehicleLog.id);

  const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { paymentEnabled: true } });
  const paymentEnabled = branch?.paymentEnabled === true;
  const requiresPayment = !isFree && amount > 0 && paymentEnabled;

  // vehicleLog notes — mevcut notları koru + istisna bilgisini append et
  const existingNotes = vehicleLog.notes ? `${vehicleLog.notes} | ` : '';
  const exemptionTag = resolvedExemption
    ? `[İstisna: ${resolvedExemption.label}${exemptionNote ? ` — ${exemptionNote}` : ''}]`
    : '';
  const exitTag = `Manuel çıkış`;
  const newNotes = `${existingNotes}${exitTag}${exemptionTag ? ' ' + exemptionTag : ''}`;

  const updated = await prisma.vehicleLog.update({
    where: { id: vehicleLog.id },
    data: {
      exitTime: now, duration: durationMinutes, amount,
      status: requiresPayment ? 'PAYMENT_PENDING' : 'EXITED',
      notes: newNotes,
    },
  });

  // Çıkış fotoğrafını kaydet (retroactive/manuel çıkışta da)
  try {
    const exitCamera = camera || await prisma.camera.findFirst({
      where: { branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
      include: { branch: true, gate: true },
    });
    if (exitCamera) {
      const { captureExit } = require('../services/snapshot.service');
      captureExit(vehicleLog.id, exitCamera, plate);
    }
  } catch (_) {}

  // requiresPayment: PENDING Payment kaydı OLUŞTURMA — vehicleLog.status PAYMENT_PENDING yeterli
  // Payment kaydı sadece gerçek ödeme geldiğinde (recordExternalPayment) oluşturulacak

  // Ücret 0 veya istisna varsa Payment kaydı oluştur
  if (!requiresPayment) {
    try {
      await prisma.payment.create({
        data: {
          branchId: vehicleLog.branchId,
          vehicleLogId: vehicleLog.id,
          amount: 0,
          paymentMethod: 'FREE',
          status: 'COMPLETED',
          paidAt: now,
          description: resolvedExemption
            ? `Manuel çıkış — İstisna: ${resolvedExemption.label} (Operatör: ${user.name})${exemptionNote ? ' — ' + exemptionNote : ''}`
            : `Manuel çıkış — Ücretsiz (Operatör: ${user.name})`,
        },
      });
    } catch (_) {}
  }

  req.io?.to(`branch:${branchId}`).emit('vehicle-exit', {
    ...updated, durationMinutes, requiresPayment,
  });

  if (requiresPayment) {
    req.io?.to(`branch:${branchId}`).emit('payment-required', {
      vehicleLogId: vehicleLog.id, plateNumber: plate, amount: parseFloat(amount), branchId,
    });

    // Otomatik ödeme başlat — normal ANPR çıkışı gibi validatöre debit gönderilir.
    // 16AUP648 olayının önlemi: operatörün "Ödeme Al" tıklamasını beklemeyelim,
    // validatör komut almadan kart okutulursa yanlış müşteri tahsil edilir.
    try {
      const { PaymentService } = require('../services/payment.service');
      const exitCamera = camera?.type === 'EXIT' || camera?.type === 'BOTH'
        ? camera
        : await prisma.camera.findFirst({
            where: { branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
            include: { gate: true },
          });
      PaymentService.autoCharge({
        vehicleLogId: vehicleLog.id,
        amount: parseFloat(amount),
        branchId,
        io: req.io,
        camera: exitCamera,
      }).catch(err => logger.warn(`[processExit] autoCharge hatası: ${plate} — ${err.message}`));
    } catch (e) {
      logger.warn(`[processExit] autoCharge başlatılamadı: ${plate} — ${e.message}`);
    }
  }

  req.io?.emit('occupancy-update', { branchId });

  // Ödeme gerekmiyorsa çıkış bariyeri aç
  let barrierOpened = false;
  let barrierAttempted = false;
  if (!requiresPayment) {
    const exitCamera = camera?.type === 'EXIT' || camera?.type === 'BOTH'
      ? camera
      : await prisma.camera.findFirst({ where: { branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true } });
    if (exitCamera) {
      barrierAttempted = true;
      try {
        const isapi = new HikvisionISAPI(exitCamera);
        barrierOpened = await isapi.triggerAlarmOutput();
        if (!barrierOpened) {
          logger.warn(`[Kontrol Merkezi] Manuel çıkış bariyer açılamadı: ${plate} — kameraya erişilemedi`);
        }
      } catch (barrierErr) {
        logger.warn(`[Kontrol Merkezi] Manuel çıkış bariyer hatası: ${plate} — ${barrierErr.message}`);
      }
    }
  }

  const logLevel = resolvedExemption ? 'warn' : 'info';
  SystemLogService[logLevel]('VEHICLE', `Manuel çıkış (Kontrol Merkezi): ${plate} (${durationMinutes}dk, ₺${amount})${resolvedExemption ? ` [İstisna: ${resolvedExemption.label}]` : ''}`, {
    plateNumber: plate, durationMinutes, amount: parseFloat(amount), requiresPayment,
    exemptionCode: resolvedExemption?.code || null,
    exemptionLabel: resolvedExemption?.label || null,
    exemptionNote,
    operatorId: user.id, operatorName: user.name,
  }, { branchId, userId: user?.id });

  // Alert'i çöz
  if (alertId) {
    try {
      await AlertService.resolveAlert(alertId, user.id, `Manuel çıkış yapıldı: ${plate} (₺${amount})`, req.io);
    } catch (_) {}
  }

  return {
    amount: parseFloat(amount),
    requiresPayment,
    durationMinutes,
    barrierOpened,
    barrierAttempted,
    exemptionApplied: resolvedExemption?.code || null,
    exemptionLabel: resolvedExemption?.label || null,
  };
}

// ========== TEST: Alert simülasyonu (geliştirme amaçlı) ==========
router.post('/test-alert', authenticate, async (req, res) => {
  const { type = 'BARRIER_ERROR', plateNumber = '25TEST999', severity = 'CRITICAL', branchId } = req.body;

  // branchId verilmediyse ilk şubeyi kullan
  const branch = branchId
    ? await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true, name: true } })
    : await prisma.branch.findFirst({ select: { id: true, name: true } });

  if (!branch) return res.status(400).json({ error: 'Şube bulunamadı' });

  // Test için şubenin ilk kamerasını bul
  const testCamera = await prisma.camera.findFirst({
    where: { branchId: branch.id, isActive: true },
    select: { id: true, gateId: true, name: true },
  });

  const titles = {
    BARRIER_ERROR: `Bariyer hatası: ${plateNumber}`,
    PAYMENT_FAILED: `Ödeme başarısız: ${plateNumber} (₺5.00)`,
    PLATE_UNREADABLE: `Plaka okunamadı`,
  };

  const alert = await AlertService.createAlert({
    branchId: branch.id,
    type,
    severity,
    title: titles[type] || `Test uyarı: ${type}`,
    details: { test: true, vehicleLogId: 'test-vlog' },
    plateNumber: type === 'PLATE_UNREADABLE' ? null : plateNumber,
    cameraId: testCamera?.id,
    gateId: testCamera?.gateId,
  }, req.io);

  // payment-failed event'i de gönder (frontend'in her iki kanaldan da alabilmesi için)
  if (type === 'PAYMENT_FAILED') {
    req.io?.to('control-center').emit('payment-failed', {
      vehicleLogId: null,
      plateNumber,
      branchId: branch.id,
      branchName: alert?.branchName || branch.name,
      amount: 5,
      error: 'Test simülasyonu',
    });
  }

  if (type === 'BARRIER_ERROR') {
    req.io?.to('control-center').emit('barrier-error', {
      plateNumber,
      branchId: branch.id,
      branchName: alert?.branchName || branch.name,
      cameraId: testCamera?.id,
      cameraName: testCamera?.name || 'Test Kamera',
      gateId: testCamera?.gateId,
      direction: 'exit',
    });
  }

  res.json({ ok: true, alertId: alert?.id, branchName: alert?.branchName || branch.name });
});

// ========== UYARI GEÇMİŞİ (ALERT HISTORY) ==========
router.get('/alerts/history', async (req, res, next) => {
  try {
    const {
      startDate, endDate, branchId, type, operatorId,
      limit = '50', offset = '0',
    } = req.query;

    const where = { status: 'RESOLVED' };

    // Tarih filtresi
    if (startDate || endDate) {
      where.resolvedAt = {};
      if (startDate) where.resolvedAt.gte = new Date(`${startDate}T00:00:00`);
      if (endDate) where.resolvedAt.lte = new Date(`${endDate}T23:59:59`);
    }
    if (branchId) where.branchId = branchId;
    if (type) where.type = type;
    if (operatorId) where.resolvedBy = operatorId;

    const [alerts, total] = await Promise.all([
      prisma.operatorAlert.findMany({
        where,
        orderBy: { resolvedAt: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.operatorAlert.count({ where }),
    ]);

    // Branch ve operatör isimlerini toplu çek
    const branchIds = [...new Set(alerts.map(a => a.branchId))];
    const operatorIds = [...new Set(alerts.map(a => a.resolvedBy).filter(Boolean))];
    const claimerIds = [...new Set(alerts.map(a => a.claimedBy).filter(Boolean))];
    const allUserIds = [...new Set([...operatorIds, ...claimerIds])];

    const [branches, users] = await Promise.all([
      prisma.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } }),
      allUserIds.length > 0
        ? prisma.user.findMany({ where: { id: { in: allUserIds } }, select: { id: true, name: true } })
        : [],
    ]);

    const branchMap = Object.fromEntries(branches.map(b => [b.id, b.name]));
    const userMap = Object.fromEntries(users.map(u => [u.id, u.name]));

    const enriched = alerts.map(a => ({
      ...a,
      branchName: branchMap[a.branchId] || '?',
      resolvedByName: a.resolvedBy === 'SYSTEM' ? 'Sistem (Otomatik)' : (userMap[a.resolvedBy] || a.resolvedBy || '-'),
      claimedByName: userMap[a.claimedBy] || a.claimedBy || null,
      lostAmount: a.type === 'FORCE_EXIT' ? (a.details?.lostAmount || 0) : null,
      duration: a.resolvedAt && a.createdAt
        ? Math.round((new Date(a.resolvedAt) - new Date(a.createdAt)) / 60000)
        : null,
    }));

    // Toplam istatistikler
    const statsWhere = { ...where };
    const [totalResolved, totalForceExit, forceExitAlerts] = await Promise.all([
      prisma.operatorAlert.count({ where: statsWhere }),
      prisma.operatorAlert.count({ where: { ...statsWhere, type: 'FORCE_EXIT' } }),
      prisma.operatorAlert.findMany({
        where: { ...statsWhere, type: 'FORCE_EXIT' },
        select: { details: true },
      }),
    ]);

    const totalLostAmount = forceExitAlerts.reduce((sum, a) => sum + (a.details?.lostAmount || 0), 0);

    // Tip bazlı dağılım
    const typeCounts = {};
    const typeCountsRaw = await prisma.operatorAlert.groupBy({
      by: ['type'],
      where: statsWhere,
      _count: { id: true },
    });
    typeCountsRaw.forEach(t => { typeCounts[t.type] = t._count.id; });

    res.json({
      alerts: enriched,
      total,
      stats: {
        totalResolved,
        totalForceExit,
        totalLostAmount: Math.round(totalLostAmount * 100) / 100,
        typeCounts,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Operatör listesi (filtre dropdown için)
router.get('/operators', async (req, res, next) => {
  try {
    const operators = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'MANAGER', 'OPERATOR'] } },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
    res.json(operators);
  } catch (err) {
    next(err);
  }
});

// ========== AUTOCHARGE İPTAL / İSTİSNA UYGULAMA ==========

// autoCharge'ı iptal et (istisna modalı açıldığında çağrılır)
// TEST: Tüm aktif autoCharge'ları iptal et (validatörü temizle)
router.post('/cancel-all-autocharges', authenticate, async (req, res, next) => {
  try {
    const { PaymentService } = require('../services/payment.service');
    const SerialBridgeClient = require('../services/serial-bridge-client.service');
    const { branchId } = req.body;

    // Aktif autoCharge'ları iptal et
    const cancelledIds = PaymentService.cancelAllAutoCharges();
    for (const vid of cancelledIds) {
      try {
        const vl = await prisma.vehicleLog.findUnique({ where: { id: vid }, select: { branchId: true, plateNumber: true } });
        if (vl) {
          req.io?.to(`branch:${vl.branchId}`).emit('payment-failed', {
            vehicleLogId: vid, plateNumber: vl.plateNumber,
            error: 'Validatör temizlendi', paused: true,
          });
        }
      } catch (_) {}
    }

    // branchId verilmişse doğrudan bridge'e CancelCommand gönder (aktif ödeme olmasa bile)
    if (branchId) {
      try {
        const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { serialBridgeUrl: true } });
        if (branch?.serialBridgeUrl) {
          await SerialBridgeClient.cancelCommand(branch.serialBridgeUrl);
          logger.info(`[Validatör] CancelCommand gönderildi: ${branch.serialBridgeUrl}`);
        }
      } catch (_) {}
    }

    logger.info(`[Validatör] ${cancelledIds.length} aktif autoCharge iptal edildi — validatör temizlendi`);
    res.json({ success: true, cancelled: cancelledIds.length, ids: cancelledIds });
  } catch (err) { next(err); }
});

router.post('/pause-autocharge', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId } = req.body;
    if (!vehicleLogId) return res.status(400).json({ error: 'vehicleLogId gerekli' });
    const { PaymentService } = require('../services/payment.service');
    const cancelled = PaymentService.cancelAutoCharge(vehicleLogId);
    // Frontend'e bildir — activePayments state'ini temizle
    try {
      const vl = await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId }, select: { branchId: true, plateNumber: true } });
      if (vl) {
        req.io?.to(`branch:${vl.branchId}`).emit('payment-failed', {
          vehicleLogId, plateNumber: vl.plateNumber, error: 'Operatör müdahalesi — ödeme duraklatıldı', paused: true,
        });
      }
    } catch (_) {}
    res.json({ success: true, cancelled });
  } catch (err) { next(err); }
});

// İstisna uygula + autoCharge'ı yeni tutarla yeniden başlat
router.post('/apply-exemption', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId, exemptionType, exemptionNote } = req.body;
    if (!vehicleLogId) return res.status(400).json({ error: 'vehicleLogId gerekli' });

    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true, camera: { include: { gate: true } }, tariff: { include: { timeRules: { where: { isActive: true } } } } },
    });
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });

    // İstisna seçilmemişse — hiçbir şey değiştirme, autoCharge'ı sıfırdan başlat (mevcut tutarla)
    if (!exemptionType || exemptionType === 'NONE') {
      const { PaymentService } = require('../services/payment.service');
      PaymentService.cancelAutoCharge(vehicleLogId);
      const currentAmount = Number(vehicleLog.amount || 0);
      if (currentAmount > 0) {
        const exitCamera = await prisma.camera.findFirst({ where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true }, include: { gate: true } });
        PaymentService.autoCharge({
          vehicleLogId, amount: currentAmount, branchId: vehicleLog.branchId, io: req.io, camera: exitCamera,
        }).catch(err => logger.warn(`[İstisna-İptal] autoCharge hatası: ${err.message}`));
      }
      logger.info(`[İstisna] ${vehicleLog.plateNumber} — istisna seçilmedi, autoCharge yeniden başlatıldı (₺${currentAmount})`);
      return res.json({ success: true, amount: currentAmount, exemption: null, status: 'PAYMENT_PENDING' });
    }

    // İstisna tipine göre yeni tutar hesapla
    let newAmount = 0;
    let exemptionLabel = 'İstisna';
    const exemption = await prisma.exemptionType.findFirst({ where: { code: exemptionType, isActive: true } });
    if (!exemption) {
      return res.status(400).json({ error: `Geçersiz istisna tipi: ${exemptionType}` });
    }
    exemptionLabel = exemption.label;
    if (exemption.freeMinutes === 0) {
      newAmount = 0; // Tam muafiyet
    } else {
      // Kısmi muafiyet — indirimli tutar hesapla
      const PricingService = require('../services/pricing.service');
      const entryTime = new Date(vehicleLog.entryTime);
      const exitTime = vehicleLog.exitTime ? new Date(vehicleLog.exitTime) : new Date();
      const tariff = vehicleLog.tariff || await prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true }, include: { timeRules: { where: { isActive: true } } } });
      if (tariff) {
        newAmount = await PricingService.calculateAmountWithDiscount(tariff, entryTime, exitTime, vehicleLog.vehicleType, exemption.freeMinutes);
      }
    }

    // DB güncelle
    const notes = vehicleLog.notes || '';
    const exemptionTag = `[İstisna: ${exemptionLabel}${exemptionNote ? ` — ${exemptionNote}` : ''} — Operatör: ${req.user?.name || 'Bilinmeyen'}]`;
    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { amount: newAmount, notes: notes ? `${notes} ${exemptionTag}` : exemptionTag },
    });

    // Aktif autoCharge'ı iptal et
    const { PaymentService } = require('../services/payment.service');
    PaymentService.cancelAutoCharge(vehicleLogId);

    // Yeni tutara göre işlem
    if (newAmount <= 0) {
      // Ücretsiz — direkt çıkış
      await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'EXITED' } });
      await prisma.payment.create({
        data: { branchId: vehicleLog.branchId, vehicleLogId, amount: 0, paymentMethod: 'FREE', status: 'COMPLETED', paidAt: new Date(), description: `İstisna: ${exemptionLabel}` },
      });
      // Bariyer aç
      const exitCamera = await prisma.camera.findFirst({ where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true }, include: { gate: true } });
      if (exitCamera) {
        try { const { HikvisionISAPI } = require('../services/hikvision.service'); const isapi = new HikvisionISAPI(exitCamera); await isapi.triggerAlarmOutput(); } catch (_) {}
      }
      req.io?.to(`branch:${vehicleLog.branchId}`).emit('payment-completed', { vehicleLogId, plateNumber: vehicleLog.plateNumber, amount: 0, barrierOpened: true, exemption: true });
      req.io?.emit('occupancy-update', { branchId: vehicleLog.branchId });

      logger.info(`[İstisna] ${vehicleLog.plateNumber} — ${exemptionLabel}, ₺0, çıkış yapıldı`);
      res.json({ success: true, amount: 0, exemption: exemptionLabel, status: 'EXITED' });
    } else {
      // İndirimli tutar — yeni autoCharge başlat
      const exitCamera = await prisma.camera.findFirst({ where: { branchId: vehicleLog.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true }, include: { gate: true } });
      PaymentService.autoCharge({
        vehicleLogId, amount: newAmount, branchId: vehicleLog.branchId, io: req.io, camera: exitCamera,
      }).catch(err => logger.warn(`[İstisna] autoCharge hatası: ${err.message}`));

      req.io?.to(`branch:${vehicleLog.branchId}`).emit('payment-waiting', { vehicleLogId, plateNumber: vehicleLog.plateNumber, amount: newAmount, message: `İstisna: ${exemptionLabel} — ₺${newAmount}` });

      logger.info(`[İstisna] ${vehicleLog.plateNumber} — ${exemptionLabel}, yeni tutar ₺${newAmount}, ödeme bekleniyor`);
      res.json({ success: true, amount: newAmount, exemption: exemptionLabel, status: 'PAYMENT_PENDING' });
    }
  } catch (err) { next(err); }
});

module.exports = router;
