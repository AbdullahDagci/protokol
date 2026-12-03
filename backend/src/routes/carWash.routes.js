const router = require('express').Router();
const { authenticate, authorize } = require('../middleware/auth');
const { CarWashService } = require('../services/car-wash.service');
const { SystemLogService } = require('../services/systemLog.service');

// İndirimleri listele
router.get('/', authenticate, async (req, res, next) => {
  try {
    const { branchId, status, startDate, endDate, page, limit } = req.query;
    const result = await CarWashService.listDiscounts({
      branchId,
      status,
      startDate,
      endDate,
      page: parseInt(page) || 1,
      limit: parseInt(limit) || 50,
    });
    res.json(result);
  } catch (err) { next(err); }
});

// Yeni indirim oluştur
router.post('/', authenticate, async (req, res, next) => {
  try {
    const { plateNumber, branchId, freeMinutes, notes } = req.body;
    if (!plateNumber || !branchId) {
      return res.status(400).json({ error: 'Plaka ve şube zorunludur' });
    }

    const discount = await CarWashService.createDiscount({
      plateNumber,
      branchId,
      freeMinutes: freeMinutes || 120,
      createdBy: req.user?.name || req.user?.email,
      notes,
    });

    SystemLogService.info('CAR_WASH', `Araç yıkama indirimi: ${discount.plateNumber}`, {
      plateNumber: discount.plateNumber,
      branchId,
      freeMinutes: discount.freeMinutes,
    }, { branchId, userId: req.user?.id });

    res.status(201).json(discount);
  } catch (err) {
    if (err.message.includes('zaten aktif')) {
      return res.status(409).json({ error: err.message });
    }
    next(err);
  }
});

// İndirim iptal et
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const discount = await CarWashService.cancelDiscount(req.params.id);
    SystemLogService.info('CAR_WASH', `Araç yıkama indirimi iptal edildi: ${discount.plateNumber}`, {
      discountId: discount.id,
    }, { userId: req.user?.id });
    res.json(discount);
  } catch (err) { next(err); }
});

// Plaka için aktif indirim kontrolü
router.get('/check/:plateNumber', authenticate, async (req, res, next) => {
  try {
    const { branchId } = req.query;
    const discount = await CarWashService.findActiveDiscount(req.params.plateNumber, branchId);
    res.json({ hasDiscount: !!discount, discount });
  } catch (err) { next(err); }
});

module.exports = router;
