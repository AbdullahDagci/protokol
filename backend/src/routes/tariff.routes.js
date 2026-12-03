const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const PricingService = require('../services/pricing.service');

router.get('/', authenticate, async (req, res, next) => {
  try {
    const tariffs = await prisma.tariff.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      include: { timeRules: { where: { isActive: true }, orderBy: { startHour: 'asc' } } },
    });
    res.json(tariffs);
  } catch (err) { next(err); }
});

router.post('/', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (req.body.validStartTime && !timeRegex.test(req.body.validStartTime)) {
      return res.status(400).json({ error: 'validStartTime HH:MM formatında olmalı' });
    }
    if (req.body.validEndTime && !timeRegex.test(req.body.validEndTime)) {
      return res.status(400).json({ error: 'validEndTime HH:MM formatında olmalı' });
    }
    const tariff = await prisma.tariff.create({ data: req.body });
    res.status(201).json(tariff);
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (req.body.validStartTime && !timeRegex.test(req.body.validStartTime)) {
      return res.status(400).json({ error: 'validStartTime HH:MM formatında olmalı' });
    }
    if (req.body.validEndTime && !timeRegex.test(req.body.validEndTime)) {
      return res.status(400).json({ error: 'validEndTime HH:MM formatında olmalı' });
    }
    const tariff = await prisma.tariff.update({ where: { id: req.params.id }, data: req.body });
    res.json(tariff);
  } catch (err) { next(err); }
});

router.delete('/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const [subscriberCount, vehicleLogCount] = await Promise.all([
      prisma.subscriber.count({ where: { tariffId: req.params.id } }),
      prisma.vehicleLog.count({ where: { tariffId: req.params.id } }),
    ]);

    if (subscriberCount > 0) {
      return res.status(400).json({
        error: `Bu tarifeye bağlı ${subscriberCount} abone var. Önce abonelikleri değiştirin.`,
      });
    }

    if (vehicleLogCount > 0) {
      await prisma.tariff.update({ where: { id: req.params.id }, data: { isActive: false } });
      res.json({ message: 'Tarife pasife alındı (geçmiş kayıtlar mevcut)' });
    } else {
      await prisma.tariff.delete({ where: { id: req.params.id } });
      res.json({ message: 'Tarife silindi' });
    }
  } catch (err) { next(err); }
});

// ========== ZAMAN KURALLARI ==========

// Tarife'nin zaman kurallarını getir
router.get('/:id/time-rules', authenticate, async (req, res, next) => {
  try {
    const rules = await prisma.tariffTimeRule.findMany({
      where: { tariffId: req.params.id },
      orderBy: [{ dayType: 'asc' }, { startHour: 'asc' }],
    });
    res.json(rules);
  } catch (err) { next(err); }
});

// Yeni zaman kuralı ekle
router.post('/:id/time-rules', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { dayType, startHour, endHour, price } = req.body;

    if (startHour === undefined || endHour === undefined || price === undefined) {
      return res.status(400).json({ error: 'startHour, endHour ve price gerekli' });
    }
    if (startHour < 0 || startHour > 23 || endHour < 1 || endHour > 24) {
      return res.status(400).json({ error: 'Başlangıç 0-23, bitiş 1-24 arasında olmalı' });
    }
    if (startHour >= endHour) {
      return res.status(400).json({ error: 'Başlangıç saati bitiş saatinden küçük olmalı' });
    }

    const rule = await prisma.tariffTimeRule.create({
      data: {
        tariffId: req.params.id,
        dayType: dayType || 'ALL',
        startHour: parseInt(startHour),
        endHour: parseInt(endHour),
        price: parseFloat(price),
      },
    });
    res.status(201).json(rule);
  } catch (err) { next(err); }
});

// Kural güncelle
router.put('/:id/time-rules/:ruleId', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { dayType, startHour, endHour, price, isActive } = req.body;
    const data = {};
    if (dayType !== undefined) data.dayType = dayType;
    if (startHour !== undefined) data.startHour = parseInt(startHour);
    if (endHour !== undefined) data.endHour = parseInt(endHour);
    if (price !== undefined) data.price = parseFloat(price);
    if (isActive !== undefined) data.isActive = isActive;

    const rule = await prisma.tariffTimeRule.update({
      where: { id: req.params.ruleId },
      data,
    });
    res.json(rule);
  } catch (err) { next(err); }
});

// Kural sil
router.delete('/:id/time-rules/:ruleId', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    await prisma.tariffTimeRule.delete({ where: { id: req.params.ruleId } });
    res.json({ message: 'Kural silindi' });
  } catch (err) { next(err); }
});

// Fiyat önizleme
router.get('/:id/preview', authenticate, async (req, res, next) => {
  try {
    const { entryTime, exitTime } = req.query;
    if (!entryTime || !exitTime) {
      return res.status(400).json({ error: 'entryTime ve exitTime gerekli' });
    }

    const tariff = await prisma.tariff.findUnique({
      where: { id: req.params.id },
      include: { timeRules: { where: { isActive: true } } },
    });
    if (!tariff) return res.status(404).json({ error: 'Tarife bulunamadı' });

    const amount = await PricingService.calculateAmount(tariff, new Date(entryTime), new Date(exitTime));
    const durationMinutes = Math.ceil((new Date(exitTime) - new Date(entryTime)) / (1000 * 60));

    res.json({ amount, durationMinutes, tariffName: tariff.name });
  } catch (err) { next(err); }
});

module.exports = router;
