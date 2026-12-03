const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch, branchFilter, assertBranchAccess, isUnrestricted } = require('../middleware/auth');

// Kara liste şube izolasyonu: branchId=null (global) kayıtlar yalnız ADMIN tarafından görülür/yönetilir;
// diğer roller yalnız atanmış şubelerinin kayıtlarıyla çalışır.
function assertItemAccess(req, branchId) {
  if (branchId) return assertBranchAccess(req, branchId);
  if (!isUnrestricted(req.user)) {
    const e = new Error('Global kara liste kayıtlarını yalnız admin yönetebilir');
    e.status = 403;
    throw e;
  }
}
const { SystemLogService } = require('../services/systemLog.service');
const logger = require('../config/logger');

// Kara liste — listele
router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { search, includeInactive } = req.query;
    const where = { ...branchFilter(req) };
    if (!includeInactive) where.isActive = true;
    if (search) {
      where.OR = [
        { plateNumber: { contains: search.replace(/\s/g, ''), mode: 'insensitive' } },
        { reason: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
      ];
    }

    const items = await prisma.blacklistedPlate.findMany({
      where,
      include: { branch: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });

    // createdBy/removedBy isimlerini ekle (UI için)
    const userIds = [...new Set([...items.map(i => i.createdBy), ...items.map(i => i.removedBy).filter(Boolean)])];
    const users = userIds.length
      ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
      : [];
    const userMap = Object.fromEntries(users.map(u => [u.id, u.name]));

    res.json(items.map(i => ({
      ...i,
      createdByName: userMap[i.createdBy] || null,
      removedByName: i.removedBy ? userMap[i.removedBy] || null : null,
    })));
  } catch (err) { next(err); }
});

// Kara liste — ekle
router.post('/', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR'), async (req, res, next) => {
  try {
    const { plateNumber, branchId, reason, notes } = req.body;
    if (!plateNumber || !reason) {
      return res.status(400).json({ error: 'Plaka ve sebep zorunlu' });
    }

    assertItemAccess(req, branchId || null);
    const normalized = plateNumber.toUpperCase().replace(/\s/g, '').trim();

    // Aynı plaka aynı kapsamda zaten aktif mi
    const existing = await prisma.blacklistedPlate.findFirst({
      where: {
        plateNumber: { equals: normalized, mode: 'insensitive' },
        branchId: branchId || null,
        isActive: true,
      },
    });
    if (existing) {
      const scope = branchId ? 'bu şubede' : 'globalde';
      return res.status(409).json({ error: `Bu plaka zaten ${scope} kara listede` });
    }

    const item = await prisma.blacklistedPlate.create({
      data: {
        plateNumber: normalized,
        branchId: branchId || null,
        reason,
        notes: notes || null,
        createdBy: req.user.id,
        isActive: true,
      },
      include: { branch: { select: { name: true } } },
    });

    SystemLogService.info(
      'BLACKLIST',
      `Kara listeye eklendi: ${normalized} (${branchId ? 'şube' : 'global'})`,
      { plateNumber: normalized, reason, branchId: branchId || null },
      { userId: req.user.id, branchId: branchId || null, action: 'CREATE', entityType: 'BlacklistedPlate', entityId: item.id }
    );

    res.status(201).json(item);
  } catch (err) { next(err); }
});

// Kara liste — düzenle
router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR'), async (req, res, next) => {
  try {
    const { plateNumber, branchId, reason, notes } = req.body;
    const before = await prisma.blacklistedPlate.findUnique({ where: { id: req.params.id }, select: { branchId: true } });
    if (!before) return res.status(404).json({ error: 'Kayıt bulunamadı' });
    assertItemAccess(req, before.branchId);
    const data = {};
    if (plateNumber !== undefined) data.plateNumber = plateNumber.toUpperCase().replace(/\s/g, '').trim();
    if (branchId !== undefined) {
      assertItemAccess(req, branchId || null);
      data.branchId = branchId || null;
    }
    if (reason !== undefined) data.reason = reason;
    if (notes !== undefined) data.notes = notes || null;

    const item = await prisma.blacklistedPlate.update({
      where: { id: req.params.id },
      data,
      include: { branch: { select: { name: true } } },
    });

    SystemLogService.info(
      'BLACKLIST',
      `Kara liste güncellendi: ${item.plateNumber}`,
      data,
      { userId: req.user.id, branchId: item.branchId, action: 'UPDATE', entityType: 'BlacklistedPlate', entityId: item.id }
    );

    res.json(item);
  } catch (err) { next(err); }
});

// Kara liste — soft delete
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR'), async (req, res, next) => {
  try {
    const existing = await prisma.blacklistedPlate.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Kayıt bulunamadı' });
    assertItemAccess(req, existing.branchId);

    await prisma.blacklistedPlate.update({
      where: { id: req.params.id },
      data: { isActive: false, removedBy: req.user.id, removedAt: new Date() },
    });

    SystemLogService.info(
      'BLACKLIST',
      `Kara listeden çıkarıldı: ${existing.plateNumber}`,
      { plateNumber: existing.plateNumber },
      { userId: req.user.id, branchId: existing.branchId, action: 'DELETE', entityType: 'BlacklistedPlate', entityId: existing.id }
    );

    res.json({ message: 'Kara listeden kaldırıldı' });
  } catch (err) { next(err); }
});

// Toplu import (Excel)
const multer = require('multer');
const ExcelJS = require('exceljs');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.post('/bulk-import', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR'), upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya gerekli' });
    const { branchId } = req.body; // boş ise global (yalnız admin)
    assertItemAccess(req, branchId || null);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'Sayfa bulunamadı' });

    const rows = [];
    const errors = [];
    ws.eachRow((row, idx) => {
      if (idx === 1) return; // Header
      const plate = String(row.getCell(1).value || '').toUpperCase().replace(/\s/g, '');
      const reason = String(row.getCell(2).value || '').trim();
      const notes = String(row.getCell(3).value || '').trim();

      if (!plate || plate.length < 5) {
        errors.push({ row: idx, message: 'Plaka eksik veya kısa' });
        return;
      }
      if (!reason) {
        errors.push({ row: idx, message: `Sebep eksik (${plate})` });
        return;
      }
      rows.push({ plate, reason, notes });
    });

    let imported = 0, skipped = 0;
    for (const r of rows) {
      const existing = await prisma.blacklistedPlate.findFirst({
        where: { plateNumber: r.plate, branchId: branchId || null, isActive: true },
      });
      if (existing) { skipped++; continue; }
      await prisma.blacklistedPlate.create({
        data: {
          plateNumber: r.plate,
          branchId: branchId || null,
          reason: r.reason,
          notes: r.notes || null,
          createdBy: req.user.id,
          isActive: true,
        },
      });
      imported++;
    }

    SystemLogService.info(
      'BLACKLIST',
      `Toplu import: ${imported} eklendi, ${skipped} atlandı`,
      { imported, skipped, errorCount: errors.length },
      { userId: req.user.id, branchId: branchId || null, action: 'BULK_IMPORT' }
    );

    res.json({ success: true, imported, skipped, errors, total: rows.length + errors.length });
  } catch (err) { next(err); }
});

module.exports = router;
