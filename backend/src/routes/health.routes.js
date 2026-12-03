const router = require('express').Router();
const os = require('os');
const fs = require('fs');
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const logger = require('../config/logger');

router.get('/detailed', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const checks = {};

    // Database
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.database = { status: 'ok' };
    } catch (e) { checks.database = { status: 'error', message: e.message }; }

    // Redis
    try {
      const { getRedis } = require('../config/redis');
      const redis = getRedis();
      const pong = await redis.ping();
      const info = await redis.info('memory');
      const memMatch = info.match(/used_memory_human:(\S+)/);
      checks.redis = { status: pong === 'PONG' ? 'ok' : 'error', memory: memMatch?.[1] };
    } catch (e) { checks.redis = { status: 'error', message: e.message }; }

    // Cameras
    try {
      const cameras = await prisma.camera.findMany({ where: { isActive: true }, select: { id: true, name: true, ipAddress: true, lastSeen: true } });
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
      checks.cameras = cameras.map(c => ({
        name: c.name, ip: c.ipAddress,
        status: c.lastSeen && c.lastSeen > fiveMinAgo ? 'online' : 'offline',
        lastSeen: c.lastSeen,
      }));
    } catch (e) { checks.cameras = { status: 'error', message: e.message }; }

    // Validators
    try {
      const gates = await prisma.gate.findMany({ where: { isActive: true, serialBridgeUrl: { not: null } }, select: { name: true, serialBridgeUrl: true } });
      checks.validators = gates.map(g => ({ name: g.name, url: g.serialBridgeUrl }));
    } catch (e) { checks.validators = { status: 'error' }; }

    // System
    checks.system = {
      uptime: process.uptime(),
      nodeVersion: process.version,
      memory: process.memoryUsage(),
      osUptime: os.uptime(),
      loadAvg: os.loadavg(),
      platform: os.platform(),
      totalMem: os.totalmem(),
      freeMem: os.freemem(),
    };

    // Disk (uploads dir)
    try {
      const uploadDir = process.env.UPLOAD_DIR || 'uploads';
      if (fs.existsSync(uploadDir)) {
        const files = fs.readdirSync(`${uploadDir}/anpr`).length;
        checks.storage = { anprPhotos: files };
      }
    } catch { checks.storage = { anprPhotos: 0 }; }

    // Vehicle stats
    const [parked, pendingPayment] = await Promise.all([
      prisma.vehicleLog.count({ where: { status: 'PARKED' } }),
      prisma.vehicleLog.count({ where: { status: 'PAYMENT_PENDING' } }),
    ]);
    checks.parking = { parked, pendingPayment };

    res.json({ status: 'ok', timestamp: new Date(), checks });
  } catch (err) { next(err); }
});

module.exports = router;
