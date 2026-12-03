// ============================================================
// hikvision.routes.js — kamera yönetimi (şube izolasyonlu)
// ANPR olaylarını şube bilgisayarındaki ParkNet Desktop işler; sunucuda ANPR işleme yoktur.
// ============================================================
const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch, branchFilter, assertBranchAccess, canAccessBranch } = require('../middleware/auth');
const { HikvisionISAPI } = require('../services/hikvision.service');
const { encrypt } = require('../config/encryption');
const logger = require('../config/logger');

// Snapshot cache — aynı kameraya 2sn içinde tekrar istek gelirse kameraya gitme
const _snapshotCache = new Map(); // cameraId → { data, contentType, at }
const SNAPSHOT_CACHE_MS = 2000;

const CAMERA_INCLUDE = { branch: { select: { id: true, name: true } }, gate: { select: { id: true, name: true } } };
const maskCamera = (c) => ({ ...c, password: '********' });

/** Kamerayı getirir; yoksa 404, kullanıcının şubesinde değilse 403 yanıtlar ve null döner. */
async function findAccessibleCamera(req, res) {
  const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
  if (!camera) { res.status(404).json({ error: 'Kamera bulunamadı' }); return null; }
  if (!canAccessBranch(req, camera.branchId)) { res.status(403).json({ error: 'Bu kameraya erişim yetkiniz yok' }); return null; }
  return camera;
}

/** Kapı seçildiyse aynı şubeye ait olmalı. */
async function validateGate(gateId, branchId) {
  if (!gateId) return null;
  const gate = await prisma.gate.findUnique({ where: { id: gateId }, select: { branchId: true } });
  if (!gate || gate.branchId !== branchId) {
    throw Object.assign(new Error('Kapı, kameranın şubesine ait olmalı'), { status: 400 });
  }
  return gateId;
}

// ========== KAMERA YÖNETİMİ ==========

router.get('/cameras', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const cameras = await prisma.camera.findMany({
      where: branchFilter(req),
      include: CAMERA_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    res.json(cameras.map(maskCamera));
  } catch (err) { next(err); }
});

router.post('/cameras', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { branchId, gateId, name, ipAddress, port, username, password, type, model } = req.body;
    if (!branchId || !name || !ipAddress || !password) {
      return res.status(400).json({ error: 'Şube, ad, IP ve şifre zorunlu' });
    }
    assertBranchAccess(req, branchId);
    const camera = await prisma.camera.create({
      data: {
        branchId, gateId: await validateGate(gateId || null, branchId), name, ipAddress,
        port: port || 80, username: username || 'admin', password: encrypt(password), type: type || 'ENTRY', model,
      },
      include: CAMERA_INCLUDE,
    });
    res.status(201).json(maskCamera(camera));
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

router.put('/cameras/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const existing = await findAccessibleCamera(req, res);
    if (!existing) return;
    const updates = {};
    ['name', 'ipAddress', 'port', 'username', 'type', 'model', 'isActive'].forEach((key) => {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    });
    // Şifre şifrelenmiş saklanır; maskeli değer ('********') gelirse değiştirilmez
    if (req.body.password && req.body.password !== '********') updates.password = encrypt(req.body.password);
    if (req.body.gateId !== undefined) updates.gateId = await validateGate(req.body.gateId || null, existing.branchId);
    const camera = await prisma.camera.update({ where: { id: req.params.id }, data: updates });
    res.json(maskCamera(camera));
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

router.post('/cameras/:id/test', authenticate, async (req, res, next) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;
    const result = await new HikvisionISAPI(camera).testConnection();
    if (result.success) {
      await prisma.camera.update({
        where: { id: camera.id },
        data: { lastSeen: new Date(), model: result.model, serialNumber: result.serialNumber },
      });
    }
    res.json(result);
  } catch (err) { next(err); }
});

// Kamera ↔ sunucu bağlantı testi (HTTP Listening ayarlarını kontrol eder)
router.post('/cameras/:id/test-push', authenticate, async (req, res, next) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;
    const serverIp = req.body.serverIp || req.hostname || req.ip;
    const serverPort = req.body.serverPort || process.env.PORT || 3000;
    const result = await new HikvisionISAPI(camera).testPushConnection(serverIp, serverPort);
    if (result.serverToCamera) {
      await prisma.camera.update({ where: { id: camera.id }, data: { lastSeen: new Date() } });
    }
    res.json(result);
  } catch (err) { next(err); }
});

// Kameranın şubesindeki aktif izinli plakaları kamera whitelist'ine yükle
router.post('/cameras/:id/sync-whitelist', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;
    const plates = await prisma.freePlate.findMany({
      where: { branchId: camera.branchId, isActive: true },
      select: { plateNumber: true, name: true },
    });
    const result = await new HikvisionISAPI(camera).syncWhitelist(plates);
    res.json({ message: 'Whitelist senkronize edildi', total: plates.length, ...result });
  } catch (err) { next(err); }
});

router.post('/cameras/:id/open-barrier', authenticate, async (req, res, next) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;
    const result = await new HikvisionISAPI(camera).triggerAlarmOutput(req.body.outputId || 1);
    logger.info(`[Bariyer] Uzaktan açma: ${camera.name} (${req.user.email || req.user.role}) → ${result ? 'OK' : 'HATA'}`);
    res.json({ success: result, message: result ? 'Bariyer açıldı' : 'Bariyer açılamadı' });
  } catch (err) { next(err); }
});

router.post('/cameras/:id/close-barrier', authenticate, async (req, res, next) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;
    const result = await new HikvisionISAPI(camera).closeAlarmOutput(req.body.outputId || 1);
    res.json({ success: result, message: result ? 'Bariyer kapatıldı' : 'Bariyer kapatılamadı' });
  } catch (err) { next(err); }
});

// ========== KAMERA SNAPSHOT ==========

// img src olarak kullanılacağı için authenticate query param'dan (?token=) da token kabul eder
router.get('/cameras/:id/snapshot', authenticate, async (req, res) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;

    const cached = _snapshotCache.get(req.params.id);
    if (cached && Date.now() - cached.at < SNAPSHOT_CACHE_MS) {
      res.set('Content-Type', cached.contentType);
      res.set('Cache-Control', 'no-cache, no-store');
      return res.send(cached.data);
    }

    const isapi = new HikvisionISAPI(camera);
    const snapshot = await isapi.getSnapshot();
    _snapshotCache.set(req.params.id, { data: snapshot.data, contentType: snapshot.contentType, at: Date.now() });

    res.set('Content-Type', snapshot.contentType);
    res.set('Cache-Control', 'no-cache, no-store');
    res.send(snapshot.data);
  } catch (err) {
    logger.error(`Snapshot hatası (${req.params.id}): ${err.message}`);
    res.status(502).json({ error: 'Kameradan görüntü alınamadı' });
  }
});

// ========== KAMERA CODEC AYARI (MJPEG'e çevirmek için) ==========
router.post('/cameras/:id/set-stream-codec', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;

    const channel = parseInt(req.body.channel) || 102;
    const codec = (req.body.codec || 'MJPEG').toUpperCase();

    const isapi = new HikvisionISAPI(camera);
    const result = await isapi.setStreamCodec(channel, codec);
    logger.info(`[Kamera] Codec değişti: ${camera.name} kanal ${channel} → ${codec} (${result.success ? 'OK' : 'HATA'})`);
    res.json(result);
  } catch (err) {
    logger.error(`Codec değişim hatası: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ========== KAMERA MJPEG STREAM ==========

router.get('/cameras/:id/stream', authenticate, async (req, res) => {
  try {
    const camera = await findAccessibleCamera(req, res);
    if (!camera) return;

    const isapi = new HikvisionISAPI(camera);
    const channel = parseInt(req.query.channel) || 102;

    // Hikvision'dan JPEG snapshot'ları hızla çek, doğrudan res'e multipart/x-mixed-replace olarak yaz.
    // PassThrough yok — writeback doğrudan HTTP socket'ine. TCP_NODELAY ile her frame anında gönderiliyor.
    const boundary = 'parknet-mjpeg-boundary';
    const INTERVAL_MS = 120; // ~8 fps

    let stopped = false;
    const stopAll = () => { stopped = true; };
    req.on('close', stopAll);
    req.on('error', stopAll);

    // İlk frame al — hata olursa 502 dön
    let firstBuf;
    try {
      firstBuf = await isapi.fetchPictureBuffer(channel);
    } catch (err) {
      logger.error(`Stream hatası (${req.params.id}): ${err.message}`);
      return res.status(502).json({ error: 'Kameradan stream alınamadı' });
    }

    // Başlıkları gönder — IIS/ARR buffer'ının minimuma inmesi için
    res.set('Content-Type', `multipart/x-mixed-replace;boundary=${boundary}`);
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Connection', 'close'); // IIS persistent connection'da buffer'ı tetikleyebiliyor
    res.set('Content-Encoding', 'identity');
    res.set('X-Accel-Buffering', 'no');
    res.set('X-No-Compression', '1');
    res.flushHeaders();

    // TCP NODELAY — chunk'ları hemen gönder (Nagle algoritmasını kapat)
    if (res.socket && typeof res.socket.setNoDelay === 'function') {
      res.socket.setNoDelay(true);
    }

    const writeFrame = (buf) => {
      res.write(`--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`);
      res.write(buf);
      res.write('\r\n');
    };

    writeFrame(firstBuf);

    const tick = async () => {
      if (stopped || res.writableEnded) return;
      try {
        const buf = await isapi.fetchPictureBuffer(channel);
        if (stopped || res.writableEnded) return;
        writeFrame(buf);
      } catch (err) {
        logger.warn(`[MJPEG] Frame atlandı (${req.params.id}): ${err.message}`);
      }
      setTimeout(tick, INTERVAL_MS);
    };
    setTimeout(tick, INTERVAL_MS);
  } catch (err) {
    logger.error(`Stream hatası (${req.params.id}): ${err.message}`);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Kameradan stream alınamadı' });
    }
  }
});

module.exports = router;
