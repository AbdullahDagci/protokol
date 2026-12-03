// ============================================================
// gate.routes.js — kapı yönetimi (şube izolasyonlu)
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, branchFilter, assertBranchAccess } = require('../middleware/auth');

// Body'den kabul edilen alanlar (LED tabela ayarları dahil)
function pickGateData(body = {}) {
  const data = {};
  if (body.name !== undefined) data.name = String(body.name).trim();
  if (body.isActive !== undefined) data.isActive = !!body.isActive;
  if (body.ledDisplayIp !== undefined) data.ledDisplayIp = body.ledDisplayIp || null;
  if (body.ledDisplayPort !== undefined) data.ledDisplayPort = body.ledDisplayPort ? Number(body.ledDisplayPort) : null;
  if (body.ledDisplayType !== undefined) data.ledDisplayType = body.ledDisplayType || null;
  return data;
}

router.get('/', authenticate, async (req, res, next) => {
  try {
    const gates = await prisma.gate.findMany({
      where: { isActive: true, ...branchFilter(req) },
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
    const { branchId } = req.body;
    if (!branchId) return res.status(400).json({ error: 'Şube seçimi zorunlu' });
    assertBranchAccess(req, branchId);
    const data = pickGateData(req.body);
    if (!data.name) return res.status(400).json({ error: 'Kapı adı zorunlu' });
    const gate = await prisma.gate.create({ data: { ...data, branchId } });
    res.status(201).json(gate);
  } catch (err) { next(err); }
});

router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const existing = await prisma.gate.findUnique({ where: { id: req.params.id }, select: { branchId: true } });
    if (!existing) return res.status(404).json({ error: 'Kapı bulunamadı' });
    assertBranchAccess(req, existing.branchId);
    const data = pickGateData(req.body);
    if (req.body.branchId !== undefined && req.body.branchId !== existing.branchId) {
      assertBranchAccess(req, req.body.branchId);
      data.branchId = req.body.branchId;
    }
    const gate = await prisma.gate.update({ where: { id: req.params.id }, data });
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
