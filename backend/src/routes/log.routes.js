const router = require('express').Router();
const { authenticate, authorize } = require('../middleware/auth');
const { SystemLogService } = require('../services/systemLog.service');

// Sistem loglarını sorgula (sadece ADMIN)
router.get('/', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const { category, level, startDate, endDate, limit = 50, offset = 0 } = req.query;
    const result = await SystemLogService.query({ category, level, startDate, endDate, limit, offset });
    res.json(result);
  } catch (err) { next(err); }
});

module.exports = router;
