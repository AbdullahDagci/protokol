// ============================================================
// gate.routes.js
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');

router.get('/', authenticate, async (req, res, next) => {
  try {
    const where = { isActive: true };
    if (req.query.branchId) {
      where.branchId = req.query.branchId;
    }

    const gates = await prisma.gate.findMany({
      where,
      include: {
        branch: { select: { id: true, name: true } },
        cameras: { select: { id: true, name: true, type: true } },
        users: { select: { id: true, name: true } },
      },
      orderBy: { name: 'asc' },
    });

    res.json(gates);
  } catch (err) { next(err); }
});

router.post('/', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { branchId, name, serialBridgeUrl } = req.body;
    const gate = await prisma.gate.create({ data: { branchId, name, serialBridgeUrl } });
    res.status(201).json(gate);
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { name, branchId, isActive, serialBridgeUrl } = req.body;
    const gate = await prisma.gate.update({
      where: { id: req.params.id },
      data: { name, branchId, isActive, serialBridgeUrl },
    });
    // Gate değişince ilgili kameraların cache'ini temizle
    const svc = req.app.get('hikvisionService');
    if (svc) svc.invalidateAllCameras();
    res.json(gate);
  } catch (err) { next(err); }
});

router.delete('/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    await prisma.gate.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ message: 'Kapı devre dışı bırakıldı' });
  } catch (err) { next(err); }
});

module.exports = router;
