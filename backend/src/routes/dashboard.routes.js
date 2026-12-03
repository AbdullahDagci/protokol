const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch } = require('../middleware/auth');

router.get('/stats', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId } = req.query;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const branchFilter = branchId ? { branchId } : {};
    const branchWhere = branchId ? { id: branchId, isActive: true } : { isActive: true };

    const [branches, totalParked, activeSubscribers, todayRevenue, todayEntries, todayExits] = await Promise.all([
      prisma.branch.findMany({ where: branchWhere, select: { id: true, name: true, capacity: true } }),
      prisma.vehicleLog.count({ where: { status: 'PARKED', ...branchFilter } }),
      prisma.subscriber.count({ where: { status: 'ACTIVE', endDate: { gte: new Date() }, ...branchFilter } }),
      prisma.payment.aggregate({
        where: { paidAt: { gte: today }, status: 'COMPLETED', ...branchFilter },
        _sum: { amount: true },
      }),
      prisma.vehicleLog.count({ where: { entryTime: { gte: today }, ...branchFilter } }),
      prisma.vehicleLog.count({ where: { exitTime: { gte: today }, ...branchFilter } }),
    ]);

    const totalCapacity = branches.reduce((s, b) => s + b.capacity, 0);

    res.json({
      totalBranches: branches.length,
      totalCapacity,
      totalParked,
      totalAvailable: totalCapacity - totalParked,
      occupancyRate: totalCapacity > 0 ? Math.round((totalParked / totalCapacity) * 100) : 0,
      activeSubscribers,
      todayRevenue: parseFloat(todayRevenue._sum.amount || 0),
      todayEntries,
      todayExits,
    });
  } catch (err) { next(err); }
});

router.get('/hourly', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId } = req.query;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const where = { entryTime: { gte: today } };
    if (branchId) where.branchId = branchId;

    const logs = await prisma.vehicleLog.findMany({
      where,
      select: { entryTime: true },
    });

    const hourly = {};
    for (let h = 0; h < 24; h++) hourly[h] = 0;
    logs.forEach((l) => {
      const hour = new Date(l.entryTime).getHours();
      hourly[hour]++;
    });

    res.json(Object.entries(hourly).map(([hour, count]) => ({ hour: parseInt(hour), count })));
  } catch (err) { next(err); }
});

router.get('/revenue', authenticate, async (req, res, next) => {
  try {
    const { days = 7 } = req.query;
    const start = new Date();
    start.setDate(start.getDate() - parseInt(days));
    start.setHours(0, 0, 0, 0);

    const payments = await prisma.payment.findMany({
      where: { paidAt: { gte: start }, status: 'COMPLETED' },
      select: { amount: true, paymentMethod: true, paidAt: true },
    });

    const daily = {};
    payments.forEach((p) => {
      const day = p.paidAt.toISOString().split('T')[0];
      if (!daily[day]) daily[day] = { date: day, total: 0, kentkart: 0, temassizKart: 0 };
      daily[day].total += parseFloat(p.amount);
      if (p.paymentMethod === 'KENTKART') daily[day].kentkart += parseFloat(p.amount);
      if (p.paymentMethod === 'TEMASSIZ_KART') daily[day].temassizKart += parseFloat(p.amount);
    });

    res.json(Object.values(daily).sort((a, b) => a.date.localeCompare(b.date)));
  } catch (err) { next(err); }
});

// Çoklu şube karşılaştırma raporu
router.get('/branch-comparison', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    // ISO date string → LOCAL gün başı/sonu (UTC parse edilirse TZ kayması olur)
    const parseYmd = (s, endOfDay = false) => {
      if (!s) { const d = new Date(); if (!endOfDay) d.setHours(0,0,0,0); return d; }
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
    };
    const start = parseYmd(startDate, false);
    const end = parseYmd(endDate, true);

    const branches = await prisma.branch.findMany({ where: { isActive: true }, select: { id: true, name: true, capacity: true } });

    const result = await Promise.all(branches.map(async (branch) => {
      const [revenue, entries, exits, occupied] = await Promise.all([
        prisma.payment.aggregate({ where: { branchId: branch.id, status: 'COMPLETED', paidAt: { gte: start, lte: end } }, _sum: { amount: true }, _count: true }),
        prisma.vehicleLog.count({ where: { branchId: branch.id, entryTime: { gte: start, lte: end } } }),
        prisma.vehicleLog.count({ where: { branchId: branch.id, exitTime: { gte: start, lte: end } } }),
        prisma.vehicleLog.count({ where: { branchId: branch.id, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING'] } } }),
      ]);

      return {
        branchId: branch.id,
        branchName: branch.name,
        capacity: branch.capacity,
        occupied,
        available: Math.max(0, branch.capacity - occupied),
        revenue: parseFloat(revenue._sum.amount || 0),
        paymentCount: revenue._count,
        entries,
        exits,
      };
    }));

    res.json(result);
  } catch (err) { next(err); }
});

module.exports = router;
