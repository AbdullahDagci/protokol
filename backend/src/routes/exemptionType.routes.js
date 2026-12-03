// ============================================================
// exemptionType.routes.js — Çıkış istisna tipleri (Gazi, Şehit Yakını, Engelli vb.)
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');

// Listele (aktif/tümü)
router.get('/', authenticate, async (req, res, next) => {
  try {
    const where = req.query.all === '1' ? {} : { isActive: true };
    const types = await prisma.exemptionType.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });
    res.json(types);
  } catch (err) { next(err); }
});

// Oluştur
router.post('/', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { code, label, description, freeMinutes, sortOrder } = req.body;
    if (!code || !label) return res.status(400).json({ error: 'code ve label gerekli' });
    const cleanCode = String(code).toUpperCase().replace(/\s+/g, '_').trim();
    const minutes = Math.max(0, parseInt(freeMinutes ?? 120, 10) || 0);
    const type = await prisma.exemptionType.create({
      data: {
        code: cleanCode,
        label: label.trim(),
        description: description?.trim() || null,
        freeMinutes: minutes,
        sortOrder: parseInt(sortOrder ?? 0, 10) || 0,
      },
    });
    res.status(201).json(type);
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Bu kod zaten mevcut' });
    next(err);
  }
});

// Güncelle
router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const data = {};
    if (req.body.code !== undefined) data.code = String(req.body.code).toUpperCase().replace(/\s+/g, '_').trim();
    if (req.body.label !== undefined) data.label = req.body.label.trim();
    if (req.body.description !== undefined) data.description = req.body.description?.trim() || null;
    if (req.body.freeMinutes !== undefined) data.freeMinutes = Math.max(0, parseInt(req.body.freeMinutes, 10) || 0);
    if (req.body.sortOrder !== undefined) data.sortOrder = parseInt(req.body.sortOrder, 10) || 0;
    if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;

    const type = await prisma.exemptionType.update({ where: { id: req.params.id }, data });
    res.json(type);
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Bu kod zaten mevcut' });
    if (err.code === 'P2025') return res.status(404).json({ error: 'İstisna tipi bulunamadı' });
    next(err);
  }
});

// Sil (soft delete)
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    await prisma.exemptionType.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ success: true });
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ error: 'İstisna tipi bulunamadı' });
    next(err);
  }
});

module.exports = router;
