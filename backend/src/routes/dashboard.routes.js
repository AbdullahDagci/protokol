// ============================================================
// dashboard.routes.js — özet geçiş istatistikleri (şube izolasyonlu)
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, enforceBranch, branchFilter } = require('../middleware/auth');

router.get('/stats', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const logFilter = branchFilter(req);
    const branchWhere = { isActive: true, ...branchFilter(req, 'id') };

    const [branches, totalParked, todayEntries, todayExits] = await Promise.all([
      prisma.branch.findMany({ where: branchWhere, select: { id: true, name: true, capacity: true } }),
      prisma.vehicleLog.count({ where: { status: 'PARKED', ...logFilter } }),
      prisma.vehicleLog.count({ where: { entryTime: { gte: today }, ...logFilter } }),
      prisma.vehicleLog.count({ where: { exitTime: { gte: today }, ...logFilter } }),
    ]);

    const totalCapacity = branches.reduce((s, b) => s + b.capacity, 0);
    res.json({
      totalBranches: branches.length,
      totalCapacity,
      totalParked,
      totalAvailable: totalCapacity - totalParked,
      occupancyRate: totalCapacity > 0 ? Math.round((totalParked / totalCapacity) * 100) : 0,
      todayEntries,
      todayExits,
    });
  } catch (err) { next(err); }
});

router.get('/hourly', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const logs = await prisma.vehicleLog.findMany({
      where: { entryTime: { gte: today }, ...branchFilter(req) },
      select: { entryTime: true },
    });

    const hourly = {};
    for (let h = 0; h < 24; h++) hourly[h] = 0;
    logs.forEach((l) => { hourly[new Date(l.entryTime).getHours()]++; });

    res.json(Object.entries(hourly).map(([hour, count]) => ({ hour: parseInt(hour, 10), count })));
  } catch (err) { next(err); }
});

module.exports = router;
