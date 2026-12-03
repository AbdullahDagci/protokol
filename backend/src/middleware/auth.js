const jwt = require('jsonwebtoken');
const { prisma } = require('../config/database');

// JWT doğrulama middleware
function authenticate(req, res, next) {
  // Gateway service-auth: offline masaüstü (ParkNet Desktop) lokal login'de JWT alamadığından,
  // x-api-key (SYNC_API_KEY) ile gelen istekleri sanal GATEWAY servis-kullanıcısı olarak geçir.
  // GATEWAY hiçbir authorize(...) rol listesinde olmadığından yazma/admin uçları 403 döner → read+sync ile sınırlı.
  const apiKey = req.headers['x-api-key'];
  if (apiKey && process.env.SYNC_API_KEY && apiKey === process.env.SYNC_API_KEY) {
    req.user = {
      role: 'GATEWAY',
      isService: true,
      branchId: req.query.branchId || req.params?.branchId || req.body?.branchId || null,
    };
    return next();
  }

  const authHeader = req.headers.authorization;
  const queryToken = req.query.token;

  if (!authHeader?.startsWith('Bearer ') && !queryToken) {
    return res.status(401).json({ error: 'Yetkilendirme token\'ı gerekli' });
  }

  const token = queryToken || authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Geçersiz veya süresi dolmuş token' });
  }
}

// Rol kontrolü
function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Önce giriş yapın' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Bu işlem için yetkiniz yok' });
    }
    next();
  };
}

// Hikvision kamera callback auth (IP veya token bazlı)
async function authenticateCamera(req, res, next) {
  // 1. Token bazlı doğrulama
  const cameraToken = req.query.token || req.headers['x-camera-token'];
  if (cameraToken && cameraToken === process.env.CAMERA_WEBHOOK_TOKEN) {
    return next();
  }

  // 2. IP bazlı doğrulama: DB'deki kamera IP'leriyle karşılaştır
  const sourceIp = (req.headers['x-real-ip'] || req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').replace('::ffff:', '').trim();
  try {
    const knownCamera = await prisma.camera.findFirst({
      where: { ipAddress: sourceIp, isActive: true },
    });
    if (knownCamera) return next();
  } catch {}

  // 3. Localhost (geliştirme ortamı) izin ver
  if (['127.0.0.1', '::1', 'localhost'].includes(sourceIp)) {
    return next();
  }

  return res.status(401).send(
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<ResponseStatus><statusCode>0</statusCode><statusString>Unauthorized</statusString></ResponseStatus>'
  );
}

// Şube kısıtlaması: non-admin kullanıcılar sadece kendi şubelerinin verisine erişir
function enforceBranch(req, res, next) {
  // ADMIN ve GATEWAY (servis) tüm şubelere erişebilir; istekteki branchId kullanılır.
  if (req.user.role !== 'ADMIN' && req.user.role !== 'GATEWAY' && req.user.branchId) {
    req.query.branchId = req.user.branchId;
    if (req.body) req.body.branchId = req.user.branchId;
  }
  next();
}

module.exports = { authenticate, authorize, authenticateCamera, enforceBranch };
