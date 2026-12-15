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
const mibos = require('../services/mibos.service');
const freePlateExport = require('../services/freePlateExport.service');
const audit = require('../services/freePlateAudit.service');
const { syncFromService, getServiceBranch } = require('../services/freePlateSync.service');

const PLATE_INCLUDE = {
  branch: { select: { id: true, name: true } },
  institution: { select: { id: true, name: true } },
  company: { select: { id: true, name: true } },
};

/** Araç türü (servis tasittip): 0 Kurum Aracı, 1 Kiralık Araç, 2 Şirket Aracı. Boş → null; geçersiz → undefined */
const parseKind = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return [0, 1, 2].includes(n) ? n : undefined;
};

/** Şahıs kayıtlarında Grup alanı bu üç seçenekten biridir. */
const PERSON_CATEGORIES = ['Meclis Üyesi', 'EBB Kurum Personeli', 'Dış Kurum Personeli'];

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


/** Birçok plakayı, kameraları bir kez çekip sırayla whitelist'e ekler (arka plan, hata yutulur). */
function syncWhitelistMany(branchId, items) {
  prisma.camera.findMany({ where: { isActive: true, branchId } }).then(async (cameras) => {
    for (const it of items) {
      for (const camera of cameras) {
        try { await new HikvisionISAPI(camera).addToWhitelist(it.plateNumber, it.name); }
        catch (err) { logger.warn(`Whitelist ekleme başarısız (${camera.ipAddress}): ${err.message}`); }
      }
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


// Servisten ekleme açık mı? → { branch: {id,name} | null }  (yalnız kullanıcının erişebildiği Protokol şubesi)
router.get('/service-info', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const branch = await getServiceBranch();
    let allowed = !!branch;
    if (branch) { try { assertBranchAccess(req, branch.id); } catch { allowed = false; } }
    res.json({ branch: allowed ? branch : null, configured: mibos.isConfigured() });
  } catch (err) { next(err); }
});

// Elle ekleme formu için firma / daire başkanlığı-müdürlük seçenekleri (tüm şubeler; araç/plaka verisi içermez).
// Servis erişilemezse boş döner — arayüz serbest metne düşer.
router.get('/service-options', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res) => {
  try { res.json(await mibos.getOptions()); }
  catch (err) { logger.warn(`Servis seçenekleri alınamadı: ${err.message}`); res.json({ firms: [], departments: [] }); }
});

// Servisteki araç listesi (Protokol şubesi). Şubede zaten aktif kayıtlı plakalar listeye dahil edilmez.
router.get('/service-vehicles', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const branch = await getServiceBranch();
    if (!branch) return res.status(404).json({ error: 'Protokol şubesi bulunamadı' });
    assertBranchAccess(req, branch.id);

    let vehicles;
    try { vehicles = await mibos.getVehicles({ force: req.query.refresh === '1' }); }
    catch (err) { return res.status(502).json({ error: `Araç servisine ulaşılamadı: ${err.message}` }); }

    const existing = await prisma.freePlate.findMany({
      where: { branchId: branch.id, isActive: true }, select: { plateNumber: true },
    });
    const have = new Set(existing.map((e) => normalizePlate(e.plateNumber)));
    res.json({
      branch,
      vehicles: vehicles.filter((v) => !have.has(v.plateNumber)),
    });
  } catch (err) { next(err); }
});

// Seçilen servis araçlarını ücretsiz plaka olarak ekle (ownerType = KURUM).
// Plaka/birim bilgisi istemciden değil servisten alınır; istemci yalnız externalId listesi gönderir.
router.post('/from-service', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { externalIds } = req.body;
    if (!Array.isArray(externalIds) || externalIds.length === 0) return res.status(400).json({ error: 'Araç seçilmedi' });
    if (externalIds.length > 1000) return res.status(400).json({ error: 'Tek seferde en fazla 1000 araç eklenebilir' });

    const branch = await getServiceBranch();
    if (!branch) return res.status(404).json({ error: 'Protokol şubesi bulunamadı' });
    assertBranchAccess(req, branch.id);

    let vehicles;
    try { vehicles = await mibos.getVehicles(); }
    catch (err) { return res.status(502).json({ error: `Araç servisine ulaşılamadı: ${err.message}` }); }

    const wanted = new Set(externalIds.map(String));
    const picked = vehicles.filter((v) => wanted.has(v.externalId));

    const existing = await prisma.freePlate.findMany({
      where: { branchId: branch.id, isActive: true }, select: { plateNumber: true },
    });
    const have = new Set(existing.map((e) => normalizePlate(e.plateNumber)));

    const created = [];
    let skipped = 0;
    for (const v of picked) {
      if (have.has(v.plateNumber)) { skipped++; continue; }
      have.add(v.plateNumber); // seçimde aynı plaka iki kez geldiyse
      // Sürücü (ad soyad): servisteki şoför; yoksa boş bırakılır
      const name = v.driver || '';
      await prisma.freePlate.create({
        data: {
          plateNumber: v.plateNumber, name,
          branchId: branch.id, isActive: true,
          ownerType: 'KURUM', department: v.department || null, firm: v.firm || null,
          vehicleInfo: v.vehicleInfo || null,
          vehicleKind: v.vehicleKind, externalId: v.externalId,
        },
      });
      created.push({ plateNumber: v.plateNumber, name: name || v.plateNumber });
    }

    if (created.length) audit.bulk(req, { source: 'Servisten ekleme', branchId: branch.id, branchName: branch.name, plates: created.map((c) => c.plateNumber), skipped });
    res.status(201).json({ success: true, added: created.length, skipped, notFound: wanted.size - picked.length });
    if (created.length) syncWhitelistMany(branch.id, created);
  } catch (err) { next(err); }
});

// Servisle elle eşitle (otomatik eşitleme cron ile de çalışır). Yalnız Protokol şubesine yetkili kullanıcı.
router.post('/sync-service', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const branch = await getServiceBranch();
    if (!branch) return res.status(404).json({ error: 'Protokol şubesi bulunamadı' });
    assertBranchAccess(req, branch.id);
    const result = await syncFromService({ userId: req.user.id, ip: req.ip });
    if (result.skipped) return res.status(502).json({ error: result.skipped });
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

// Excel / PDF çıktısı — firma ve daire başkanlığı/müdürlük bazında gruplu.
// Filtreler listeyle aynıdır; şube yetkisi branchFilter ile uygulanır.
router.get('/export', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { format = 'xlsx', firm, department, ownerType, status = 'active', search, vehicleKind } = req.query;
    if (!['xlsx', 'pdf'].includes(format)) return res.status(400).json({ error: 'Geçersiz biçim (xlsx | pdf)' });

    const where = { ...branchFilter(req) };
    if (status === 'active') where.isActive = true;
    else if (status === 'passive') where.isActive = false;
    if (firm) where.firm = firm;
    if (department) where.department = department;
    if (['KURUM', 'SAHIS'].includes(ownerType)) where.ownerType = ownerType;
    const kindFilter = parseKind(vehicleKind);
    if (kindFilter !== null && kindFilter !== undefined) where.vehicleKind = kindFilter;
    if (search) {
      where.OR = [
        { plateNumber: { contains: String(search).replace(/\s/g, ''), mode: 'insensitive' } },
        { name: { contains: String(search), mode: 'insensitive' } },
        { firm: { contains: String(search), mode: 'insensitive' } },
        { department: { contains: String(search), mode: 'insensitive' } },
      ];
    }
    const plates = await prisma.freePlate.findMany({ where, include: PLATE_INCLUDE });

    // Başlıkta gösterilecek filtre özeti
    const parts = [];
    if (req.query.branchId) {
      const b = await prisma.branch.findUnique({ where: { id: String(req.query.branchId) }, select: { name: true } });
      if (b) parts.push(`Şube: ${b.name}`);
    }
    if (firm) parts.push(`Firma: ${firm}`);
    if (department) parts.push(`Birim: ${department}`);
    if (ownerType) parts.push(`Tür: ${ownerType === 'KURUM' ? 'Kurum' : 'Şahıs'}`);
    if (kindFilter !== null && kindFilter !== undefined) parts.push(`Araç türü: ${mibos.TASIT_TIP[kindFilter]}`);
    parts.push(`Durum: ${{ active: 'Aktif', passive: 'Pasif', all: 'Tümü' }[status] || 'Aktif'}`);
    if (search) parts.push(`Arama: "${search}"`);
    const meta = { filterText: parts.join('  ·  ') };

    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'pdf') {
      const buf = await freePlateExport.buildPdf(plates, meta);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Izinli_Plakalar_${stamp}.pdf"`);
      return res.send(buf);
    }
    const buf = await freePlateExport.buildExcel(plates, meta);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Izinli_Plakalar_${stamp}.xlsx"`);
    res.send(buf);
  } catch (err) { next(err); }
});

// Yeni izinli plaka ekle
router.post('/', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { plateNumber, name, description, branchId, institutionId, companyId, personGroup, vehicleInfo, reference } = req.body;
    // Elle (Şahıs) ekleme: Firma üç seçenekten biri, Referans zorunlu; birim ve araç türü yok.
    if (!PERSON_CATEGORIES.includes(personGroup)) return res.status(400).json({ error: 'Grup seçimi zorunlu (Meclis Üyesi, EBB Kurum Personeli, Dış Kurum Personeli)' });
    if (!String(reference || '').trim()) return res.status(400).json({ error: 'Referans zorunlu' });
    const kind = null;
    if (kind === undefined) return res.status(400).json({ error: 'Geçersiz araç türü' });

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
        personGroup,
        reference: String(reference).trim(),
        department: null,
        vehicleInfo: vehicleInfo || null,
        vehicleKind: kind,
        institutionId: institutionId || null,
        companyId: companyId || null,
        branchId,
        isActive: true,
      },
      include: PLATE_INCLUDE,
    });

    audit.created(req, freePlate);
    res.status(201).json(freePlate);
    syncWhitelist(branchId, normalized, name, true);
  } catch (err) { next(err); }
});

// İzinli plaka güncelle
router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const before = await prisma.freePlate.findUnique({ where: { id: req.params.id }, include: PLATE_INCLUDE });
    if (!before) return res.status(404).json({ error: 'İzinli plaka bulunamadı' });
    // Kurum kayıtları servisten (MİBOS) gelir ve oradan güncellenir; elle düzenlenemez. Yalnız Şahıs kayıtları düzenlenir.
    if (before.ownerType === 'KURUM') return res.status(403).json({ error: 'Kurum araçları servisten gelir, düzenlenemez' });

    // Şubesiz (eski global) kaydı yalnız ADMIN düzenleyebilir; diğerleri yalnız kendi şubesindekini.
    if (before.branchId) assertBranchAccess(req, before.branchId);
    else if (req.user.role !== 'ADMIN') return res.status(403).json({ error: 'Bu kayda erişim yetkiniz yok' });

    const { plateNumber, name, description, branchId, institutionId, companyId, isActive, firm, department, vehicleInfo, vehicleKind, ownerType, reference, personGroup } = req.body;
    const data = {};
    // Kayıt türü (Kurum/Şahıs) elle değiştirilemez: Kurum yalnız servisten gelir.
    if (reference !== undefined) data.reference = String(reference || '').trim() || null;
    if (plateNumber !== undefined) data.plateNumber = normalizePlate(plateNumber);
    if (name !== undefined) data.name = name;
    if (description !== undefined) data.description = description || null;
    if (firm !== undefined) data.firm = firm || null;
    if (personGroup !== undefined) data.personGroup = personGroup || null;
    if (department !== undefined) data.department = department || null;
    if (vehicleInfo !== undefined) data.vehicleInfo = vehicleInfo || null;
    if (vehicleKind !== undefined) {
      const kind = parseKind(vehicleKind);
      if (kind === undefined) return res.status(400).json({ error: 'Geçersiz araç türü' });
      data.vehicleKind = kind;
    }
    if (institutionId !== undefined) data.institutionId = institutionId || null;
    if (companyId !== undefined) data.companyId = companyId || null;
    if (isActive !== undefined) data.isActive = !!isActive;

    // Şahıs kaydı: Grup üç seçenekten biri, Referans dolu olmalı; birim ve araç türü tutulmaz.
    if ((data.ownerType || before.ownerType) === 'SAHIS') {
      const nextGroup = data.personGroup !== undefined ? data.personGroup : before.personGroup;
      const nextRef = data.reference !== undefined ? data.reference : before.reference;
      if (!PERSON_CATEGORIES.includes(nextGroup)) return res.status(400).json({ error: 'Grup seçimi zorunlu (Meclis Üyesi, EBB Kurum Personeli, Dış Kurum Personeli)' });
      if (!nextRef) return res.status(400).json({ error: 'Referans zorunlu' });
      data.firm = null;
      data.department = null;
      data.vehicleKind = null;
    } else {
      data.personGroup = null; // Kurum kaydında grup tutulmaz
    }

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
    audit.updated(req, before, freePlate);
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
    const freePlate = await prisma.freePlate.findUnique({ where: { id: req.params.id }, include: PLATE_INCLUDE });
    if (!freePlate) return res.status(404).json({ error: 'İzinli plaka bulunamadı' });
    if (freePlate.branchId) assertBranchAccess(req, freePlate.branchId);
    else if (req.user.role !== 'ADMIN') return res.status(403).json({ error: 'Bu kayda erişim yetkiniz yok' });

    await prisma.freePlate.update({ where: { id: req.params.id }, data: { isActive: false } });
    audit.deleted(req, freePlate);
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

    if (imported) audit.bulk(req, { source: 'Toplu import', branchId, plates: rows.map((r) => r.plate), skipped });
    res.json({ success: true, imported, skipped, errors, total: rows.length + errors.length });
  } catch (err) { next(err); }
});

module.exports = router;
