const router = require('express').Router();
const { authenticate, authorize } = require('../middleware/auth');
const { SystemLogService } = require('../services/systemLog.service');
const { prisma } = require('../config/database');

// Sistem loglarını sorgula (sadece ADMIN)
router.get('/', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const { category, level, startDate, endDate, limit = 50, offset = 0 } = req.query;
    const result = await SystemLogService.query({ category, level, startDate, endDate, limit, offset });
    // Kim yaptı: userId → ad / kullanıcı adı
    const ids = [...new Set(result.logs.map((l) => l.userId).filter(Boolean))];
    const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, username: true, email: true } }) : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    result.logs = result.logs.map((l) => {
      const u = l.userId ? byId.get(l.userId) : null;
      return { ...l, userName: u ? (u.name || u.username || u.email) : null };
    });
    res.json(result);
  } catch (err) { next(err); }
});

module.exports = router;
