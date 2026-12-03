const router = require('express').Router();
const { parseStringPromise } = require('xml2js');
const { prisma } = require('../config/database');
const { authenticate, authorize, authenticateCamera, enforceBranch } = require('../middleware/auth');
const { HikvisionISAPI } = require('../services/hikvision.service');
const { encrypt } = require('../config/encryption');
const logger = require('../config/logger');

// Sunucu tarafı mükerrer plaka engeli (aynı plaka + kamera, 5sn içinde tekrar gelirse yoksay)
const recentPlates = new Map(); // key: `cameraIp:plate` → timestamp

// Snapshot cache — aynı kameraya 2sn içinde tekrar istek gelirse kameraya gitme
const _snapshotCache = new Map(); // cameraId → { data, contentType, at }
const SNAPSHOT_CACHE_MS = 2000;
const DEDUP_INTERVAL = 5000; // 5 saniye
setInterval(() => {
  const now = Date.now();
  for (const [key, time] of recentPlates) {
    if (now - time > DEDUP_INTERVAL) recentPlates.delete(key);
  }
}, 10000);

// ========== KAMERA YÖNETİMİ ==========

router.get('/cameras', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const where = {};
    if (req.query.branchId) where.branchId = req.query.branchId;
    const cameras = await prisma.camera.findMany({
      where,
      include: { branch: { select: { id: true, name: true } }, gate: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json(cameras.map((c) => ({ ...c, password: '********' })));
  } catch (err) { next(err); }
});

router.post('/cameras', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { branchId, gateId, name, ipAddress, port, username, password, type, model } = req.body;
    const camera = await prisma.camera.create({
      data: { branchId, gateId: gateId || null, name, ipAddress, port: port || 80, username: username || 'admin', password: encrypt(password), type: type || 'ENTRY', model },
      include: { branch: { select: { id: true, name: true } }, gate: { select: { id: true, name: true } } },
    });
    // Kameraya HTTP Push ayarını otomatik yap (fire-and-forget)
    try {
      const serverIp = process.env.SERVER_IP || '10.10.25.10';
      const serverPort = parseInt(process.env.PORT || '3000');
      const isapi = new HikvisionISAPI({ ipAddress, port: port || 80, username: username || 'admin', password });
      isapi.configureHttpPush(serverIp, serverPort).catch(() => {});
    } catch (_) {}
    res.status(201).json({ ...camera, password: '********' });
  } catch (err) { next(err); }
});

router.put('/cameras/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const updates = {};
    if (req.body.gateId !== undefined) updates.gateId = req.body.gateId || null;
    ['name', 'ipAddress', 'port', 'username', 'password', 'type', 'model', 'isActive'].forEach((key) => {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    });
    const camera = await prisma.camera.update({ where: { id: req.params.id }, data: updates });
    // AlertStream cache'i güncelle
    const svc = req.app.get('hikvisionService');
    if (svc) svc.invalidateCamera(req.params.id);
    res.json({ ...camera, password: '********' });
  } catch (err) { next(err); }
});

router.post('/cameras/:id/test', authenticate, async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });
    const isapi = new HikvisionISAPI(camera);
    const result = await isapi.testConnection();
    if (result.success) {
      await prisma.camera.update({
        where: { id: camera.id },
        data: { lastSeen: new Date(), model: result.model, serialNumber: result.serialNumber },
      });
    }
    res.json(result);
  } catch (err) { next(err); }
});

// Kamera → Sunucu push bağlantı testi
// HTTP Listening ayarlarını kontrol eder ve manualCapture tetikler
router.post('/cameras/:id/test-push', authenticate, async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

    // Sunucu IP'sini bul (req.hostname veya req.body'den)
    const serverIp = req.body.serverIp || req.hostname || req.ip;
    const serverPort = req.body.serverPort || process.env.PORT || 3000;

    const isapi = new HikvisionISAPI(camera);
    const result = await isapi.testPushConnection(serverIp, serverPort);

    // lastSeen güncelle (sunucu→kamera başarılıysa)
    if (result.serverToCamera) {
      await prisma.camera.update({
        where: { id: camera.id },
        data: { lastSeen: new Date() },
      });
    }

    res.json(result);
  } catch (err) { next(err); }
});

router.post('/cameras/:id/sync-whitelist', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });
    const now = new Date();
    const subscribers = await prisma.subscriber.findMany({
      where: {
        branchId: camera.branchId,
        status: { notIn: ['CANCELLED', 'SUSPENDED'] },
        startDate: { lte: now },
        endDate: { gte: now },
      },
    });
    const isapi = new HikvisionISAPI(camera);
    const result = await isapi.syncWhitelist(subscribers);
    res.json({ message: 'Whitelist senkronize edildi', total: subscribers.length, ...result });
  } catch (err) { next(err); }
});

router.post('/cameras/:id/open-barrier', authenticate, async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });
    const isapi = new HikvisionISAPI(camera);
    const result = await isapi.triggerAlarmOutput(req.body.outputId || 1);
    res.json({ success: result, message: result ? 'Bariyer açıldı' : 'Bariyer açılamadı' });
  } catch (err) { next(err); }
});

router.post('/cameras/:id/close-barrier', authenticate, async (req, res, next) => {
  try {
    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });
    const isapi = new HikvisionISAPI(camera);
    const result = await isapi.closeAlarmOutput(req.body.outputId || 1);
    res.json({ success: result, message: result ? 'Bariyer kapatıldı' : 'Bariyer kapatılamadı' });
  } catch (err) { next(err); }
});

// ========== KAMERA SNAPSHOT ==========

router.get('/cameras/:id/snapshot', async (req, res) => {
  try {
    // img src olarak kullanılacağı için query param'dan token kabul et
    const token = req.query.token || (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).end();

    const jwt = require('jsonwebtoken');
    try {
      jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return res.status(401).end();
    }

    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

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
router.post('/cameras/:id/set-stream-codec', async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Auth gerekli' });
    const jwt = require('jsonwebtoken');
    try { jwt.verify(token, process.env.JWT_SECRET); } catch { return res.status(401).json({ error: 'Geçersiz token' }); }

    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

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

router.get('/cameras/:id/stream', async (req, res) => {
  try {
    const token = req.query.token || (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).end();

    const jwt = require('jsonwebtoken');
    try {
      jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return res.status(401).end();
    }

    const camera = await prisma.camera.findUnique({ where: { id: req.params.id } });
    if (!camera) return res.status(404).json({ error: 'Kamera bulunamadı' });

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

// ========== ANPR EVENT CALLBACK ==========

/**
 * Hikvision kameradan gelen ANPR alarm callback
 *
 * Kamera konfigürasyonu:
 *   Configuration > Network > Advanced > HTTP Listening
 *   URL: http://<SERVER_IP>:3000/api/hikvision/anpr-event
 *
 * Kamera XML veya multipart/form-data gönderir.
 * XML içinde EventNotificationAlert > ANPR bilgisi bulunur.
 */
// ANPR istek sayacı — kameradan gelen her isteği takip et
let anprRequestCount = 0;

// Hikvision kameralar standart dışı multipart veya XML gönderir — ham body'yi okuyup kendimiz parse ediyoruz
const MAX_RAW_BODY_SIZE = 10 * 1024 * 1024; // 10MB
const captureRawBody = (req, res, next) => {
  const ct = req.headers['content-type'] || '';
  if (ct.includes('multipart') || ct.includes('xml') || (!ct.includes('json') && !ct.includes('urlencoded'))) {
    const chunks = [];
    let totalSize = 0;
    req.on('data', (chunk) => {
      totalSize += chunk.length;
      if (totalSize > MAX_RAW_BODY_SIZE) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      req.rawBodyBuffer = buf;                   // JPEG binary korumak için
      req.rawBody = buf.toString('latin1');      // latin1 byte-safe — XML regex için
      next();
    });
    req.on('error', () => next());
  } else {
    next();
  }
};

// Multipart body içindeki image/jpeg parçalarını çıkar (Hikvision ANPR push'u plakayı JPEG olarak gömer)
function extractEmbeddedJpegs(buffer, contentType) {
  if (!buffer || !Buffer.isBuffer(buffer)) return [];
  const boundaryMatch = contentType?.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
  if (!boundaryMatch) return [];
  const boundary = Buffer.from('--' + (boundaryMatch[1] || boundaryMatch[2]));
  const results = [];
  let pos = 0;
  while (pos < buffer.length) {
    const start = buffer.indexOf(boundary, pos);
    if (start < 0) break;
    const next = buffer.indexOf(boundary, start + boundary.length);
    if (next < 0) break;
    // Parça başı: boundary'den sonra \r\n
    const partStart = start + boundary.length;
    // Header/body ayrımı: ilk \r\n\r\n
    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), partStart);
    if (headerEnd < 0 || headerEnd > next) { pos = next; continue; }
    const headers = buffer.slice(partStart, headerEnd).toString('latin1').toLowerCase();
    // Parçanın gövdesi: \r\n\r\n sonrası, bir sonraki boundary'den önce \r\n yoksayılır
    let bodyStart = headerEnd + 4;
    let bodyEnd = next;
    // Gövde sonundaki \r\n'yi at
    if (buffer[bodyEnd - 2] === 0x0D && buffer[bodyEnd - 1] === 0x0A) bodyEnd -= 2;
    if (headers.includes('image/jpeg') || headers.includes('image/jpg')) {
      const jpeg = buffer.slice(bodyStart, bodyEnd);
      // JPEG magic bytes kontrolü: FF D8 FF
      if (jpeg.length > 3 && jpeg[0] === 0xFF && jpeg[1] === 0xD8 && jpeg[2] === 0xFF) {
        results.push(jpeg);
      }
    }
    pos = next;
  }
  return results;
}

// Hikvision kamera bağlantı testi (GET) — SPA fallback'e düşmemesi için
router.get('/anpr-event', (req, res) => {
  logger.info(`[ANPR GET] Bağlantı testi — IP: ${req.ip}`);
  // Kamera Connection: close gönderse bile bağlantıyı açık tut
  req.headers.connection = 'keep-alive';
  res.set('Content-Type', 'application/xml');
  res.set('Connection', 'keep-alive');
  res.set('Keep-Alive', 'timeout=120');
  res.status(200).send(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<ResponseStatus version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">' +
    '<requestURL>/ISAPI/Event/notification/httpHosts</requestURL>' +
    '<statusCode>1</statusCode>' +
    '<statusString>OK</statusString>' +
    '<subStatusCode>ok</subStatusCode>' +
    '</ResponseStatus>'
  );
});

router.post('/anpr-event', authenticateCamera, captureRawBody, async (req, res, next) => {
  try {
    anprRequestCount++;
    const debugRequestId = `REQ-${anprRequestCount}-${Date.now()}`;
    const sourceIpDebug = (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').replace('::ffff:', '').trim();
    // Kamera Connection: close gönderse bile bağlantıyı açık tut
    req.headers.connection = 'keep-alive';
    logger.info(`[ANPR REQUEST #${anprRequestCount}] Yeni istek geldi — Method: ${req.method}, IP: ${req.ip}, Connection: keep-alive (forced)`);

    // Debug: ham isteği tüm client'lara gönder (ANPR Test sayfası için)
    req.io?.emit('anpr-debug', {
      id: debugRequestId,
      type: 'request',
      requestNumber: anprRequestCount,
      timestamp: new Date().toISOString(),
      sourceIp: sourceIpDebug,
      method: req.method,
      url: req.originalUrl,
      headers: {
        'content-type': req.headers['content-type'] || '',
        'connection': req.headers['connection'] || '',
        'user-agent': req.headers['user-agent'] || '',
        'x-real-ip': req.headers['x-real-ip'] || '',
        'x-forwarded-for': req.headers['x-forwarded-for'] || '',
        'content-length': req.headers['content-length'] || '',
      },
      rawBody: (req.rawBody || '').substring(0, 3000),
    });

    // Hikvision ISAPI protokolü — kamera XML ResponseStatus yanıtı bekler
    // JSON veya yanlış format dönülürse kamera sonraki event'leri göndermez!
    // Helmet security header'larını kaldır (kameranın basit HTTP client'ını şaşırtır)
    res.removeHeader('X-Content-Type-Options');
    res.removeHeader('X-Frame-Options');
    res.removeHeader('X-DNS-Prefetch-Control');
    res.removeHeader('X-Download-Options');
    res.removeHeader('X-Permitted-Cross-Domain-Policies');
    res.removeHeader('Referrer-Policy');
    res.removeHeader('Cross-Origin-Opener-Policy');
    res.removeHeader('Cross-Origin-Resource-Policy');
    res.removeHeader('Origin-Agent-Cluster');
    res.removeHeader('Strict-Transport-Security');
    res.removeHeader('Content-Security-Policy');
    res.set('Content-Type', 'application/xml');
    res.set('Connection', 'keep-alive');
    res.set('Keep-Alive', 'timeout=120');
    const xmlResponse =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<ResponseStatus version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">' +
      '<requestURL>/ISAPI/Event/notification/httpHosts</requestURL>' +
      '<statusCode>1</statusCode>' +
      '<statusString>OK</statusString>' +
      '<subStatusCode>ok</subStatusCode>' +
      '</ResponseStatus>';
    res.set('Content-Length', Buffer.byteLength(xmlResponse));
    res.status(200).send(xmlResponse);

    const contentType = req.headers['content-type'] || '';
    const sourceIpEarly = (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').replace('::ffff:', '').trim();
    logger.info(`[HTTP Callback] İstek geldi — IP: ${sourceIpEarly}, Content-Type: ${contentType}, rawBody: ${req.rawBody ? req.rawBody.length + 'b' : 'yok'}`);

    let plateNumber = null;
    let confidence = null;
    let vehicleType = null;
    let vehicleColor = null;
    let captureTime = new Date();

    // Multipart'ta gömülü JPEG'i şimdi çıkar (kameranın algılama anındaki kare)
    // En büyük JPEG araç+plaka kombinasyonu olur; biz onu tercih ediyoruz
    const embeddedJpegs = extractEmbeddedJpegs(req.rawBodyBuffer, req.headers['content-type']);
    const embeddedJpeg = embeddedJpegs.length > 0
      ? embeddedJpegs.reduce((a, b) => (b.length > a.length ? b : a))
      : null;
    if (embeddedJpeg) logger.info(`[HTTP Callback] Gömülü JPEG bulundu (${embeddedJpeg.length}b, ${embeddedJpegs.length} parça)`);

    // Ham body'den XML çıkar (multipart veya düz XML)
    const rawBody = req.rawBody || (typeof req.body === 'string' ? req.body : null);

    if (rawBody) {
      // Multipart body'den XML parçasını regex ile çıkar
      const xmlMatch = rawBody.match(/<EventNotificationAlert[\s\S]*?<\/EventNotificationAlert>/);
      if (xmlMatch) {
        const xml = xmlMatch[0];
        logger.info(`[HTTP Callback] XML bulundu (${xml.length}b)`);

        // eventType kontrolü — sadece ANPR/vehicleDetection işle
        const eventTypeMatch = xml.match(/<eventType>([^<]+)<\/eventType>/);
        const eventType = eventTypeMatch ? eventTypeMatch[1] : '';

        if (eventType !== 'vehicleDetection' && eventType !== 'ANPR') {
          logger.debug(`[HTTP Callback] ANPR değil, atlanıyor — eventType: ${eventType}`);
          req.io?.emit('anpr-debug', { id: debugRequestId, type: 'skipped', timestamp: new Date().toISOString(), reason: `eventType: ${eventType} (ANPR değil)`, sourceIp: sourceIpDebug });
          return;
        }

        // Plaka bilgisini REGEX ile çıkar (AlertStream ile aynı mantık — tüm Hikvision modelleriyle uyumlu)
        const plateMatch = xml.match(/<licensePlate>([^<]+)<\/licensePlate>/) ||
                            xml.match(/<plateNumber>([^<]+)<\/plateNumber>/) ||
                            xml.match(/<plateNum>([^<]+)<\/plateNum>/);
        if (plateMatch) {
          plateNumber = plateMatch[1].trim();
        }

        const confMatch = xml.match(/<confidence>([^<]+)<\/confidence>/) ||
                           xml.match(/<plateConfidence>([^<]+)<\/plateConfidence>/);
        confidence = confMatch ? parseFloat(confMatch[1]) : null;

        const dateTimeMatch = xml.match(/<dateTime>([^<]+)<\/dateTime>/);
        if (dateTimeMatch) captureTime = new Date(dateTimeMatch[1]);

        const vTypeMatch = xml.match(/<vehicleType>([^<]+)<\/vehicleType>/);
        vehicleType = vTypeMatch ? vTypeMatch[1] : null;

        const vColorMatch = xml.match(/<vehicleColor>([^<]+)<\/vehicleColor>/);
        vehicleColor = vColorMatch ? vColorMatch[1] : null;

        logger.info(`[HTTP Callback] XML parsed — eventType: ${eventType}, plaka: ${plateNumber}, güven: ${confidence}`);
      } else {
        // XML tag bulunamadı — tüm body'yi logla (debug)
        logger.warn(`[HTTP Callback] XML bulunamadı — body ilk 500 karakter: ${rawBody.substring(0, 500)}`);
        return;
      }
    } else if (contentType.includes('json') && req.body) {
      // JSON formatı
      const data = req.body;
      plateNumber = data.plateNumber || data.licensePlate || data.plateNum;
      confidence = data.confidence;
      vehicleType = data.vehicleType;
      vehicleColor = data.vehicleColor;
      if (data.captureTime) captureTime = new Date(data.captureTime);
    }

    if (!plateNumber) {
      // Plaka okunamadı — kayıt + fotoğraf oluştur
      logger.warn(`[HTTP Callback] plaka okunamadı (Content-Type: ${contentType})`);
      const srcIp = (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').replace('::ffff:', '').trim();
      let unreadCam = await prisma.camera.findFirst({ where: { ipAddress: srcIp, isActive: true }, include: { branch: true, gate: true } });
      if (!unreadCam && rawBody) {
        const ipM = rawBody.match(/<ipAddress>([^<]+)<\/ipAddress>/);
        if (ipM) unreadCam = await prisma.camera.findFirst({ where: { ipAddress: ipM[1].trim(), isActive: true }, include: { branch: true, gate: true } });
      }
      if (unreadCam) {
        const isEntry = unreadCam.type === 'ENTRY' || unreadCam.type === 'BOTH';
        let photoUrl = null;
        let vehicleLogId = null;
        if (isEntry) {
          const unreadLog = await prisma.vehicleLog.create({
            data: { branchId: unreadCam.branchId, cameraId: unreadCam.id, plateNumber: 'OKUNAMADI', status: 'PARKED', notes: 'Plaka okunamadı — operatör düzeltmeli' },
          });
          vehicleLogId = unreadLog.id;
          try {
            const snapshotSvc = require('../services/snapshot.service');
            photoUrl = embeddedJpeg
              ? await snapshotSvc.saveEmbeddedJpeg(unreadLog.id, embeddedJpeg, 'OKUNAMADI', 'entry')
              : await snapshotSvc.captureEntry(unreadLog.id, unreadCam, 'OKUNAMADI');
          } catch (_) {}
          // Bariyeri aç — operatör daha sonra plakayı düzeltir, araç girişi engellenmemeli
          try {
            const isapi = new HikvisionISAPI(unreadCam);
            const opened = await isapi.triggerAlarmOutput();
            if (opened) {
              logger.info(`[HTTP Callback] OKUNAMADI — bariyer açıldı (${unreadCam.name})`);
            } else {
              logger.warn(`[HTTP Callback] OKUNAMADI — bariyer açılamadı (${unreadCam.name})`);
            }
          } catch (barrErr) {
            logger.error(`[HTTP Callback] OKUNAMADI bariyer hatası: ${barrErr.message}`);
          }
          req.io?.to(`branch:${unreadCam.branchId}`).emit('plate-unreadable', { cameraId: unreadCam.id, cameraName: unreadCam.name, branchId: unreadCam.branchId, gateId: unreadCam.gateId, vehicleLogId: unreadLog.id, direction: 'in', photoUrl });
          req.io?.to(`branch:${unreadCam.branchId}`).emit('vehicle-entry', { id: unreadLog.id, plateNumber: 'OKUNAMADI', branchId: unreadCam.branchId, branchName: unreadCam.branch.name, unreadable: true });
          logger.info(`[HTTP Callback] Plaka okunamadı — giriş kaydı oluşturuldu (${unreadCam.name})`);
        } else {
          try {
            const snapshotSvc = require('../services/snapshot.service');
            photoUrl = embeddedJpeg
              ? await snapshotSvc.saveEmbeddedJpeg(null, embeddedJpeg, 'OKUNAMADI', 'exit')
              : await snapshotSvc.captureExit(null, unreadCam, 'OKUNAMADI');
          } catch (_) {}
          req.io?.to(`branch:${unreadCam.branchId}`).emit('plate-unreadable', { cameraId: unreadCam.id, cameraName: unreadCam.name, branchId: unreadCam.branchId, gateId: unreadCam.gateId, direction: 'out', photoUrl });
          logger.info(`[HTTP Callback] Plaka okunamadı — çıkış kamerası, fotoğraf çekildi (${unreadCam.name})`);
        }
        try { const { AlertService } = require('../services/alert.service'); AlertService.createAlert({ branchId: unreadCam.branchId, type: 'PLATE_UNREADABLE', severity: 'WARNING', title: `Plaka okunamadı (${unreadCam.name})`, cameraId: unreadCam.id, gateId: unreadCam.gateId, details: { photoUrl, vehicleLogId, direction: isEntry ? 'in' : 'out' } }, req.io); } catch (_) {}
      }
      return;
    }

    plateNumber = plateNumber.replace(/\s+/g, '').toUpperCase();

    // 2.4 — Düşük güven skorlu plakalar filtreleme
    const MIN_CONFIDENCE = parseInt(process.env.MIN_PLATE_CONFIDENCE) || 60;
    if (confidence !== null && confidence < MIN_CONFIDENCE) {
      logger.warn(`[HTTP Callback] düşük güven skoru — ${plateNumber} (%${confidence})`);
      req.io?.emit('anpr-debug', { id: debugRequestId, type: 'skipped', timestamp: new Date().toISOString(), reason: `Düşük güven: ${plateNumber} (%${confidence})`, sourceIp: sourceIpDebug });
      return;
    }

    // Okunamayan plaka kontrolü — geçersiz plaka değerleri de "okunamadı" olarak işle
    const INVALID_PLATES = ['UNKNOWN', 'NOPLAT', 'NOPLATE', '无', '---', '000000'];
    // Türk plaka formatı: {2 rakam şehir kodu}{1-3 harf}{2-4 rakam}
    // I, O, Q, W, X Türk plakalarında kullanılmaz — bunlar kamera misread'i
    const TR_PLATE_RE = /^[0-9]{2}[A-Z]{1,3}[0-9]{2,4}$/;
    const TR_INVALID_CHAR_RE = /[IOQWX]/;
    const isInvalidTurkishPlate = !TR_PLATE_RE.test(plateNumber) || TR_INVALID_CHAR_RE.test(plateNumber);
    if (INVALID_PLATES.includes(plateNumber) || /^[^A-Z0-9]+$/.test(plateNumber) || /^0+$/.test(plateNumber) || isInvalidTurkishPlate) {
      logger.warn(`ANPR Callback: geçersiz plaka değeri — ${plateNumber}`);
      const sourceIp2 = (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').replace('::ffff:', '').trim();
      let cam = await prisma.camera.findFirst({ where: { ipAddress: sourceIp2, isActive: true }, include: { branch: true, gate: true } });
      if (!cam && rawBody) {
        const ipMatch2 = rawBody.match(/<ipAddress>([^<]+)<\/ipAddress>/);
        if (ipMatch2) cam = await prisma.camera.findFirst({ where: { ipAddress: ipMatch2[1].trim(), isActive: true }, include: { branch: true, gate: true } });
      }
      if (cam) {
        const isEntry = cam.type === 'ENTRY' || cam.type === 'BOTH';
        let photoUrl = null;
        let vehicleLogId = null;
        if (isEntry) {
          const unreadLog = await prisma.vehicleLog.create({
            data: { branchId: cam.branchId, cameraId: cam.id, plateNumber: 'OKUNAMADI', status: 'PARKED', notes: `Plaka okunamadı (kamera değeri: ${plateNumber}) — operatör düzeltmeli` },
          });
          vehicleLogId = unreadLog.id;
          try {
            const snapshotSvc = require('../services/snapshot.service');
            photoUrl = embeddedJpeg
              ? await snapshotSvc.saveEmbeddedJpeg(unreadLog.id, embeddedJpeg, 'OKUNAMADI', 'entry')
              : await snapshotSvc.captureEntry(unreadLog.id, cam, 'OKUNAMADI');
          } catch (_) {}
          // Bariyeri aç
          try {
            const isapi = new HikvisionISAPI(cam);
            const opened = await isapi.triggerAlarmOutput();
            if (opened) {
              logger.info(`[HTTP Callback] OKUNAMADI (${plateNumber}) — bariyer açıldı (${cam.name})`);
            } else {
              logger.warn(`[HTTP Callback] OKUNAMADI (${plateNumber}) — bariyer açılamadı (${cam.name})`);
            }
          } catch (barrErr) {
            logger.error(`[HTTP Callback] OKUNAMADI bariyer hatası: ${barrErr.message}`);
          }
          req.io?.to(`branch:${cam.branchId}`).emit('plate-unreadable', { cameraId: cam.id, cameraName: cam.name, branchId: cam.branchId, gateId: cam.gateId, vehicleLogId: unreadLog.id, direction: 'in', photoUrl });
          req.io?.to(`branch:${cam.branchId}`).emit('vehicle-entry', { id: unreadLog.id, plateNumber: 'OKUNAMADI', branchId: cam.branchId, branchName: cam.branch.name, unreadable: true });
          logger.info(`[HTTP Callback] Geçersiz plaka (${plateNumber}) — giriş kaydı oluşturuldu (${cam.name})`);
        } else {
          try {
            const snapshotSvc = require('../services/snapshot.service');
            photoUrl = embeddedJpeg
              ? await snapshotSvc.saveEmbeddedJpeg(null, embeddedJpeg, 'OKUNAMADI', 'exit')
              : await snapshotSvc.captureExit(null, cam, 'OKUNAMADI');
          } catch (_) {}
          req.io?.to(`branch:${cam.branchId}`).emit('plate-unreadable', { cameraId: cam.id, cameraName: cam.name, branchId: cam.branchId, gateId: cam.gateId, direction: 'out', photoUrl });
          logger.info(`[HTTP Callback] Geçersiz plaka (${plateNumber}) — çıkış kamerası, fotoğraf çekildi (${cam.name})`);
        }
        try { const { AlertService } = require('../services/alert.service'); AlertService.createAlert({ branchId: cam.branchId, type: 'PLATE_UNREADABLE', severity: 'WARNING', title: `Plaka okunamadı (${cam.name})`, cameraId: cam.id, gateId: cam.gateId, details: { photoUrl, vehicleLogId, direction: isEntry ? 'in' : 'out' } }, req.io); } catch (_) {}
      }
      return;
    }

    // Gönderen kameranın IP'sini al
    const sourceIp = (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').replace('::ffff:', '').trim();
    logger.info(`ANPR Callback: ${plateNumber} (güven: ${confidence}%, IP: ${sourceIp})`);

    // Mükerrer plaka kontrolü (aynı IP + plaka, 5sn içinde)
    // XML'den kamera IP'sini de çıkar — proxy arkasında sourceIp ::1 olabilir
    let dedupIp = sourceIp;
    if (rawBody) {
      const ipMatch = rawBody.match(/<ipAddress>([^<]+)<\/ipAddress>/);
      if (ipMatch) dedupIp = ipMatch[1].trim();
    }
    const dedupKey = `${dedupIp}:${plateNumber}`;
    const lastSeen = recentPlates.get(dedupKey);
    if (lastSeen && Date.now() - lastSeen < DEDUP_INTERVAL) {
      logger.debug(`ANPR Callback: mükerrer atlandı — ${plateNumber} (${sourceIp})`);
      req.io?.emit('anpr-debug', { id: debugRequestId, type: 'skipped', timestamp: new Date().toISOString(), reason: `Mükerrer: ${plateNumber} (${sourceIp}) — 5sn içinde tekrar`, sourceIp });
      return;
    }
    recentPlates.set(dedupKey, Date.now());

    let camera = await prisma.camera.findFirst({
      where: { ipAddress: sourceIp, isActive: true },
      include: { branch: true, gate: true },
    });

    // Fallback: IIS/reverse proxy arkasında sourceIp localhost (::1) olabilir
    // XML body'deki <ipAddress> alanından gerçek kamera IP'sini çıkar
    if (!camera && rawBody) {
      const ipMatch = rawBody.match(/<ipAddress>([^<]+)<\/ipAddress>/);
      if (ipMatch) {
        const xmlIp = ipMatch[1].trim();
        logger.info(`[HTTP Callback] sourceIp (${sourceIp}) ile kamera bulunamadı, XML ipAddress deniyor: ${xmlIp}`);
        camera = await prisma.camera.findFirst({
          where: { ipAddress: xmlIp, isActive: true },
          include: { branch: true, gate: true },
        });
      }
    }

    if (!camera) {
      logger.warn(`ANPR event bilinmeyen kameradan: ${sourceIp}`);
      req.io?.emit('anpr-debug', { id: debugRequestId, type: 'skipped', timestamp: new Date().toISOString(), reason: `Bilinmeyen kamera IP: ${sourceIp}`, sourceIp, plateNumber });
      await prisma.anprEvent.create({
        data: {
          cameraId: (await prisma.camera.findFirst({ where: { isActive: true } }))?.id || '',
          plateNumber,
          confidence,
          vehicleType,
          vehicleColor,
          captureTime,
          rawData: req.body,
        },
      });
      return;
    }

    // Kamera lastSeen güncelle (AlertStream devre dışıyken çevrimiçi gösterimi için)
    prisma.camera.update({
      where: { id: camera.id },
      data: { lastSeen: new Date() },
    }).catch(() => {});

    // ANPR event kaydet
    const anprEvent = await prisma.anprEvent.create({
      data: {
        cameraId: camera.id,
        plateNumber,
        confidence,
        vehicleType,
        vehicleColor,
        captureTime,
        rawData: req.body,
      },
    });

    // Abone + ücretsiz plaka kontrolü — paralel çalıştır (hız optimizasyonu)
    const [subscriber, freePlate] = await Promise.all([
      prisma.subscriber.findFirst({
        where: {
          plateNumber: { equals: plateNumber, mode: 'insensitive' },
          branchId: camera.branchId,
          status: { notIn: ['CANCELLED', 'SUSPENDED'] },
          startDate: { lte: new Date() },
          endDate: { gte: new Date() },
        },
      }),
      prisma.freePlate.findFirst({
        include: { exemptionType: true },
        where: {
          plateNumber: { equals: plateNumber, mode: 'insensitive' },
          isActive: true,
          OR: [
            { branchId: camera.branchId },
            { branchId: null },
          ],
        },
      }),
    ]);

    const isFree = !!subscriber || (!!freePlate && !freePlate.exemptionTypeId);

    // Araç zaten içeride mi — PARKED öncelikli (eski PAYMENT_PENDING borcu varken yeni girişi doğru yakala)
    const _parkedWhere = { branchId: camera.branchId, plateNumber: { equals: plateNumber, mode: 'insensitive' } };
    const existingParked = await prisma.vehicleLog.findFirst({
      where: { ..._parkedWhere, status: 'PARKED' },
    }) || await prisma.vehicleLog.findFirst({
      where: { ..._parkedWhere, status: { in: ['PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
      orderBy: { createdAt: 'desc' },
    });

    // Kamera tipine göre yön belirle
    let direction;
    let skipped = false;
    let skipReason = '';
    if (camera.type === 'ENTRY') {
      if (existingParked && existingParked.status === 'ENTRY_PENDING') {
        // Bariyer ilk seferde açılamamıştı — tekrar dene (yeni kayıt oluşturma, mevcut kaydı kullan)
        logger.info(`[HTTP Callback] ${plateNumber} ENTRY_PENDING — bariyer tekrar denenecek`);
        try {
          const isapi = new HikvisionISAPI(camera);
          const retryResult = await isapi.triggerAlarmOutput();
          if (retryResult) {
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'PARKED', entryTime: new Date() } });
            logger.info(`[HTTP Callback] ${plateNumber} bariyer tekrar denendi — BAŞARILI, PARKED yapıldı`);
            { const entryData = {
              id: existingParked.id, plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
              gateId: camera.gateId || null, gateName: camera.gate?.name || null,
              isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
              entryTime: new Date(), barrierOpened: true, status: 'PARKED',
            }; req.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', entryData); }
            req.io?.emit('occupancy-update', { branchId: camera.branchId });
            try { const { PushService } = require('../services/push.service'); PushService.notifyEntry(plateNumber, camera.branch.name); } catch (_) {}
          } else {
            logger.warn(`[HTTP Callback] ${plateNumber} bariyer tekrar denendi — BAŞARISIZ`);
          }
        } catch (retryErr) {
          logger.error(`[HTTP Callback] ${plateNumber} bariyer tekrar hatası: ${retryErr.message}`);
        }
        skipped = true;
        skipReason = `${plateNumber} ENTRY_PENDING — bariyer tekrar denendi`;
      } else if (existingParked) {
        // PAYMENT_PENDING — araç borçlu ama tekrar giriş yapıyor, eski borç kaydına dokunma, yeni giriş oluştur
        if (existingParked.status === 'PAYMENT_PENDING') {
          logger.info(`[HTTP Callback] ${plateNumber} PAYMENT_PENDING borcu var — eski kayıt korunuyor, yeni giriş oluşturulacak`);
          direction = 'in';
        } else if (existingParked.status === 'EXITING') {
          logger.info(`[HTTP Callback] ${plateNumber} çıkış süreci devam ediyor (EXITING) — ENTRY kamerasından okuma yoksayıldı`);
          return;
        } else {
          logger.info(`[HTTP Callback] ${plateNumber} zaten içeride (${existingParked.status}) — ENTRY kamerasından tekrar giriş yoksayıldı`);
          skipped = true;
          skipReason = `${plateNumber} zaten içeride — tekrar giriş yoksayıldı`;
        }
      }
      direction = 'in';
    } else if (camera.type === 'EXIT') {
      direction = 'out';
    } else {
      // BOTH — state-based: içerideyse çıkış, değilse giriş
      if (existingParked && existingParked.status === 'ENTRY_PENDING') {
        // BOTH kamerada da ENTRY_PENDING retry: bariyer tekrar dene
        logger.info(`[HTTP Callback] ${plateNumber} ENTRY_PENDING (BOTH kamera) — bariyer tekrar denenecek`);
        try {
          const isapi = new HikvisionISAPI(camera);
          const retryResult = await isapi.triggerAlarmOutput();
          if (retryResult) {
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'PARKED', entryTime: new Date() } });
            logger.info(`[HTTP Callback] ${plateNumber} bariyer tekrar denendi (BOTH) — BAŞARILI, PARKED yapıldı`);
            { const entryData = {
              id: existingParked.id, plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
              gateId: camera.gateId || null, gateName: camera.gate?.name || null,
              isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
              entryTime: new Date(), barrierOpened: true, status: 'PARKED',
            }; req.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', entryData); }
            req.io?.emit('occupancy-update', { branchId: camera.branchId });
            try { const { PushService } = require('../services/push.service'); PushService.notifyEntry(plateNumber, camera.branch.name); } catch (_) {}
          } else {
            logger.warn(`[HTTP Callback] ${plateNumber} bariyer tekrar denendi (BOTH) — BAŞARISIZ`);
          }
        } catch (retryErr) {
          logger.error(`[HTTP Callback] ${plateNumber} bariyer tekrar hatası (BOTH): ${retryErr.message}`);
        }
        skipped = true;
        skipReason = `${plateNumber} ENTRY_PENDING (BOTH) — bariyer tekrar denendi`;
        direction = 'in';
      } else {
        direction = existingParked ? 'out' : 'in';
      }
    }

    if (skipped) {
      // Atlanan durumda da anpr-detection ve anpr-debug emit et
      const skippedPayload = {
        plateNumber,
        cameraId: camera.id,
        cameraName: camera.name,
        branchId: camera.branchId,
        branchName: camera.branch.name,
        gateId: camera.gateId || null,
        gateName: camera.gate?.name || null,
        isSubscriber: isFree,
        subscriberName: subscriber?.name || freePlate?.name,
        confidence,
        timestamp: captureTime,
        direction,
        skipped: true,
        skipReason,
      };
      req.io?.to(`branch:${camera.branchId}`).emit('anpr-detection', skippedPayload);
      req.io?.emit('anpr-debug', {
        id: debugRequestId,
        type: 'skipped',
        timestamp: new Date().toISOString(),
        sourceIp: sourceIpDebug,
        plateNumber,
        direction,
        cameraName: camera.name,
        cameraType: camera.type,
        branchName: camera.branch.name,
        reason: skipReason,
      });
      return;
    }

    let exitData = null;

    if (direction === 'in') {
      // GİRİŞ

      // ===== KARA LİSTE KONTROLÜ =====
      // Confidence < 90 ise check skip — yanlış ANPR okumalar masum müşteriyi banlamasın
      if (confidence === null || confidence >= 90) {
        const blacklisted = await prisma.blacklistedPlate.findFirst({
          where: {
            plateNumber: { equals: plateNumber, mode: 'insensitive' },
            isActive: true,
            OR: [{ branchId: camera.branchId }, { branchId: null }],
          },
        });
        if (blacklisted) {
          logger.warn(`[HTTP Callback] KARA LİSTE: ${plateNumber} (${blacklisted.reason}) — bariyer açılmadı (${camera.name})`);

          // O anki kamera fotoğrafını çek (best-effort)
          let photoUrl = null;
          try {
            const snapshotSvc = require('../services/snapshot.service');
            photoUrl = embeddedJpeg
              ? await snapshotSvc.saveEmbeddedJpeg(null, embeddedJpeg, plateNumber, 'blacklist')
              : await snapshotSvc.captureEntry(null, camera, plateNumber);
          } catch (_) {}

          // Operatör paneline alarm gönder
          req.io?.to(`branch:${camera.branchId}`).emit('blacklist-alert', {
            plateNumber,
            branchId: camera.branchId,
            branchName: camera.branch.name,
            gateId: camera.gateId || null,
            gateName: camera.gate?.name || null,
            cameraId: camera.id,
            cameraName: camera.name,
            photoUrl,
            blacklistId: blacklisted.id,
            reason: blacklisted.reason,
            notes: blacklisted.notes,
            isGlobal: !blacklisted.branchId,
            timestamp: new Date().toISOString(),
          });

          // OperatorAlert oluştur
          try {
            const { AlertService } = require('../services/alert.service');
            AlertService.createAlert({
              branchId: camera.branchId,
              type: 'BLACKLIST_ATTEMPT',
              severity: 'CRITICAL',
              title: `Kara liste: ${plateNumber} giriş denedi`,
              plateNumber,
              cameraId: camera.id,
              gateId: camera.gateId || null,
              details: { reason: blacklisted.reason, photoUrl, blacklistId: blacklisted.id },
            }, req.io);
          } catch (_) {}

          // SystemLog
          try {
            const { SystemLogService } = require('../services/systemLog.service');
            SystemLogService.warn(
              'BLACKLIST',
              `Giriş denemesi engellendi: ${plateNumber}`,
              { reason: blacklisted.reason, cameraId: camera.id, photoUrl },
              { branchId: camera.branchId, action: 'BLOCK', entityType: 'BlacklistedPlate', entityId: blacklisted.id }
            );
          } catch (_) {}

          return; // Bariyer AÇMA, kayıt OLUŞTURMA
        }
      }
      // ===== /KARA LİSTE KONTROLÜ =====

      // ===== KAPASİTE KONTROLÜ =====
      if (camera.branch.capacity > 0) {
        const parkedCount = await prisma.vehicleLog.count({
          where: { branchId: camera.branchId, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
        });
        if (parkedCount >= camera.branch.capacity) {
          logger.warn(`[HTTP Callback] ${camera.branch.name} kapasitesi dolu (${parkedCount}/${camera.branch.capacity}) — ${plateNumber} girişi reddedildi`);
          req.io?.to(`branch:${camera.branchId}`).emit('capacity-full', {
            branchId: camera.branchId, branchName: camera.branch.name,
            plateNumber, current: parkedCount, capacity: camera.branch.capacity,
          });
          return;
        }
      }
      // ===== /KAPASİTE KONTROLÜ =====

      // Tariff sorgusu + bariyer açma paralel başlat (hız optimizasyonu)
      logger.info(`[HTTP Callback] Giriş bariyeri açılıyor: ${plateNumber} (${camera.name} - ${camera.ipAddress}:${camera.port})`);
      const [hourlyTariff, barrierOpened] = await Promise.all([
        prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true } }),
        (async () => {
          const isapi = new HikvisionISAPI(camera);
          const result = await isapi.triggerAlarmOutput();
          if (!result) {
            logger.error(`[HTTP Callback] Giriş bariyeri açılamadı: ${plateNumber} (${camera.name})`);
          } else {
            logger.info(`[HTTP Callback] Giriş bariyeri açıldı: ${plateNumber} (${camera.name})`);
          }
          return result;
        })(),
      ]);

      // Kayıt oluştur: bariyer açıldıysa PARKED, açılamadıysa ENTRY_PENDING
      // ENTRY_PENDING: operatör bariyeri uzaktan açarsa araç girebilir → PARKED'a çevrilir
      const entryStatus = barrierOpened ? 'PARKED' : 'ENTRY_PENDING';

      const vehicleLog = await prisma.vehicleLog.create({
        data: {
          branchId: camera.branchId,
          cameraId: camera.id,
          plateNumber,
          isSubscriber: isFree,
          subscriberId: subscriber?.id,
          tariffId: subscriber?.tariffId || hourlyTariff?.id,
          status: entryStatus,
        },
      });

      await prisma.anprEvent.update({
        where: { id: anprEvent.id },
        data: { processed: true, vehicleLogId: vehicleLog.id },
      });

      // Giriş fotoğrafı: önce push'a gömülü JPEG'i kullan (algılama anı), yoksa kameradan snapshot çek
      try {
        const snapshotSvc = require('../services/snapshot.service');
        if (embeddedJpeg) {
          snapshotSvc.saveEmbeddedJpeg(vehicleLog.id, embeddedJpeg, plateNumber, 'entry');
        } else {
          snapshotSvc.captureEntry(vehicleLog.id, camera, plateNumber);
        }
      } catch (_) {}

      if (!barrierOpened) {
        // Bariyer açılmadı — CRITICAL alert, operatör uzaktan açabilir
        { const bd = { plateNumber, branchId: camera.branchId, cameraId: camera.id, cameraName: camera.name, gateId: camera.gateId, direction: 'in', vehicleLogId: vehicleLog.id }; req.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('barrier-error', bd); }
        try {
          const { AlertService } = require('../services/alert.service');
          AlertService.createAlert({ branchId: camera.branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Giriş bariyeri açılamadı: ${plateNumber} (${camera.name})`, details: { vehicleLogId: vehicleLog.id }, plateNumber, cameraId: camera.id, gateId: camera.gateId }, req.io);
        } catch (_) {}
      }

      { const entryData = {
        id: vehicleLog.id,
        plateNumber,
        branchId: camera.branchId,
        branchName: camera.branch.name,
        gateId: camera.gateId || null,
        gateName: camera.gate?.name || null,
        isSubscriber: isFree,
        subscriberName: subscriber?.name || freePlate?.name,
        entryTime: vehicleLog.entryTime,
        barrierOpened,
        status: entryStatus,
      }; req.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', entryData); }
      try { const { PushService } = require('../services/push.service'); PushService.notifyEntry(plateNumber, camera.branch.name); } catch (_) {}

      if (barrierOpened) {
        req.io?.emit('occupancy-update', { branchId: camera.branchId, gateId: camera.gateId || null, gateName: camera.gate?.name || null });
      }
    }

    if (direction === 'out') {
      // ÇIKIŞ
      const now = new Date();

      if (!existingParked) {
        // Abone/ücretsiz plaka ise fark ücreti uygulama, sadece bariyeri aç
        if (isFree) {
          logger.info(`[HTTP Callback] ${plateNumber} abone/ücretsiz — bariyer açılıyor (existingParked yok)`);
          try {
            const isapi = new HikvisionISAPI(camera);
            await isapi.triggerAlarmOutput();
          } catch (e) {
            logger.error(`[HTTP Callback] Bariyer açma hatası: ${e.message}`);
          }
          return;
        }

        // Son EXITED + ödeme COMPLETED kaydı var mı?
        const lastPaidExit = await prisma.vehicleLog.findFirst({
          where: {
            branchId: camera.branchId,
            plateNumber: { equals: plateNumber, mode: 'insensitive' },
            status: 'EXITED',
          },
          include: { payment: true },
          orderBy: { exitTime: 'desc' },
        });

        // Ödedi-çıktı-tekrar görüldü senaryosu: SADECE 2dk içinde "stuck barrier" için.
        // 2dk üstü → eski kayıtla bağ kurma, normal giriş/çıkış akışına bırak (yeni vehicleLog).
        // "Fark ücreti" mantığı kaldırıldı: ödedi+çıktı = kapalı işlem, geri dönen araç yeni geçiş sayılır.
        if (lastPaidExit && lastPaidExit.payment?.status === 'COMPLETED' && lastPaidExit.exitTime) {
          const msSinceExit = now.getTime() - new Date(lastPaidExit.exitTime).getTime();
          const REOPEN_WINDOW_MS = 2 * 60 * 1000; // 2 dakika

          if (msSinceExit <= REOPEN_WINDOW_MS) {
            // 2dk içinde — bariyer kapanmış ama araç hâlâ orada (stuck). Tekrar aç.
            logger.info(`[HTTP Callback] ${plateNumber} ödemesi yapılmış (${Math.round(msSinceExit/1000)}sn önce), bariyer tekrar açılıyor`);
            try {
              const isapi = new HikvisionISAPI(camera);
              await isapi.triggerAlarmOutput();
            } catch (e) {
              logger.error(`[HTTP Callback] Bariyer tekrar açma hatası: ${e.message}`);
            }
            return;
          }
          // 2dk geçti → araç gerçekten çıkmış, geri dönüyor. Aşağıdaki normal akış yeni giriş olarak işleyecek.
        }

        // Duplicate ANPR guard: bu validatörde aktif autoCharge varsa
        // büyük ihtimalle aynı aracın tekrar okunuşu. Plakalar benzerse NO_ENTRY alert YOKSAY.
        try {
          const { PaymentService } = require('../services/payment.service');
          const gate = camera.gateId
            ? await prisma.gate.findUnique({ where: { id: camera.gateId }, select: { serialBridgeUrl: true } })
            : null;
          const activeBridgeUrl = gate?.serialBridgeUrl;
          const activeVid = activeBridgeUrl ? PaymentService.findActiveChargeOnValidator(activeBridgeUrl) : null;
          if (activeVid) {
            const activeVehicle = await prisma.vehicleLog.findUnique({
              where: { id: activeVid },
              select: { plateNumber: true },
            });
            if (activeVehicle) {
              const a = activeVehicle.plateNumber.toUpperCase().replace(/\s/g, '');
              const b = plateNumber.toUpperCase().replace(/\s/g, '');
              // Basit benzerlik: biri diğerinin prefix/suffix'i mi, veya 1-2 karakter fark mı
              const similar =
                a === b ||
                a.startsWith(b) || a.endsWith(b) ||
                b.startsWith(a) || b.endsWith(a) ||
                (Math.abs(a.length - b.length) <= 2 && a.length >= 4 && b.length >= 4 &&
                 [...a].filter((c, i) => c === b[i]).length >= Math.min(a.length, b.length) - 2);
              if (similar) {
                logger.info(`[HTTP Callback] ${plateNumber} — ${activeVehicle.plateNumber} için aktif ödeme var, benzer plaka → duplicate ANPR yoksayıldı`);
                await prisma.anprEvent.update({ where: { id: anprEvent.id }, data: { processed: true } });
                return;
              }
            }
          }
        } catch (dupErr) {
          logger.warn(`[HTTP Callback] Duplicate ANPR kontrolü hatası: ${dupErr.message}`);
        }

        // Giriş kaydı olmayan araç — bariyer AÇILMAZ, operatör müdahalesi beklenir
        logger.warn(`[HTTP Callback] ${plateNumber} içeride değil — bariyer açılmadı, operatör müdahalesi gerekli`);

        await prisma.anprEvent.update({
          where: { id: anprEvent.id },
          data: { processed: true },
        });

        // Kontrol merkezine CRITICAL alert: operatör geriye dönük çıkış yapacak
        try {
          const { AlertService } = require('../services/alert.service');
          await AlertService.createAlert({
            branchId: camera.branchId,
            type: 'NO_ENTRY_RECORD',
            severity: 'CRITICAL',
            title: `Giriş kaydı yok — bariyer açılmadı: ${plateNumber}`,
            details: {
              exitTime: now.toISOString(),
              reason: 'Araç çıkış kamerasında algılandı fakat giriş kaydı yok. Bariyer açılmadı, operatör müdahalesi gerekli.',
            },
            plateNumber,
            cameraId: camera.id,
            gateId: camera.gateId,
          }, req.io);
        } catch (alertErr) {
          logger.warn(`[HTTP Callback] NO_ENTRY_RECORD alert oluşturulamadı: ${alertErr.message}`);
        }

        exitData = {
          plateNumber,
          branchId: camera.branchId,
          amount: 0,
          duration: 0,
          requiresPayment: false,
          noEntryRecord: true,
        };

        // Bariyer açılmadı — sadece kontrol merkezine bildirim gönder
        req.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('no-entry-record', {
          plateNumber,
          branchId: camera.branchId,
          branchName: camera.branch.name,
          cameraId: camera.id,
          cameraName: camera.name,
          message: `${plateNumber} giriş kaydı yok — bariyer açılmadı, operatör müdahalesi gerekli`,
        });

        // Bariyer açılmadan, çıkış yapılmadan burada dur
        return;
      } else {
        // ENTRY_PENDING — giriş bariyeri açılamamış, çıkış anlamsız
        if (existingParked.status === 'ENTRY_PENDING') {
          logger.info(`[HTTP Callback] ${plateNumber} giriş süreci devam ediyor (ENTRY_PENDING) — EXIT kamerasından okuma yoksayıldı`);
          return;
        }
        // PAYMENT_PENDING — önce son 2dk içinde ödenmiş bir çıkış var mı bak
        // (araç ödedi, bariyer açıldı ama geçemeden kapandıysa tekrar aç)
        if (existingParked.status === 'PAYMENT_PENDING' || existingParked.status === 'EXITING') {
          const recentPaidExit = await prisma.vehicleLog.findFirst({
            where: {
              branchId: camera.branchId,
              plateNumber: { equals: plateNumber, mode: 'insensitive' },
              status: 'EXITED',
              exitTime: { gte: new Date(Date.now() - 2 * 60 * 1000) },
            },
            include: { payment: true },
            orderBy: { exitTime: 'desc' },
          });
          if (recentPaidExit && recentPaidExit.payment?.status === 'COMPLETED') {
            logger.info(`[HTTP Callback] ${plateNumber} son 2dk içinde ödenmiş çıkış (${new Date(recentPaidExit.exitTime).toLocaleTimeString('tr-TR')}) — bariyer tekrar açılıyor`);
            try {
              const { HikvisionISAPI } = require('../services/hikvision.service');
              const isapi = new HikvisionISAPI(camera);
              await isapi.triggerAlarmOutput();
            } catch (e) {
              logger.error(`[HTTP Callback] ${plateNumber} bariyer tekrar açma hatası: ${e.message}`);
            }
            await prisma.anprEvent.update({ where: { id: anprEvent.id }, data: { processed: true, vehicleLogId: recentPaidExit.id } });
            return;
          }
          const paidPayment = await prisma.payment.findFirst({
            where: { vehicleLogId: existingParked.id, status: 'COMPLETED' },
          });
          if (paidPayment) {
            logger.info(`[HTTP Callback] ${plateNumber} ödemesi alınmış (${existingParked.status}) — bariyer tekrar açılıyor`);
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'EXITED' } });
            try {
              const { HikvisionISAPI } = require('../services/hikvision.service');
              const isapi = new HikvisionISAPI(camera);
              await isapi.triggerAlarmOutput();
              logger.info(`[HTTP Callback] ${plateNumber} bariyer açıldı (ödeme sonrası tekrar)`);
            } catch (barrierErr) {
              logger.error(`[HTTP Callback] ${plateNumber} bariyer tekrar açma hatası: ${barrierErr.message}`);
            }
            req.io?.emit('occupancy-update', { branchId: camera.branchId });

            exitData = {
              vehicleLogId: existingParked.id,
              entryTime: existingParked.entryTime,
              amount: parseFloat(paidPayment.amount),
              duration: existingParked.duration || 0,
              requiresPayment: false,
              exitIsFree: false,
              reopened: true,
            };
          } else {
            logger.info(`[HTTP Callback] ${plateNumber} için ${existingParked.status} — ödeme bekleniyor, yoksayıldı`);
          }
          // Her iki durumda da yeni çıkış işlemi başlatma (yeni debit gönderme!)
          direction = 'out';
          // anpr-detection event gönder (UI güncellenmesi için)
          const anprPayload = {
            plateNumber, cameraId: camera.id, cameraName: camera.name,
            branchId: camera.branchId, branchName: camera.branch.name,
            gateId: camera.gateId || null, gateName: camera.gate?.name || null,
            isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
            confidence, timestamp: captureTime, direction: 'out',
            ...(exitData || {}),
          };
          req.io?.to(`branch:${camera.branchId}`).emit('anpr-detection', anprPayload);

          await prisma.anprEvent.update({ where: { id: anprEvent.id }, data: { processed: true, vehicleLogId: existingParked.id } });
          return;
        }
        // Atomik kilit: aracı EXITING yap — ikinci algılamayı engelle
        const lockResult = await prisma.vehicleLog.updateMany({
          where: { id: existingParked.id, status: 'PARKED' },
          data: { status: 'EXITING' },
        });
        if (lockResult.count === 0) {
          logger.info(`[HTTP Callback] ${plateNumber} çıkış zaten işleniyor — yoksayıldı`);
          return;
        }

        // Abonelik süresini çıkış anında tekrar kontrol et (AlertStream ile tutarlı)
        let validSubscriber = subscriber;
        if (subscriber) {
          const freshSub = await prisma.subscriber.findUnique({ where: { id: subscriber.id }, select: { status: true, endDate: true } });
          if (!freshSub || freshSub.status !== 'ACTIVE' || freshSub.endDate < new Date()) {
            validSubscriber = null;
          }
        }
        let exitIsFree = !!validSubscriber;
        let freePlateDiscountMinutes = 0;
        if (!exitIsFree && freePlate) {
          const { getFreePlateDiscount } = require('../services/exemption.service');
          const d = await getFreePlateDiscount(freePlate);
          if (d.isFree) exitIsFree = true;
          else freePlateDiscountMinutes = d.freeMinutes;
        }

        const durationMinutes = Math.ceil((now - new Date(existingParked.entryTime)) / (1000 * 60));

        // Aracın atanmış tarifesini çek (genel HOURLY yerine — AlertStream ile tutarlı)
        const vehicleLogWithTariff = await prisma.vehicleLog.findUnique({
          where: { id: existingParked.id },
          select: { tariff: { include: { timeRules: { where: { isActive: true } } } }, vehicleType: true },
        });

        let amount = 0;
        if (!exitIsFree) {
          const PricingService = require('../services/pricing.service');
          let tariff = vehicleLogWithTariff?.tariff;
          if (!tariff) {
            tariff = await prisma.tariff.findFirst({
              where: { type: 'HOURLY', isActive: true },
              include: { timeRules: { where: { isActive: true } } },
            });
          }
          if (!tariff) {
            logger.warn(`[HTTP Callback] ${plateNumber} için tarife bulunamadı — araç PARKED'a geri alınıyor`);
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'PARKED' } });
            req.io?.to(`branch:${camera.branchId}`).emit('system-alert', {
              type: 'NO_TARIFF', plateNumber, branchId: camera.branchId,
              message: `${plateNumber} için tarife tanımlanmamış.`,
            });
            return;
          }
          // Araç yıkama indirimi kontrolü (AlertStream ile tutarlı)
          const { CarWashService } = require('../services/car-wash.service');
          const carWashDiscount = await CarWashService.findActiveDiscount(plateNumber, camera.branchId);
          const totalDiscountMinutes = (carWashDiscount?.freeMinutes || 0) + freePlateDiscountMinutes;
          if (totalDiscountMinutes > 0) {
            amount = await PricingService.calculateAmountWithDiscount(tariff, existingParked.entryTime, now, vehicleLogWithTariff?.vehicleType, totalDiscountMinutes);
            logger.info(`[HTTP Callback] İndirim uygulandı: ${plateNumber} (${totalDiscountMinutes} dk ücretsiz, ₺${amount})`);
            if (carWashDiscount) await CarWashService.applyDiscount(carWashDiscount.id, existingParked.id);
          } else {
            amount = await PricingService.calculateAmount(tariff, existingParked.entryTime, now);
          }
        }

        const paymentEnabled = camera.branch.paymentEnabled === true;
        const autoExit = exitIsFree || amount <= 0 || !paymentEnabled;

        if (!paymentEnabled && !exitIsFree && amount > 0) {
          logger.info(`[HTTP Callback] Ödeme devre dışı (test modu): ${plateNumber} — ₺${amount} tahsil edilmedi (${camera.branch.name})`);
        }

        await prisma.vehicleLog.update({
          where: { id: existingParked.id },
          data: {
            exitTime: now,
            duration: durationMinutes,
            amount,
            // autoExit: doğrudan EXITED | ödeme gerekli: EXITING (autoCharge tamamlanana kadar kilit)
            status: autoExit ? 'EXITED' : 'EXITING',
          },
        });

        if (autoExit) {
          // Çift ödeme kontrolü
          const existingPayment = await prisma.payment.findFirst({ where: { vehicleLogId: existingParked.id } });
          if (!existingPayment) {
            await prisma.payment.create({
              data: {
                branchId: camera.branchId,
                vehicleLogId: existingParked.id,
                subscriberId: validSubscriber?.id,
                amount: 0,
                paymentMethod: 'FREE',
                status: 'COMPLETED',
                paidAt: now,
              },
            });
          }
          try {
            logger.info(`[HTTP Callback] Çıkış bariyeri açılıyor (autoExit): ${plateNumber} (${camera.name} - ${camera.ipAddress}:${camera.port})`);
            const isapi = new HikvisionISAPI(camera);
            const barrierResult = await isapi.triggerAlarmOutput();
            if (!barrierResult) {
              logger.error(`[HTTP Callback] Çıkış bariyeri açılamadı (autoExit): ${plateNumber} (${camera.name})`);
              { const bd = { plateNumber, branchId: camera.branchId, cameraId: camera.id, cameraName: camera.name, gateId: camera.gateId, direction: 'out' }; req.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('barrier-error', bd); }
              try { const { AlertService } = require('../services/alert.service'); AlertService.createAlert({ branchId: camera.branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Çıkış bariyeri açılamadı (${camera.name})`, plateNumber, cameraId: camera.id, gateId: camera.gateId }, req.io); } catch (_) {}
            } else {
              logger.info(`[HTTP Callback] Çıkış bariyeri açıldı (autoExit): ${plateNumber} (${camera.name})`);
            }
          } catch (barrierErr) {
            logger.error(`[HTTP Callback] Çıkış bariyeri hatası (autoExit): ${plateNumber} — ${barrierErr.message}`);
          }
        }

        await prisma.anprEvent.update({
          where: { id: anprEvent.id },
          data: { processed: true, vehicleLogId: existingParked.id },
        });

        // Çıkış fotoğrafı: push'a gömülü JPEG öncelikli, yoksa kameradan snapshot
        try {
          const snapshotSvc = require('../services/snapshot.service');
          if (embeddedJpeg) snapshotSvc.saveEmbeddedJpeg(existingParked.id, embeddedJpeg, plateNumber, 'exit');
          else snapshotSvc.captureExit(existingParked.id, camera, plateNumber);
        } catch (_) {}

        exitData = {
          vehicleLogId: existingParked.id,
          entryTime: existingParked.entryTime,
          amount: parseFloat(amount),
          duration: durationMinutes,
          requiresPayment: !exitIsFree && amount > 0 && paymentEnabled,
          exitIsFree,
        };

        { const exitData = {
          id: existingParked.id,
          plateNumber,
          branchId: camera.branchId,
          branchName: camera.branch.name,
          gateId: camera.gateId || null,
          gateName: camera.gate?.name || null,
          isSubscriber: exitIsFree,
          subscriberName: validSubscriber?.name || freePlate?.name,
          entryTime: existingParked.entryTime,
          amount: parseFloat(amount),
          duration: durationMinutes,
          durationMinutes,
          requiresPayment: !exitIsFree && amount > 0 && paymentEnabled,
        }; req.io?.to(`branch:${camera.branchId}`).emit('vehicle-exit', exitData); }
        try { const { PushService } = require('../services/push.service'); PushService.notifyExit(plateNumber, camera.branch.name, parseFloat(amount)); } catch (_) {}

        req.io?.emit('occupancy-update', { branchId: camera.branchId, gateId: camera.gateId || null, gateName: camera.gate?.name || null });

        if (!exitIsFree && amount > 0 && paymentEnabled) {
          // Kara liste çıkış kontrolü — autoCharge'dan ÖNCE
          const blacklistedExit = await prisma.blacklistedPlate.findFirst({
            where: {
              plateNumber: { equals: plateNumber, mode: 'insensitive' },
              isActive: true,
              OR: [{ branchId: camera.branchId }, { branchId: null }],
            },
          });

          if (blacklistedExit) {
            logger.warn(`[HTTP Callback] KARA LİSTE ÇIKIŞ: ${plateNumber} (${blacklistedExit.reason}) — operatör onayı bekleniyor`);

            // Status PAYMENT_PENDING — operatör onayı bekleniyor
            await prisma.vehicleLog.update({
              where: { id: existingParked.id },
              data: { status: 'PAYMENT_PENDING' },
            });

            // Aynı şubedeki geçmiş ödenmemiş borçları topla (PAYMENT_PENDING)
            const pastDebts = await prisma.vehicleLog.findMany({
              where: {
                branchId: camera.branchId,
                plateNumber: { equals: plateNumber, mode: 'insensitive' },
                status: 'PAYMENT_PENDING',
                id: { not: existingParked.id },
                amount: { gt: 0 },
              },
              select: { id: true, amount: true, entryTime: true, exitTime: true, duration: true, notes: true },
              orderBy: { exitTime: 'desc' },
            });

            // Alarm gönder — frontend modal açacak
            req.io?.to(`branch:${camera.branchId}`).emit('blacklist-exit-alert', {
              vehicleLogId: existingParked.id,
              plateNumber,
              branchId: camera.branchId,
              branchName: camera.branch.name,
              gateId: camera.gateId || null,
              gateName: camera.gate?.name || null,
              cameraId: camera.id,
              cameraName: camera.name,
              amount: parseFloat(amount),
              duration: durationMinutes,
              entryTime: existingParked.entryTime,
              blacklistId: blacklistedExit.id,
              reason: blacklistedExit.reason,
              notes: blacklistedExit.notes,
              isGlobal: !blacklistedExit.branchId,
              pastDebts: pastDebts.map(d => ({
                id: d.id,
                amount: parseFloat(d.amount || 0),
                entryTime: d.entryTime,
                exitTime: d.exitTime,
                duration: d.duration,
                notes: d.notes,
              })),
              pastDebtTotal: pastDebts.reduce((s, d) => s + parseFloat(d.amount || 0), 0),
              timestamp: new Date().toISOString(),
            });

            try {
              const { AlertService } = require('../services/alert.service');
              AlertService.createAlert({
                branchId: camera.branchId, type: 'BLACKLIST_EXIT', severity: 'CRITICAL',
                title: `Kara liste çıkış: ${plateNumber} (₺${amount}) — onay bekleniyor`,
                plateNumber, cameraId: camera.id, gateId: camera.gateId || null,
                details: { reason: blacklistedExit.reason, vehicleLogId: existingParked.id, amount, blacklistId: blacklistedExit.id },
              }, req.io);
            } catch (_) {}

            try {
              const { SystemLogService } = require('../services/systemLog.service');
              SystemLogService.warn(
                'BLACKLIST',
                `Çıkış — operatör onayı bekleniyor: ${plateNumber} (₺${amount})`,
                { reason: blacklistedExit.reason, cameraId: camera.id, vehicleLogId: existingParked.id, amount },
                { branchId: camera.branchId, action: 'EXIT_PENDING', entityType: 'BlacklistedPlate', entityId: blacklistedExit.id }
              );
            } catch (_) {}

            // autoCharge BAŞLATMA — operatör /blacklist-exit-charge ile başlatacak
            return; // Geri kalan akışı atla
          }

          // Ödeme gerekli — autoCharge ile operatörsüz ödeme al
          req.io?.to(`branch:${camera.branchId}`).emit('payment-required', {
            vehicleLogId: existingParked.id,
            plateNumber,
            amount: parseFloat(amount),
            branchId: camera.branchId,
            autoCharging: true,
          });

          const { PaymentService } = require('../services/payment.service');
          PaymentService.autoCharge({
            vehicleLogId: existingParked.id,
            amount: parseFloat(amount),
            branchId: camera.branchId,
            io: req.io,
            camera,
          }).catch(async (err) => {
            logger.error(`autoCharge hatası (${plateNumber}): ${err.message}`);
            try {
              await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'PAYMENT_PENDING' } });
            } catch (_) {}
            try {
              const { AlertService } = require('../services/alert.service');
              await AlertService.createAlert({
                branchId: camera.branchId, type: 'PAYMENT_FAILED', severity: 'CRITICAL',
                title: `Otomatik ödeme başarısız: ${plateNumber} (₺${amount})`,
                details: { vehicleLogId: existingParked.id, amount: parseFloat(amount), error: err.message },
                plateNumber, cameraId: camera.id, gateId: camera.gateId,
              }, req.io);
            } catch (_) {}
            req.io?.to(`branch:${camera.branchId}`).emit('payment-failed', {
              vehicleLogId: existingParked.id, plateNumber, amount: parseFloat(amount), branchId: camera.branchId, error: err.message,
            });
          });
        }
      }
    }

    // Global ANPR algılama event
    // Çıkış yönünde exitIsFree kullan (abone süresi çıkış anında tekrar kontrol edilir)
    const resolvedIsSubscriber = exitData?.exitIsFree ?? isFree;
    const anprPayload = {
      plateNumber,
      cameraId: camera.id,
      cameraName: camera.name,
      branchId: camera.branchId,
      branchName: camera.branch.name,
      gateId: camera.gateId || null,
      gateName: camera.gate?.name || null,
      isSubscriber: !!subscriber,
      subscriberName: subscriber?.name || null,
      isFreePlate: !!freePlate,
      freePlateName: freePlate?.name || null,
      freePlateType: freePlate?.type || null,
      isFree: resolvedIsSubscriber,
      confidence,
      timestamp: captureTime,
      direction,
      ...(exitData || {}),
    };

    req.io?.to(`branch:${camera.branchId}`).emit('anpr-detection', anprPayload);

    // Debug: işlem sonucunu gönder
    req.io?.emit('anpr-debug', {
      id: debugRequestId,
      type: 'response',
      timestamp: new Date().toISOString(),
      sourceIp: sourceIpDebug,
      plateNumber,
      direction,
      cameraName: camera.name,
      cameraType: camera.type,
      branchName: camera.branch.name,
      isSubscriber: resolvedIsSubscriber,
      result: exitData ? { ...exitData, status: 'EXIT' } : { status: 'ENTRY' },
      httpResponse: {
        statusCode: 200,
        body: '<?xml version="1.0" encoding="UTF-8"?><ResponseStatus><statusCode>1</statusCode><statusString>OK</statusString></ResponseStatus>',
      },
    });

    logger.info(`[HTTP Callback] anpr-detection emit edildi — ${plateNumber} (${direction}, kamera: ${camera.type}) -> branch:${camera.branchId}`);
  } catch (err) {
    logger.error('ANPR event işleme hatası:', err.message);
    // Debug: hata durumunu gönder
    req.io?.emit('anpr-debug', {
      id: `ERR-${anprRequestCount}-${Date.now()}`,
      type: 'error',
      timestamp: new Date().toISOString(),
      error: err.message,
    });
  }
});

// ANPR event geçmişi
router.get('/events', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { cameraId, branchId, limit = 50, offset = 0 } = req.query;
    const where = {};
    if (cameraId) where.cameraId = cameraId;
    if (branchId) where.camera = { branchId };

    const [events, total] = await Promise.all([
      prisma.anprEvent.findMany({
        where,
        include: { camera: { select: { name: true, branch: { select: { name: true } } } } },
        orderBy: { captureTime: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.anprEvent.count({ where }),
    ]);

    res.json({ events, total, limit: parseInt(limit), offset: parseInt(offset) });
  } catch (err) { next(err); }
});

// Test: Simüle ANPR event — tam iş akışı (giriş/çıkış kaydı + socket emit)
router.post('/test-anpr', authenticate, async (req, res, next) => {
  try {
    const { plateNumber: rawPlate, branchId, direction: requestedDirection } = req.body;
    if (!rawPlate || !branchId) return res.status(400).json({ error: 'plateNumber ve branchId gerekli' });

    const plateNumber = rawPlate.replace(/\s+/g, '').toUpperCase();
    const branch = await prisma.branch.findUnique({ where: { id: branchId } });
    if (!branch) return res.status(404).json({ error: 'Şube bulunamadı' });

    // Abone kontrolü — sadece bu şubeye ait abonelik geçerli
    const subscriber = await prisma.subscriber.findFirst({
      where: {
        plateNumber: { equals: plateNumber, mode: 'insensitive' },
        branchId,
        status: { notIn: ['CANCELLED', 'SUSPENDED'] },
        startDate: { lte: new Date() },
        endDate: { gte: new Date() },
      },
    });
    const freePlate = !subscriber ? await prisma.freePlate.findFirst({
        include: { exemptionType: true },
      where: { plateNumber: { equals: plateNumber, mode: 'insensitive' }, isActive: true, OR: [{ branchId }, { branchId: null }] },
    }) : null;
    const isFree = !!subscriber || (!!freePlate && !freePlate.exemptionTypeId);

    // Araç zaten içeride mi? — PARKED öncelikli
    const _tw = { branchId, plateNumber: { equals: plateNumber, mode: 'insensitive' } };
    const existingParked = await prisma.vehicleLog.findFirst({
      where: { ..._tw, status: 'PARKED' },
    }) || await prisma.vehicleLog.findFirst({
      where: { ..._tw, status: { in: ['PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
      orderBy: { createdAt: 'desc' },
    });

    // Yön belirleme: explicit direction veya otomatik (içerideyse çıkış, değilse giriş)
    const direction = requestedDirection || (existingParked ? 'out' : 'in');
    let result = {};

    // Şubeye ait kameraları bul (bariyer açmak için)
    const branchCameras = await prisma.camera.findMany({
      where: { branchId, isActive: true },
      include: { branch: true, gate: true },
    });
    const entryCamera = branchCameras.find(c => c.type === 'ENTRY') || branchCameras.find(c => c.type === 'BOTH');
    const exitCamera = branchCameras.find(c => c.type === 'EXIT') || branchCameras.find(c => c.type === 'BOTH');

    if (direction === 'in') {
      if (existingParked && existingParked.status !== 'PAYMENT_PENDING') {
        return res.status(409).json({ error: `${plateNumber} zaten içeride (${new Date(existingParked.entryTime).toLocaleTimeString('tr-TR')})` });
      }

      const hourlyTariff = await prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true } });
      const vehicleLog = await prisma.vehicleLog.create({
        data: {
          branchId, plateNumber, isSubscriber: isFree,
          subscriberId: subscriber?.id, tariffId: subscriber?.tariffId || hourlyTariff?.id,
          status: 'PARKED',
        },
      });

      // Giriş bariyerini aç
      let barrierOpened = false;
      if (entryCamera) {
        try {
          logger.info(`[test-anpr] Giriş bariyeri açılıyor: ${plateNumber} (${entryCamera.name} - ${entryCamera.ipAddress}:${entryCamera.port})`);
          const isapi = new HikvisionISAPI(entryCamera);
          const barrierResult = await isapi.triggerAlarmOutput();
          if (barrierResult) {
            logger.info(`[test-anpr] Giriş bariyeri açıldı: ${plateNumber} (${entryCamera.name})`);
            barrierOpened = true;
          } else {
            logger.error(`[test-anpr] Giriş bariyeri açılamadı: ${plateNumber} (${entryCamera.name})`);
          }
        } catch (barrierErr) {
          logger.error(`[test-anpr] Giriş bariyeri hatası: ${plateNumber} — ${barrierErr.message}`);
        }
      }

      // Bariyer açılamadıysa ENTRY_PENDING yap
      const entryStatus = barrierOpened ? 'PARKED' : 'ENTRY_PENDING';
      if (!barrierOpened) {
        await prisma.vehicleLog.update({ where: { id: vehicleLog.id }, data: { status: 'ENTRY_PENDING' } });
        { const bd = { plateNumber, branchId, cameraId: entryCamera?.id, cameraName: entryCamera?.name, gateId: entryCamera?.gateId, direction: 'in' }; req.io?.to([`branch:${branchId}`, 'control-center']).emit('barrier-error', bd); }
        try { const { AlertService } = require('../services/alert.service'); AlertService.createAlert({ branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Giriş bariyeri açılamadı (${entryCamera?.name || 'Kamera'})`, plateNumber, cameraId: entryCamera?.id, gateId: entryCamera?.gateId }, req.io); } catch (_) {}
      }
      result = { vehicleLogId: vehicleLog.id, direction: 'in', status: entryStatus, barrierOpened };

      { const entryData = {
        id: vehicleLog.id, plateNumber, branchId, branchName: branch.name,
        gateId: entryCamera?.gateId || null, gateName: entryCamera?.gate?.name || null,
        isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
        entryTime: vehicleLog.entryTime,
      }; req.io?.to(`branch:${branchId}`).emit('vehicle-entry', entryData); }
      try { const { PushService } = require('../services/push.service'); PushService.notifyEntry(plateNumber, branch.name); } catch (_) {}
      req.io?.emit('occupancy-update', { branchId, gateId: entryCamera?.gateId || null, gateName: entryCamera?.gate?.name || null });
    }

    if (direction === 'out') {
      if (!existingParked) {
        // Giriş kaydı yok — bariyer açma, alert oluştur
        try {
          const { AlertService } = require('../services/alert.service');
          await AlertService.createAlert({
            branchId, type: 'NO_ENTRY_RECORD', severity: 'CRITICAL',
            title: `Giriş kaydı yok — bariyer açılmadı: ${plateNumber}`,
            details: { reason: 'Araç çıkış kamerasında algılandı fakat giriş kaydı yok.' },
            plateNumber, cameraId: exitCamera?.id || entryCamera?.id,
          }, req.io);
        } catch (_) {}
        return res.status(404).json({ error: `${plateNumber} içeride park halinde değil — bariyer açılmadı` });
      }
      // EXITING veya PAYMENT_PENDING durumundaki araç için çıkış yapma
      if (existingParked.status === 'EXITING') {
        return res.status(409).json({ error: `${plateNumber} için çıkış işlemi zaten devam ediyor` });
      }
      if (existingParked.status === 'PAYMENT_PENDING') {
        return res.status(409).json({ error: `${plateNumber} için ödeme işlemi devam ediyor` });
      }
      const now = new Date();
      const durationMinutes = Math.ceil((now - new Date(existingParked.entryTime)) / (1000 * 60));
      let amount = 0;
      let freePlateDiscountMinutes = 0;
      if (freePlate) {
        const { getFreePlateDiscount } = require('../services/exemption.service');
        const d = await getFreePlateDiscount(freePlate);
        if (!d.isFree) freePlateDiscountMinutes = d.freeMinutes;
      }
      if (!isFree) {
        const PricingService = require('../services/pricing.service');
        const tariff = await prisma.tariff.findFirst({
          where: { type: 'HOURLY', isActive: true },
          include: { timeRules: { where: { isActive: true } } },
        });
        if (tariff) {
          if (freePlateDiscountMinutes > 0) {
            amount = await PricingService.calculateAmountWithDiscount(tariff, existingParked.entryTime, now, existingParked.vehicleType, freePlateDiscountMinutes);
          } else {
            amount = await PricingService.calculateAmount(tariff, existingParked.entryTime, now);
          }
        }
      }
      const autoExit = isFree || amount <= 0 || !branch.paymentEnabled;
      await prisma.vehicleLog.update({
        where: { id: existingParked.id },
        data: { exitTime: now, duration: durationMinutes, amount, status: autoExit ? 'EXITED' : 'EXITING' },
      });
      if (isFree) {
        await prisma.payment.create({
          data: { branchId, vehicleLogId: existingParked.id, subscriberId: subscriber?.id, amount: 0, paymentMethod: 'FREE', status: 'COMPLETED', paidAt: now },
        });
      }
      result = { vehicleLogId: existingParked.id, direction: 'out', entryTime: existingParked.entryTime, exitTime: now, duration: durationMinutes, amount: parseFloat(amount), requiresPayment: !autoExit };

      // Çıkış bariyerini aç (ücretsiz veya ücret 0 ise)
      if (autoExit && exitCamera) {
        try {
          logger.info(`[test-anpr] Çıkış bariyeri açılıyor (autoExit): ${plateNumber} (${exitCamera.name} - ${exitCamera.ipAddress}:${exitCamera.port})`);
          const isapi = new HikvisionISAPI(exitCamera);
          const barrierResult = await isapi.triggerAlarmOutput();
          if (barrierResult) {
            logger.info(`[test-anpr] Çıkış bariyeri açıldı: ${plateNumber} (${exitCamera.name})`);
          } else {
            logger.error(`[test-anpr] Çıkış bariyeri açılamadı: ${plateNumber} (${exitCamera.name})`);
          }
          result.barrierOpened = barrierResult;
        } catch (barrierErr) {
          logger.error(`[test-anpr] Çıkış bariyeri hatası: ${plateNumber} — ${barrierErr.message}`);
          result.barrierOpened = false;
          result.barrierError = barrierErr.message;
        }
      }

      { const exitData = {
        id: existingParked.id, plateNumber, branchId, branchName: branch.name,
        gateId: exitCamera?.gateId || null, gateName: exitCamera?.gate?.name || null,
        isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
        entryTime: existingParked.entryTime, amount: parseFloat(amount),
        duration: durationMinutes, durationMinutes, requiresPayment: !autoExit,
      }; req.io?.to(`branch:${branchId}`).emit('vehicle-exit', exitData); }
      try { const { PushService } = require('../services/push.service'); PushService.notifyExit(plateNumber, branch.name, parseFloat(amount)); } catch (_) {}
      req.io?.emit('occupancy-update', { branchId, gateId: exitCamera?.gateId || null, gateName: exitCamera?.gate?.name || null });
      if (!isFree && amount > 0) {
        const { PaymentService } = require('../services/payment.service');
        PaymentService.autoCharge({
          vehicleLogId: existingParked.id,
          amount: parseFloat(amount),
          branchId,
          io: req.io,
          camera: null,
        }).catch(err => {
          logger.error(`autoCharge hatası (test-anpr ${plateNumber}): ${err.message}`);
        });
      }
    }

    // ANPR algılama event
    const anprPayload = {
      plateNumber, cameraId: null, cameraName: 'Test Simülasyon',
      branchId, branchName: branch.name,
      gateId: null, gateName: null,
      isSubscriber: isFree,
      subscriberName: subscriber?.name || freePlate?.name,
      confidence: 95, timestamp: new Date().toISOString(), direction,
      ...(direction === 'out' ? result : {}),
    };
    req.io?.to(`branch:${branchId}`).emit('anpr-detection', anprPayload);

    const room = `branch:${branchId}`;
    const socketsInRoom = req.io?.sockets?.adapter?.rooms?.get(room)?.size || 0;
    logger.info(`TEST ANPR: ${plateNumber} (${direction}) -> ${room} (${socketsInRoom} socket)`);

    res.json({ ok: true, socketsInRoom, plateNumber, ...result });
  } catch (err) { next(err); }
});

module.exports = router;
