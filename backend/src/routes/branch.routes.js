// ============================================================
// branch.routes.js — şube yönetimi (izolasyonlu)
// ADMIN: tüm şubeler; diğer roller: yalnız atanmış şubeler.
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, branchFilter, assertBranchAccess } = require('../middleware/auth');

// Body'den yalnız bu alanlar kabul edilir (mass-assignment koruması)
function pickBranchData(body = {}) {
  const data = {};
  for (const k of ['name', 'address', 'city', 'district']) {
    if (body[k] !== undefined) data[k] = body[k];
  }
  for (const k of ['latitude', 'longitude']) {
    if (body[k] !== undefined) data[k] = body[k] === null || body[k] === '' ? null : Number(body[k]);
  }
  if (body.capacity !== undefined) data.capacity = Number(body.capacity) || 0;
  return data;
}

router.get('/', authenticate, async (req, res, next) => {
  try {
    const branches = await prisma.branch.findMany({
      where: { isActive: true, ...branchFilter(req, 'id') },
      include: {
        _count: { select: { vehicleLogs: { where: { status: 'PARKED' } } } },
        cameras: { select: { id: true, name: true, type: true, isActive: true, lastSeen: true } },
      },
      orderBy: { name: 'asc' },
    });

    const result = branches.map((b) => ({
      ...b,
      occupied: b._count.vehicleLogs,
      available: b.capacity - b._count.vehicleLogs,
      occupancyRate: b.capacity > 0 ? Math.round((b._count.vehicleLogs / b.capacity) * 100) : 0,
    }));

    res.json(result);
  } catch (err) { next(err); }
});

router.post('/', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const data = pickBranchData(req.body);
    if (!data.name) return res.status(400).json({ error: 'Şube adı zorunlu' });
    if (data.address === undefined) data.address = '';
    if (data.capacity === undefined) data.capacity = 0;
    const branch = await prisma.branch.create({ data });
    res.status(201).json(branch);
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    assertBranchAccess(req, req.params.id);
    const branch = await prisma.branch.update({ where: { id: req.params.id }, data: pickBranchData(req.body) });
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

router.get('/:id/stats', authenticate, async (req, res, next) => {
  try {
    const branchId = req.params.id;
    assertBranchAccess(req, branchId);
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [branch, occupied, todayEntries, todayExits] = await Promise.all([
      prisma.branch.findUnique({ where: { id: branchId }, select: { capacity: true } }),
      prisma.vehicleLog.count({ where: { branchId, status: { in: ['PARKED', 'ENTRY_PENDING'] } } }),
      prisma.vehicleLog.count({ where: { branchId, entryTime: { gte: today } } }),
      prisma.vehicleLog.count({ where: { branchId, exitTime: { gte: today } } }),
    ]);

    res.json({ occupied, capacity: branch?.capacity || 0, todayEntries, todayExits });
  } catch (err) { next(err); }
});

module.exports = router;
