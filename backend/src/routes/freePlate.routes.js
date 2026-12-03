// ============================================================
// freePlate.routes.js — kurum/şirket izinli plakaları (şube izolasyonlu)
// Her kayıt bir şubeye aittir (global kayıt yok). ADMIN dışındaki roller
// yalnız atanmış şubelerinin kayıtlarını görür ve yönetir.
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch, branchFilter, assertBranchAccess } = require('../middleware/auth');
const { HikvisionISAPI } = require('../services/hikvision.service');
const logger = require('../config/logger');

const PLATE_INCLUDE = {
  branch: { select: { id: true, name: true } },
  institution: { select: { id: true, name: true } },
  company: { select: { id: true, name: true } },
};

const normalizePlate = (p) => String(p || '').toUpperCase().replace(/\s/g, '').trim();

/** Kurum/şirket seçimi tutarlı mı? (şirket seçilen kuruma ait olmalı) */
async function validateInstitution(institutionId, companyId) {
  if (companyId) {
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { institutionId: true } });
    if (!company) return 'Geçersiz şirket';
    if (institutionId && company.institutionId !== institutionId) return 'Şirket seçilen kuruma ait değil';
  }
  if (institutionId) {
    const inst = await prisma.institution.findUnique({ where: { id: institutionId }, select: { id: true } });
    if (!inst) return 'Geçersiz kurum';
  }
  return null;
}

/** Plakayı ilgili şubenin kameralarında whitelist'e ekle/çıkar (arka plan, hata yutulur). */
function syncWhitelist(branchId, plateNumber, name, add) {
  if (!branchId) return;
  prisma.camera.findMany({ where: { isActive: true, branchId } }).then((cameras) => {
    for (const camera of cameras) {
      const isapi = new HikvisionISAPI(camera);
      const op = add ? isapi.addToWhitelist(plateNumber, name) : isapi.removeFromWhitelist(plateNumber);
      op.catch((err) => logger.warn(`Whitelist ${add ? 'ekleme' : 'silme'} başarısız (${camera.ipAddress}): ${err.message}`));
    }
  }).catch(() => {});
}

// İzinli plakaları listele
router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { search, includeInactive, unassigned } = req.query;
    const where = {};
    if (includeInactive !== '1') where.isActive = true;

    // unassigned=1: eski sistemden kalan şubesiz kayıtlar — yalnız ADMIN görüp bir şubeye atayabilir.
    if (unassigned === '1') {
      if (req.user.role !== 'ADMIN') return res.status(403).json({ error: 'Bu işlem için yetkiniz yok' });
      where.branchId = null;
    } else {
      Object.assign(where, branchFilter(req));
    }

    if (search) {
      where.OR = [
        { plateNumber: { contains: search.replace(/\s/g, ''), mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
      ];
    }

    const freePlates = await prisma.freePlate.findMany({ where, include: PLATE_INCLUDE, orderBy: { createdAt: 'desc' } });
    res.json(freePlates);
  } catch (err) { next(err); }
});

// Yeni izinli plaka ekle
router.post('/', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { plateNumber, name, description, branchId, institutionId, companyId } = req.body;

    if (!plateNumber || !name) return res.status(400).json({ error: 'Plaka ve isim gerekli' });
    if (!branchId) return res.status(400).json({ error: 'Şube seçimi zorunlu' });
    assertBranchAccess(req, branchId);

    const instErr = await validateInstitution(institutionId || null, companyId || null);
    if (instErr) return res.status(400).json({ error: instErr });

    const normalized = normalizePlate(plateNumber);

    // Aynı şubede aynı plaka zaten aktif mi? (farklı şubelere ayrı ayrı tanımlanabilir)
    const existing = await prisma.freePlate.findFirst({
      where: { plateNumber: { equals: normalized, mode: 'insensitive' }, isActive: true, branchId },
      select: { id: true },
    });
    if (existing) return res.status(409).json({ error: 'Bu plaka bu şubede zaten izinli plaka olarak kayıtlı' });

    const freePlate = await prisma.freePlate.create({
      data: {
        plateNumber: normalized,
        name,
        description: description || null,
        institutionId: institutionId || null,
        companyId: companyId || null,
        branchId,
        isActive: true,
      },
      include: PLATE_INCLUDE,
    });

    res.status(201).json(freePlate);
    syncWhitelist(branchId, normalized, name, true);
  } catch (err) { next(err); }
});

// İzinli plaka güncelle
router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const before = await prisma.freePlate.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: 'İzinli plaka bulunamadı' });

    // Şubesiz (eski global) kaydı yalnız ADMIN düzenleyebilir; diğerleri yalnız kendi şubesindekini.
    if (before.branchId) assertBranchAccess(req, before.branchId);
    else if (req.user.role !== 'ADMIN') return res.status(403).json({ error: 'Bu kayda erişim yetkiniz yok' });

    const { plateNumber, name, description, branchId, institutionId, companyId, isActive } = req.body;
    const data = {};
    if (plateNumber !== undefined) data.plateNumber = normalizePlate(plateNumber);
    if (name !== undefined) data.name = name;
    if (description !== undefined) data.description = description || null;
    if (institutionId !== undefined) data.institutionId = institutionId || null;
    if (companyId !== undefined) data.companyId = companyId || null;
    if (isActive !== undefined) data.isActive = !!isActive;

    // Şube: boş bırakılamaz; yeni şubeye de erişim olmalı.
    const nextBranchId = branchId !== undefined ? branchId : before.branchId;
    if (!nextBranchId) return res.status(400).json({ error: 'Şube seçimi zorunlu' });
    assertBranchAccess(req, nextBranchId);
    data.branchId = nextBranchId;

    const instErr = await validateInstitution(
      data.institutionId !== undefined ? data.institutionId : before.institutionId,
      data.companyId !== undefined ? data.companyId : before.companyId,
    );
    if (instErr) return res.status(400).json({ error: instErr });

    const nextPlate = data.plateNumber || before.plateNumber;
    const nextActive = data.isActive !== undefined ? data.isActive : before.isActive;
    if (nextActive) {
      const dup = await prisma.freePlate.findFirst({
        where: { id: { not: before.id }, plateNumber: { equals: nextPlate, mode: 'insensitive' }, isActive: true, branchId: nextBranchId },
        select: { id: true },
      });
      if (dup) return res.status(409).json({ error: 'Bu plaka bu şubede zaten izinli plaka olarak kayıtlı' });
    }

    const freePlate = await prisma.freePlate.update({ where: { id: req.params.id }, data, include: PLATE_INCLUDE });
    res.json(freePlate);

    // Kamera whitelist senkronu: eski konumdan çıkar, yeni konuma (aktifse) ekle
    const moved = before.branchId !== freePlate.branchId || before.plateNumber !== freePlate.plateNumber;
    if (before.isActive && (moved || !freePlate.isActive)) syncWhitelist(before.branchId, before.plateNumber, before.name, false);
    if (freePlate.isActive && (moved || !before.isActive)) syncWhitelist(freePlate.branchId, freePlate.plateNumber, freePlate.name, true);
  } catch (err) { next(err); }
});

// İzinli plaka sil (soft delete)
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const freePlate = await prisma.freePlate.findUnique({ where: { id: req.params.id } });
    if (!freePlate) return res.status(404).json({ error: 'İzinli plaka bulunamadı' });
    if (freePlate.branchId) assertBranchAccess(req, freePlate.branchId);
    else if (req.user.role !== 'ADMIN') return res.status(403).json({ error: 'Bu kayda erişim yetkiniz yok' });

    await prisma.freePlate.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ message: 'İzinli plaka silindi' });
    syncWhitelist(freePlate.branchId, freePlate.plateNumber, freePlate.name, false);
  } catch (err) { next(err); }
});

// Toplu izinli plaka import — Excel kolonları: Plaka | Ad/Açıklama | Not (opsiyonel)
const multerFP = require('multer');
const ExcelJSFP = require('exceljs');
const uploadFP = multerFP({ storage: multerFP.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.post('/bulk-import', authenticate, authorize('ADMIN', 'MANAGER'), uploadFP.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya gerekli' });
    const { branchId } = req.body;
    if (!branchId) return res.status(400).json({ error: 'Şube seçimi zorunlu' });
    assertBranchAccess(req, branchId);

    const wb = new ExcelJSFP.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'Sayfa bulunamadı' });

    const rows = [];
    const errors = [];
    ws.eachRow((row, idx) => {
      if (idx === 1) return; // Header atla
      const plate = normalizePlate(row.getCell(1).value);
      const name = String(row.getCell(2).value || '').trim();
      const description = String(row.getCell(3).value || '').trim();

      if (!plate || plate.length < 5) { errors.push({ row: idx, message: 'Plaka eksik veya kısa' }); return; }
      if (!name) { errors.push({ row: idx, message: `Ad/Açıklama eksik (${plate})` }); return; }
      rows.push({ plate, name, description });
    });

    let imported = 0, skipped = 0;
    for (const row of rows) {
      const existing = await prisma.freePlate.findFirst({ where: { plateNumber: row.plate, isActive: true, branchId }, select: { id: true } });
      if (existing) { skipped++; continue; }
      await prisma.freePlate.create({
        data: { plateNumber: row.plate, name: row.name, description: row.description || null, branchId, isActive: true },
      });
      imported++;
    }

    res.json({ success: true, imported, skipped, errors, total: rows.length + errors.length });
  } catch (err) { next(err); }
});

module.exports = router;
