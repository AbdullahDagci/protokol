const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');

// Kurum ve şirketler tüm şubelerin ortak kullandığı global referans verisidir.
// Bir şubenin kullanıcısı diğer şubeleri etkileyemesin diye yazma işlemleri yalnız ADMIN'e açıktır;
// diğer roller listeyi okuyabilir (izinli plaka formundaki kurum/şirket seçimi için).

// Kurumlari listele (aktif) — istege bagli sirketleriyle birlikte
router.get('/', authenticate, async (req, res, next) => {
  try {
    const withCompanies = req.query.withCompanies === '1' || req.query.withCompanies === 'true';
    const institutions = await prisma.institution.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      include: withCompanies
        ? { companies: { where: { isActive: true }, orderBy: { name: 'asc' } } }
        : undefined,
    });
    res.json(institutions);
  } catch (err) { next(err); }
});

// Bir kurumun sirketlerini listele (aktif)
router.get('/:id/companies', authenticate, async (req, res, next) => {
  try {
    const companies = await prisma.company.findMany({
      where: { institutionId: req.params.id, isActive: true },
      orderBy: { name: 'asc' },
    });
    res.json(companies);
  } catch (err) { next(err); }
});

// Yeni kurum ekle
router.post('/', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const name = (req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Kurum adı gerekli' });
    const existing = await prisma.institution.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (existing) {
      if (!existing.isActive) {
        const revived = await prisma.institution.update({ where: { id: existing.id }, data: { isActive: true } });
        return res.status(201).json(revived);
      }
      return res.status(409).json({ error: 'Bu kurum zaten kayıtlı' });
    }
    const institution = await prisma.institution.create({ data: { name } });
    res.status(201).json(institution);
  } catch (err) { next(err); }
});

// Kurum güncelle
router.put('/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const data = {};
    if (req.body.name !== undefined) data.name = String(req.body.name).trim();
    if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;
    const institution = await prisma.institution.update({ where: { id: req.params.id }, data });
    res.json(institution);
  } catch (err) { next(err); }
});

// Kurum sil (soft delete) — bagli sirketler de pasiflenir
router.delete('/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    await prisma.$transaction([
      prisma.company.updateMany({ where: { institutionId: req.params.id }, data: { isActive: false } }),
      prisma.institution.update({ where: { id: req.params.id }, data: { isActive: false } }),
    ]);
    res.json({ message: 'Kurum silindi' });
  } catch (err) { next(err); }
});

// Kuruma sirket ekle
router.post('/:id/companies', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const name = (req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Şirket adı gerekli' });
    const institution = await prisma.institution.findUnique({ where: { id: req.params.id } });
    if (!institution) return res.status(404).json({ error: 'Kurum bulunamadı' });
    const existing = await prisma.company.findFirst({
      where: { institutionId: req.params.id, name: { equals: name, mode: 'insensitive' } },
    });
    if (existing) {
      if (!existing.isActive) {
        const revived = await prisma.company.update({ where: { id: existing.id }, data: { isActive: true } });
        return res.status(201).json(revived);
      }
      return res.status(409).json({ error: 'Bu şirket bu kurumda zaten kayıtlı' });
    }
    const company = await prisma.company.create({ data: { name, institutionId: req.params.id } });
    res.status(201).json(company);
  } catch (err) { next(err); }
});

// Sirket guncelle
router.put('/companies/:companyId', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const data = {};
    if (req.body.name !== undefined) data.name = String(req.body.name).trim();
    if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;
    const company = await prisma.company.update({ where: { id: req.params.companyId }, data });
    res.json(company);
  } catch (err) { next(err); }
});

// Sirket sil (soft delete)
router.delete('/companies/:companyId', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    await prisma.company.update({ where: { id: req.params.companyId }, data: { isActive: false } });
    res.json({ message: 'Şirket silindi' });
  } catch (err) { next(err); }
});

module.exports = router;
