// ============================================================
// vehicle.routes.js — araç giriş/çıkış kayıtları (şube izolasyonlu)
// Sistem yalnız izinli (free-plates) plakaların geçişini yönetir.
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch, branchFilter, assertBranchAccess } = require('../middleware/auth');
const { SystemLogService } = require('../services/systemLog.service');
const { HikvisionISAPI } = require('../services/hikvision.service');
const logger = require('../config/logger');

const ACTIVE_STATUSES = ['PARKED', 'EXITING', 'ENTRY_PENDING'];
const normalizePlate = (p) => String(p || '').toUpperCase().replace(/\s/g, '').trim();

/** Kayıtlara aynı şubedeki aktif izinli plaka bilgisini (isim, kurum, şirket) ekler. */
async function attachFreePlates(logs) {
  const plates = [...new Set(logs.map((l) => l.plateNumber))];
  const branches = [...new Set(logs.map((l) => l.branchId))];
  if (!plates.length) return logs.map((l) => ({ ...l, freePlate: null }));
  const freePlates = await prisma.freePlate.findMany({
    where: { isActive: true, plateNumber: { in: plates }, branchId: { in: branches } },
    select: {
      branchId: true, plateNumber: true, name: true, description: true,
      institution: { select: { name: true } },
      company: { select: { name: true } },
    },
  });
  const map = new Map(freePlates.map((fp) => [`${fp.branchId}::${fp.plateNumber}`, fp]));
  return logs.map((l) => ({ ...l, freePlate: map.get(`${l.branchId}::${l.plateNumber}`) || null }));
}

/** Şubenin ilgili yöndeki kamerasıyla bariyeri aç (arka plan, hata loglanır). */
function openBarrier(branchId, types, plate, label) {
  (async () => {
    try {
      const camera = await prisma.camera.findFirst({ where: { branchId, type: { in: types }, isActive: true } });
      if (!camera) return;
      const ok = await new HikvisionISAPI(camera).triggerAlarmOutput();
      logger.info(`[${label}] Bariyer ${ok ? 'açıldı' : 'açılamadı'}: ${plate} (${camera.ipAddress})`);
    } catch (err) {
      logger.error(`[${label}] Bariyer hatası: ${plate} — ${err.message}`);
    }
  })();
}

// Aktif (park halinde) araçlar
router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const where = { status: 'PARKED', ...branchFilter(req) };
    if (req.query.search) where.plateNumber = { equals: normalizePlate(req.query.search), mode: 'insensitive' };

    const vehicles = await prisma.vehicleLog.findMany({
      where,
      include: { branch: { select: { name: true } } },
      orderBy: { entryTime: 'desc' },
    });
    res.json(await attachFreePlates(vehicles));
  } catch (err) { next(err); }
});

// Giriş/çıkış geçmişi
router.get('/logs', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { date, sinceHours, limit = 50, offset = 0 } = req.query;
    const where = { ...branchFilter(req) };
    if (date) {
      const d = new Date(date);
      const nextD = new Date(d);
      nextD.setDate(nextD.getDate() + 1);
      where.entryTime = { gte: d, lt: nextD };
    } else if (sinceHours) {
      // Son N saat (entryTime VEYA exitTime N saat içinde) + hâlâ içeride olanlar
      const since = new Date(Date.now() - parseInt(sinceHours, 10) * 60 * 60 * 1000);
      where.OR = [
        { entryTime: { gte: since } },
        { exitTime: { gte: since } },
        { status: { in: ACTIVE_STATUSES } },
      ];
    }

    const [logs, total] = await Promise.all([
      prisma.vehicleLog.findMany({
        where,
        include: { branch: { select: { name: true } } },
        orderBy: { entryTime: 'desc' },
        take: Math.min(parseInt(limit, 10) || 50, 1000),
        skip: parseInt(offset, 10) || 0,
      }),
      prisma.vehicleLog.count({ where }),
    ]);

    res.json({ logs: await attachFreePlates(logs), total });
  } catch (err) { next(err); }
});

// ===== GEÇİŞ RAPORU (tarih aralığı + Excel export) =====

const VEHICLE_STATUS_TR = {
  PARKED: 'Parkta', EXITED: 'Çıktı', CANCELLED: 'İptal', EXITING: 'Çıkıyor', ENTRY_PENDING: 'Giriş Bekliyor',
};

async function fetchReportLogs(req, { take, skip } = {}) {
  const { startDate, endDate, plate, status } = req.query;
  const where = { ...branchFilter(req) };
  if (status && ['PARKED', 'EXITED', 'CANCELLED', 'EXITING', 'ENTRY_PENDING'].includes(status)) where.status = status;
  const range = {};
  if (startDate) range.gte = new Date(startDate);
  if (endDate) { const e = new Date(endDate); e.setDate(e.getDate() + 1); range.lt = e; } // bitiş günü dahil
  if (range.gte || range.lt) where.entryTime = range;
  if (plate && plate.trim()) where.plateNumber = { contains: normalizePlate(plate), mode: 'insensitive' };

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
  const enriched = (await attachFreePlates(logs)).map((l) => ({
    ...l,
    freePlateName: l.freePlate?.name || null,
    institution: l.freePlate?.institution?.name || null,
    company: l.freePlate?.company?.name || null,
  }));
  return { logs: enriched, total };
}

// Rapor listesi (sayfalı)
router.get('/report', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { limit = 100, offset = 0 } = req.query;
    const { logs, total } = await fetchReportLogs(req, {
      take: Math.min(parseInt(limit, 10) || 100, 1000),
      skip: parseInt(offset, 10) || 0,
    });
    res.json({ logs, total });
  } catch (err) { next(err); }
});

// Rapor Excel export (filtreli tüm kayıtlar, sayfalama yok)
router.get('/report/export', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const { logs } = await fetchReportLogs(req);
    const { ExportService } = require('../services/export.service');
    const fmt = (d) => (d ? new Date(d).toLocaleString('tr-TR') : '');
    const rows = logs.map((l) => ({
      plateNumber: l.plateNumber,
      branchName: l.branch?.name || '',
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

// Manuel giriş kaydı (operatör kararıyla; izinli plaka değilse not düşülür)
router.post('/entry', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, plateNumber, notes, entryTime: customEntryTime, force, overrideReason } = req.body;
    if (!branchId || !plateNumber) return res.status(400).json({ error: 'Şube ve plaka gerekli' });
    assertBranchAccess(req, branchId);
    const plate = normalizePlate(plateNumber);

    // Kara liste kontrolü — force=true değilse engelle
    const blacklisted = await prisma.blacklistedPlate.findFirst({
      where: { plateNumber: { equals: plate, mode: 'insensitive' }, isActive: true, OR: [{ branchId }, { branchId: null }] },
    });
    if (blacklisted && !force) {
      return res.status(409).json({
        error: 'BLACKLIST',
        blacklisted: { id: blacklisted.id, plateNumber: blacklisted.plateNumber, reason: blacklisted.reason, notes: blacklisted.notes },
        message: `${blacklisted.plateNumber} kara listede — sebep: ${blacklisted.reason}`,
      });
    }
    if (blacklisted && force) {
      SystemLogService.warn('BLACKLIST', `Manuel giriş override: ${plate}`,
        { plateNumber: plate, branchId, overrideReason: overrideReason || '-' },
        { userId: req.user.id, branchId, action: 'OVERRIDE_MANUAL_ENTRY' });
    }

    // Opsiyonel manuel giriş tarihi — gelecekte olmasın, 24 saatten eski olmasın
    let entryTimeOverride = null;
    if (customEntryTime) {
      const d = new Date(customEntryTime);
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'Geçersiz giriş tarihi' });
      const now = Date.now();
      if (d.getTime() > now + 60 * 1000) return res.status(400).json({ error: 'Giriş tarihi gelecekte olamaz' });
      if (d.getTime() < now - 24 * 60 * 60 * 1000) return res.status(400).json({ error: 'Giriş tarihi 24 saatten eski olamaz' });
      entryTimeOverride = d;
    }

    const freePlate = await prisma.freePlate.findFirst({
      where: { plateNumber: { equals: plate, mode: 'insensitive' }, isActive: true, branchId },
      select: { id: true, name: true },
    });
    const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { capacity: true, name: true } });

    let vehicleLog;
    try {
      vehicleLog = await prisma.$transaction(async (tx) => {
        // Şube bazlı advisory lock — aynı şubeye eşzamanlı girişleri sıralar
        let hash = 0;
        for (let i = 0; i < branchId.length; i++) hash = ((hash << 5) - hash + branchId.charCodeAt(i)) | 0;
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1)', hash);

        const existing = await tx.vehicleLog.findFirst({
          where: { branchId, plateNumber: { equals: plate, mode: 'insensitive' }, status: { in: ACTIVE_STATUSES } },
        });
        if (existing) throw Object.assign(new Error('Bu araç zaten içeride'), { statusCode: 409 });

        if (branch?.capacity > 0) {
          const parkedCount = await tx.vehicleLog.count({ where: { branchId, status: { in: ACTIVE_STATUSES } } });
          if (parkedCount >= branch.capacity) {
            throw Object.assign(new Error(`Otopark kapasitesi dolu (${parkedCount}/${branch.capacity})`), { statusCode: 409 });
          }
        }

        const noteParts = [notes, freePlate ? null : 'İzinli plaka değil — operatör onayıyla giriş'].filter(Boolean);
        return tx.vehicleLog.create({
          data: {
            branchId,
            plateNumber: plate,
            status: 'PARKED',
            notes: noteParts.length ? noteParts.join(' | ') : null,
            ...(entryTimeOverride ? { entryTime: entryTimeOverride } : {}),
          },
          include: { branch: { select: { name: true } } },
        });
      }, { timeout: 10000 });
    } catch (txErr) {
      if (txErr.statusCode === 409) return res.status(409).json({ error: txErr.message });
      throw txErr;
    }

    req.io?.to(`branch:${branchId}`).emit('vehicle-entry', vehicleLog);
    req.io?.to(`branch:${branchId}`).emit('occupancy-update', { branchId });
    openBarrier(branchId, ['ENTRY', 'BOTH'], plate, 'Manuel Giriş');

    SystemLogService.info('VEHICLE', `Araç giriş: ${plate}`, { plateNumber: plate, freePlate: !!freePlate }, { branchId, userId: req.user.id });
    res.status(201).json({ ...vehicleLog, freePlate });
  } catch (err) { next(err); }
});

// Manuel çıkış — body: { vehicleLogId } veya { branchId, plateNumber }
router.post('/exit', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { vehicleLogId, branchId, plateNumber } = req.body;
    let vehicleLog = null;
    if (vehicleLogId) {
      vehicleLog = await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId } });
    } else if (branchId && plateNumber) {
      assertBranchAccess(req, branchId);
      vehicleLog = await prisma.vehicleLog.findFirst({
        where: { branchId, plateNumber: { equals: normalizePlate(plateNumber), mode: 'insensitive' }, status: 'PARKED' },
        orderBy: { entryTime: 'desc' },
      });
    } else {
      return res.status(400).json({ error: 'vehicleLogId veya şube + plaka gerekli' });
    }
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    assertBranchAccess(req, vehicleLog.branchId);
    if (vehicleLog.status !== 'PARKED') return res.status(400).json({ error: 'Bu araç zaten çıkış yapmış veya işlem devam ediyor' });

    const now = new Date();
    const durationMinutes = Math.ceil((now - new Date(vehicleLog.entryTime)) / 60000);
    const operatorName = req.user.name || req.user.email || 'Operatör';

    // Atomik: yalnız hâlâ PARKED ise EXITED yap (çift çıkışı engeller)
    const result = await prisma.vehicleLog.updateMany({
      where: { id: vehicleLog.id, status: 'PARKED' },
      data: {
        exitTime: now,
        duration: durationMinutes,
        status: 'EXITED',
        notes: `${vehicleLog.notes ? `${vehicleLog.notes} | ` : ''}Manuel çıkış (${operatorName})`,
      },
    });
    if (result.count === 0) return res.status(409).json({ error: 'Bu araç için çıkış zaten işleniyor' });
    const updated = await prisma.vehicleLog.findUnique({ where: { id: vehicleLog.id }, include: { branch: { select: { name: true } } } });

    req.io?.to(`branch:${vehicleLog.branchId}`).emit('vehicle-exit', { ...updated, durationMinutes });
    req.io?.to(`branch:${vehicleLog.branchId}`).emit('occupancy-update', { branchId: vehicleLog.branchId });
    openBarrier(vehicleLog.branchId, ['EXIT', 'BOTH'], vehicleLog.plateNumber, 'Manuel Çıkış');

    SystemLogService.info('VEHICLE', `Araç çıkış: ${vehicleLog.plateNumber} (${durationMinutes} dk)`,
      { plateNumber: vehicleLog.plateNumber, durationMinutes }, { branchId: vehicleLog.branchId, userId: req.user.id });
    res.json({ ...updated, durationMinutes });
  } catch (err) { next(err); }
});

// Plaka düzenleme (içerideki araç)
router.put('/edit-plate', authenticate, async (req, res, next) => {
  try {
    const { vehicleLogId, newPlateNumber } = req.body;
    if (!vehicleLogId || !newPlateNumber) return res.status(400).json({ error: 'vehicleLogId ve newPlateNumber gerekli' });
    const newPlate = normalizePlate(newPlateNumber);

    const vehicleLog = await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId } });
    if (!vehicleLog) return res.status(404).json({ error: 'Araç kaydı bulunamadı' });
    assertBranchAccess(req, vehicleLog.branchId);
    if (!['PARKED', 'EXITING'].includes(vehicleLog.status)) {
      return res.status(400).json({ error: 'Sadece içerideki araçlar düzenlenebilir' });
    }

    const oldPlate = vehicleLog.plateNumber;
    if (oldPlate === newPlate) return res.json({ success: true, vehicleLog });

    const existing = await prisma.vehicleLog.findFirst({
      where: {
        branchId: vehicleLog.branchId,
        plateNumber: { equals: newPlate, mode: 'insensitive' },
        status: { in: ACTIVE_STATUSES },
        id: { not: vehicleLogId },
      },
      select: { id: true },
    });
    if (existing) return res.status(400).json({ error: `${newPlate} zaten içeride` });

    const updated = await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { plateNumber: newPlate, originalPlateNumber: vehicleLog.originalPlateNumber || oldPlate },
    });

    SystemLogService.info('VEHICLE', `Plaka düzenlendi: ${oldPlate} → ${newPlate}`, { oldPlate, newPlate, vehicleLogId }, { branchId: vehicleLog.branchId, userId: req.user.id });
    req.io?.to(`branch:${vehicleLog.branchId}`).emit('plate-edited', { vehicleLogId, oldPlate, newPlate });
    res.json({ success: true, vehicleLog: updated });
  } catch (err) { next(err); }
});

// Plaka arama (yalnız erişilebilir şubelerdeki kayıtlar)
router.get('/search', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { plate } = req.query;
    if (!plate) return res.status(400).json({ error: 'Plaka parametresi gerekli' });
    const normalized = normalizePlate(plate);
    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { equals: normalized, mode: 'insensitive' }, ...branchFilter(req) },
      include: { branch: { select: { name: true } } },
      orderBy: { entryTime: 'desc' },
      take: 20,
    });
    res.json({ plateNumber: plate, recentLogs: await attachFreePlates(logs) });
  } catch (err) { next(err); }
});

// Geçiş kaydı sil — hatalı plaka okumalarını temizlemek için
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR'), async (req, res, next) => {
  try {
    const log = await prisma.vehicleLog.findUnique({ where: { id: req.params.id } });
    if (!log) return res.status(404).json({ error: 'Kayıt bulunamadı' });
    assertBranchAccess(req, log.branchId);

    await prisma.vehicleLog.delete({ where: { id: log.id } });
    logger.info(`[Vehicle] Geçiş kaydı silindi: ${log.id} (${log.plateNumber}, ${log.status}, ${req.user.email})`);
    SystemLogService.warn('VEHICLE', `Geçiş kaydı silindi: ${log.plateNumber}`, { vehicleLogId: log.id, status: log.status },
      { branchId: log.branchId, userId: req.user.id, action: 'DELETE', entityType: 'VehicleLog', entityId: log.id });
    res.json({ success: true });
  } catch (err) { next(err); }
});

module.exports = router;
