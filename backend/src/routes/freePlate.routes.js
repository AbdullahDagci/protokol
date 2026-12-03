const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch } = require('../middleware/auth');
const { HikvisionISAPI } = require('../services/hikvision.service');
const logger = require('../config/logger');

// Ücretsiz plakaları listele
router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, search, type, includeInactive } = req.query;
    // includeInactive=1 ise pasif kayitlar da doner (admin UI'da durum filtresi + pasife cekme icin)
    const where = {};
    if (includeInactive !== '1') where.isActive = true;
    if (type) where.type = type;
    const ands = [];
    // Şube belirtildiyse: o şubeye ait VEYA tüm şubeler için global (branchId=null) olanları getir
    if (branchId) ands.push({ OR: [{ branchId }, { branchId: null }] });
    if (search) {
      ands.push({ OR: [
        { plateNumber: { contains: search.replace(/\s/g, ''), mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
      ]});
    }
    if (ands.length) where.AND = ands;

    const freePlates = await prisma.freePlate.findMany({
      where,
      include: {
        branch: { select: { name: true } },
        exemptionType: { select: { id: true, label: true, freeMinutes: true } },
        institution: { select: { id: true, name: true } },
        company: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json(freePlates);
  } catch (err) { next(err); }
});

// Yeni ücretsiz plaka ekle
router.post('/', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { plateNumber, name, reason, description, branchId, type, exemptionTypeId, institutionId, companyId } = req.body;

    if (!plateNumber || !name) {
      return res.status(400).json({ error: 'Plaka ve isim gerekli' });
    }

    const normalized = plateNumber.toUpperCase().replace(/\s/g, '').trim();

    // Aynı plaka zaten aktif mi kontrol et (herhangi bir şubede veya global)
    const existing = await prisma.freePlate.findFirst({
      where: {
        plateNumber: { equals: normalized, mode: 'insensitive' },
        isActive: true,
      },
    });
    if (existing) {
      const existingBranch = existing.branchId ? 'bir şubede' : 'tüm şubelerde';
      return res.status(409).json({ error: `Bu plaka zaten muaf plaka listesinde kayıtlı (${existingBranch})` });
    }

    const freePlate = await prisma.freePlate.create({
      data: {
        plateNumber: normalized,
        name,
        reason: reason || null,
        description: description || null,
        type: type || 'FREE',
        exemptionTypeId: exemptionTypeId || null,
        institutionId: institutionId || null,
        companyId: companyId || null,
        branchId: branchId || null,
        isActive: true,
      },
      include: {
        branch: { select: { name: true } },
        exemptionType: true,
        institution: { select: { id: true, name: true } },
        company: { select: { id: true, name: true } },
      },
    });

    // Response'u hemen dön — whitelist senkronizasyonu arka planda yapılsın
    res.status(201).json(freePlate);

    // Kameralara whitelist olarak ekle (arka plan)
    const cameraWhere = { isActive: true };
    if (branchId) {
      cameraWhere.branchId = branchId;
    }
    prisma.camera.findMany({ where: cameraWhere }).then(cameras => {
      for (const camera of cameras) {
        const isapi = new HikvisionISAPI(camera);
        isapi.addToWhitelist(normalized, name).catch(err => {
          logger.warn(`Whitelist ekleme başarısız (${camera.ipAddress}): ${err.message}`);
        });
      }
    }).catch(() => {});
  } catch (err) { next(err); }
});

// Ücretsiz plaka güncelle
router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { plateNumber, name, reason, description, branchId, type, exemptionTypeId, institutionId, companyId, isActive } = req.body;
    const data = {};
    if (plateNumber !== undefined) data.plateNumber = plateNumber.toUpperCase().replace(/\s/g, '').trim();
    if (name !== undefined) data.name = name;
    if (reason !== undefined) data.reason = reason;
    if (description !== undefined) data.description = description || null;
    if (branchId !== undefined) data.branchId = branchId || null;
    if (type !== undefined) data.type = type;
    if (exemptionTypeId !== undefined) data.exemptionTypeId = exemptionTypeId || null;
    if (institutionId !== undefined) data.institutionId = institutionId || null;
    if (companyId !== undefined) data.companyId = companyId || null;
    if (isActive !== undefined) data.isActive = !!isActive;

    // Aktif/pasif degisimini yakalamak icin onceki durumu al
    const before = await prisma.freePlate.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: 'Ücretsiz plaka bulunamadı' });

    const freePlate = await prisma.freePlate.update({
      where: { id: req.params.id },
      data,
      include: {
        branch: { select: { name: true } },
        exemptionType: true,
        institution: { select: { id: true, name: true } },
        company: { select: { id: true, name: true } },
      },
    });
    res.json(freePlate);

    // Durum degistiyse kamera whitelist'ini senkronize et (arka plan)
    if (isActive !== undefined && before.isActive !== freePlate.isActive) {
      const cameraWhere = { isActive: true };
      if (freePlate.branchId) cameraWhere.branchId = freePlate.branchId;
      prisma.camera.findMany({ where: cameraWhere }).then(cameras => {
        for (const camera of cameras) {
          const isapi = new HikvisionISAPI(camera);
          const op = freePlate.isActive
            ? isapi.addToWhitelist(freePlate.plateNumber, freePlate.name)
            : isapi.removeFromWhitelist(freePlate.plateNumber);
          op.catch(err => logger.warn(`Whitelist ${freePlate.isActive ? 'ekleme' : 'silme'} başarısız (${camera.ipAddress}): ${err.message}`));
        }
      }).catch(() => {});
    }
  } catch (err) { next(err); }
});

// Ücretsiz plaka sil (soft delete)
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const freePlate = await prisma.freePlate.findUnique({ where: { id: req.params.id } });
    if (!freePlate) return res.status(404).json({ error: 'Ücretsiz plaka bulunamadı' });

    await prisma.freePlate.update({ where: { id: req.params.id }, data: { isActive: false } });

    // Response'u hemen dön — whitelist senkronizasyonu arka planda yapılsın
    res.json({ message: 'Ücretsiz plaka silindi' });

    // Kamera whitelist'ten kaldır (arka plan)
    const cameraWhere = { isActive: true };
    if (freePlate.branchId) {
      cameraWhere.branchId = freePlate.branchId;
    }
    prisma.camera.findMany({ where: cameraWhere }).then(cameras => {
      for (const camera of cameras) {
        const isapi = new HikvisionISAPI(camera);
        isapi.removeFromWhitelist(freePlate.plateNumber).catch(err => {
          logger.warn(`Whitelist silme başarısız (${camera.ipAddress}): ${err.message}`);
        });
      }
    }).catch(() => {});
  } catch (err) { next(err); }
});

// Toplu ücretsiz plaka import
const multerFP = require('multer');
const ExcelJSFP = require('exceljs');
const uploadFP = multerFP({ storage: multerFP.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// FreePlateType enum değerleri
const VALID_TYPES = ['FREE', 'GAZI', 'SEHIT_YAKINI'];

router.post('/bulk-import', authenticate, authorize('ADMIN', 'MANAGER'), uploadFP.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Dosya gerekli' });
    const { branchId } = req.body;

    // ExemptionType'ları DB'den çek (code → id eşleştirmesi için)
    const exemptionTypes = await prisma.exemptionType.findMany({ where: { isActive: true }, select: { id: true, code: true } });
    const exemptionMap = Object.fromEntries(exemptionTypes.map(e => [e.code.toUpperCase(), e.id]));

    const wb = new ExcelJSFP.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'Sayfa bulunamadı' });

    const rows = [];
    const errors = [];
    ws.eachRow((row, idx) => {
      if (idx === 1) return; // Header atla
      const plate = String(row.getCell(1).value || '').toUpperCase().replace(/\s/g, '');
      const name = String(row.getCell(2).value || '').trim();
      const reason = String(row.getCell(3).value || '').trim();
      const typeRaw = String(row.getCell(4).value || 'FREE').toUpperCase().trim();
      const exemptionCode = String(row.getCell(5).value || '').toUpperCase().trim();

      if (!plate || plate.length < 5) {
        errors.push({ row: idx, message: 'Plaka eksik veya kısa' });
        return;
      }
      if (!name) {
        errors.push({ row: idx, message: `Ad/Açıklama eksik (${plate})` });
        return;
      }

      const type = VALID_TYPES.includes(typeRaw) ? typeRaw : 'FREE';
      const exemptionTypeId = exemptionCode ? (exemptionMap[exemptionCode] || null) : null;

      if (exemptionCode && !exemptionTypeId) {
        errors.push({ row: idx, message: `Bilinmeyen istisna kodu: ${exemptionCode} (${plate})` });
      }

      rows.push({ plate, name, reason, type, exemptionTypeId });
    });

    let imported = 0, skipped = 0;
    for (const row of rows) {
      const existing = await prisma.freePlate.findFirst({ where: { plateNumber: row.plate, isActive: true } });
      if (existing) { skipped++; continue; }
      await prisma.freePlate.create({
        data: {
          plateNumber: row.plate,
          name: row.name,
          reason: row.reason || 'Toplu import',
          type: row.type,
          exemptionTypeId: row.exemptionTypeId,
          branchId: branchId || null,
          isActive: true,
        },
      });
      imported++;
    }

    res.json({ success: true, imported, skipped, errors, total: rows.length + errors.length });
  } catch (err) { next(err); }
});

module.exports = router;
