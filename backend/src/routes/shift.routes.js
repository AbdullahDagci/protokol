const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const logger = require('../config/logger');

// Vardiya başlat
router.post('/start', authenticate, async (req, res, next) => {
  try {
    const { startingCash, notes } = req.body;
    const branchId = req.user.branchId || req.body.branchId;
    if (!branchId) return res.status(400).json({ error: 'Şube belirtilmeli' });

    // Açık vardiya var mı?
    const existing = await prisma.shift.findFirst({
      where: { userId: req.user.id, status: 'OPEN' },
    });
    if (existing) return res.status(400).json({ error: 'Zaten açık bir vardiyanız var' });

    const shift = await prisma.shift.create({
      data: {
        userId: req.user.id,
        branchId,
        gateId: req.user.gateId || req.body.gateId || null,
        startingCash: startingCash || 0,
        notes,
      },
    });
    res.status(201).json(shift);
  } catch (err) { next(err); }
});

// Vardiya kapat
router.post('/:id/close', authenticate, async (req, res, next) => {
  try {
    const { endingCash, notes } = req.body;
    const shift = await prisma.shift.findUnique({ where: { id: req.params.id } });
    if (!shift) return res.status(404).json({ error: 'Vardiya bulunamadı' });
    if (shift.status === 'CLOSED') return res.status(400).json({ error: 'Vardiya zaten kapatılmış' });
    if (shift.userId !== req.user.id && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Sadece kendi vardiyanızı kapatabilirsiniz' });
    }

    const updated = await prisma.shift.update({
      where: { id: req.params.id },
      data: { endedAt: new Date(), endingCash: endingCash || 0, notes: notes || shift.notes, status: 'CLOSED' },
    });
    res.json(updated);
  } catch (err) { next(err); }
});

// Aktif vardiya
router.get('/current', authenticate, async (req, res, next) => {
  try {
    const shift = await prisma.shift.findFirst({
      where: { userId: req.user.id, status: 'OPEN' },
      include: { branch: { select: { name: true } }, gate: { select: { name: true } } },
    });
    res.json(shift);
  } catch (err) { next(err); }
});

// Vardiya listesi
router.get('/', authenticate, async (req, res, next) => {
  try {
    const where = {};
    if (req.query.branchId) where.branchId = req.query.branchId;
    if (req.query.userId) where.userId = req.query.userId;
    if (req.user.role !== 'ADMIN' && req.user.role !== 'MANAGER') where.userId = req.user.id;

    const shifts = await prisma.shift.findMany({
      where,
      include: { user: { select: { name: true, email: true } }, branch: { select: { name: true } }, gate: { select: { name: true } } },
      orderBy: { startedAt: 'desc' },
      take: parseInt(req.query.limit || '50'),
    });
    res.json(shifts);
  } catch (err) { next(err); }
});

// Vardiya raporu
router.get('/:id/report', authenticate, async (req, res, next) => {
  try {
    const shift = await prisma.shift.findUnique({
      where: { id: req.params.id },
      include: { user: { select: { name: true } }, branch: { select: { name: true } }, gate: { select: { name: true } } },
    });
    if (!shift) return res.status(404).json({ error: 'Vardiya bulunamadı' });

    const endTime = shift.endedAt || new Date();

    // Vardiya süresindeki ödemeler
    const payments = await prisma.payment.findMany({
      where: {
        branchId: shift.branchId,
        status: 'COMPLETED',
        paidAt: { gte: shift.startedAt, lte: endTime },
      },
      select: { amount: true, paymentMethod: true },
    });

    const totalRevenue = payments.reduce((s, p) => s + parseFloat(p.amount), 0);
    const byMethod = {};
    payments.forEach(p => {
      byMethod[p.paymentMethod] = (byMethod[p.paymentMethod] || 0) + parseFloat(p.amount);
    });

    // Araç giriş/çıkış sayıları
    const entries = await prisma.vehicleLog.count({
      where: { branchId: shift.branchId, entryTime: { gte: shift.startedAt, lte: endTime } },
    });
    const exits = await prisma.vehicleLog.count({
      where: { branchId: shift.branchId, exitTime: { gte: shift.startedAt, lte: endTime } },
    });

    res.json({
      shift,
      summary: {
        totalRevenue,
        paymentCount: payments.length,
        byMethod,
        vehicleEntries: entries,
        vehicleExits: exits,
        duration: Math.round((endTime - shift.startedAt) / (1000 * 60)), // dakika
      },
    });
  } catch (err) { next(err); }
});

module.exports = router;
