// ============================================================
// branch.routes.js
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');

router.get('/', authenticate, async (req, res, next) => {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true },
      include: {
        _count: {
          select: {
            vehicleLogs: { where: { status: 'PARKED' } },
            subscribers: { where: { status: 'ACTIVE' } },
          },
        },
        cameras: { select: { id: true, name: true, type: true, isActive: true, lastSeen: true } },
      },
      orderBy: { name: 'asc' },
    });

    const result = branches.map((b) => ({
      ...b,
      occupied: b._count.vehicleLogs,
      available: b.capacity - b._count.vehicleLogs,
      occupancyRate: Math.round((b._count.vehicleLogs / b.capacity) * 100),
      activeSubscribers: b._count.subscribers,
    }));

    res.json(result);
  } catch (err) { next(err); }
});

router.post('/', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const branch = await prisma.branch.create({ data: req.body });
    res.status(201).json(branch);
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const branch = await prisma.branch.update({ where: { id: req.params.id }, data: req.body });
    // Branch değişince ilgili kameraların cache'ini temizle
    const svc = req.app.get('hikvisionService');
    if (svc) svc.invalidateBranch(req.params.id);
    res.json(branch);
  } catch (err) { next(err); }
});

router.delete('/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    await prisma.branch.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ message: 'Şube devre dışı bırakıldı' });
  } catch (err) { next(err); }
});

// Abone kayıt QR kodu — müşteri otoparkta QR'ı okutur, ?sube= ile şube otomatik seçilir
router.get('/:id/qr', authenticate, async (req, res, next) => {
  try {
    const QRCode = require('qrcode');
    const branch = await prisma.branch.findUnique({
      where: { id: req.params.id },
      select: { id: true, name: true },
    });
    if (!branch) return res.status(404).json({ error: 'Şube bulunamadı' });

    const frontendUrl = (process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*')
      ? process.env.FRONTEND_URL
      : `${req.protocol}://${req.get('host')}`;
    const url = `${frontendUrl}/abone-kayit?sube=${branch.id}`;

    const format = (req.query.format || 'png').toLowerCase();
    const size = Math.min(parseInt(req.query.size) || 600, 2000);

    if (format === 'svg') {
      const svg = await QRCode.toString(url, { type: 'svg', width: size, margin: 1, errorCorrectionLevel: 'M' });
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Content-Disposition', `inline; filename="qr-${branch.id}.svg"`);
      return res.send(svg);
    }
    if (format === 'json') {
      const dataUrl = await QRCode.toDataURL(url, { width: size, margin: 1, errorCorrectionLevel: 'M' });
      return res.json({ url, dataUrl, branchName: branch.name });
    }
    const buffer = await QRCode.toBuffer(url, { width: size, margin: 1, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="qr-${branch.id}.png"`);
    res.send(buffer);
  } catch (err) { next(err); }
});

router.get('/:id/stats', authenticate, async (req, res, next) => {
  try {
    const branchId = req.params.id;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [branch, occupied, todayEntries, todayExits, todayRevenue] = await Promise.all([
      prisma.branch.findUnique({ where: { id: branchId }, select: { capacity: true } }),
      prisma.vehicleLog.count({ where: { branchId, status: { in: ['PARKED', 'ENTRY_PENDING'] } } }),
      prisma.vehicleLog.count({ where: { branchId, entryTime: { gte: today } } }),
      prisma.vehicleLog.count({ where: { branchId, exitTime: { gte: today } } }),
      prisma.payment.aggregate({
        where: { branchId, paidAt: { gte: today }, status: 'COMPLETED' },
        _sum: { amount: true },
      }),
    ]);

    res.json({ occupied, capacity: branch?.capacity || 0, todayEntries, todayExits, todayRevenue: todayRevenue._sum.amount || 0 });
  } catch (err) { next(err); }
});

module.exports = router;
