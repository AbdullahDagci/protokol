const jwt = require('jsonwebtoken');
const { prisma } = require('../config/database');

/*
 * ŞUBE VERİ İZOLASYONU
 * --------------------
 * - ADMIN ve GATEWAY (x-api-key ile gelen desktop servis isteği) tüm şubelere erişir.
 * - Diğer TÜM roller yalnızca user_branches tablosunda kendisine atanmış şubelerde işlem yapabilir.
 * - Atanmış şube listesi JWT'den DEĞİL, her istekte veritabanından okunur: şube ataması değişen veya
 *   pasifleştirilen kullanıcı, token süresi dolmasını beklemeden anında kısıtlanır.
 * - Şubesi olmayan non-admin kullanıcı hiçbir şube verisine erişemez (boş liste = erişim yok).
 *
 * Route'lar şu yardımcıları kullanmalıdır:
 *   branchFilter(req)              → Prisma where parçası (liste sorguları)
 *   assertBranchAccess(req, id)    → tek kayıt / yazma işlemlerinde şube kontrolü (403 fırlatır)
 *   enforceBranch                  → istekteki branchId'yi doğrular, tek şubeli kullanıcıda varsayılanı doldurur
 */

class ForbiddenError extends Error {
  constructor(message = 'Bu şubeye erişim yetkiniz yok') {
    super(message);
    this.status = 403;
  }
}

/** Kullanıcının atanmış şube id'lerini DB'den okur (user_branches). */
async function loadUserBranchIds(userId) {
  const rows = await prisma.userBranch.findMany({ where: { userId }, select: { branchId: true } });
  return rows.map((r) => r.branchId);
}

/** Kullanıcı ADMIN/servis gibi şube kısıtsız mı? */
function isUnrestricted(user) {
  return !!user && (user.role === 'ADMIN' || user.role === 'GATEWAY');
}

/** Kısıtlı kullanıcı için izinli şube listesi; kısıtsızsa null. */
function allowedBranchIds(req) {
  if (isUnrestricted(req.user)) return null;
  return Array.isArray(req.user?.branchIds) ? req.user.branchIds : [];
}

function canAccessBranch(req, branchId) {
  const allowed = allowedBranchIds(req);
  if (allowed === null) return true;
  return !!branchId && allowed.includes(branchId);
}

/** Tek kayıt/yazma işlemi için şube kontrolü — erişim yoksa 403 fırlatır. */
function assertBranchAccess(req, branchId) {
  if (!canAccessBranch(req, branchId)) throw new ForbiddenError();
}

/**
 * Liste sorguları için Prisma where parçası.
 * - req.query.branchId verilmişse (enforceBranch ile doğrulanmış) yalnız o şube.
 * - Kısıtlı kullanıcıda verilmemişse atanmış şubelerin tamamı.
 * - Kısıtsız kullanıcıda verilmemişse filtre yok.
 * field: şube kolonunun adı (varsayılan 'branchId'; Branch tablosu için 'id').
 */
function branchFilter(req, field = 'branchId') {
  const requested = req.query?.branchId;
  if (requested) {
    assertBranchAccess(req, requested);
    return { [field]: requested };
  }
  const allowed = allowedBranchIds(req);
  if (allowed === null) return {};
  return { [field]: { in: allowed } };
}

// JWT doğrulama middleware
async function authenticate(req, res, next) {
  // Gateway service-auth: offline masaüstü (ParkNet Desktop) lokal login'de JWT alamadığından,
  // x-api-key (SYNC_API_KEY) ile gelen istekleri sanal GATEWAY servis-kullanıcısı olarak geçir.
  // GATEWAY hiçbir authorize(...) rol listesinde olmadığından yazma/admin uçları 403 döner → read+sync ile sınırlı.
  const apiKey = req.headers['x-api-key'];
  if (apiKey && process.env.SYNC_API_KEY && apiKey === process.env.SYNC_API_KEY) {
    req.user = { role: 'GATEWAY', isService: true, branchIds: [] };
    return next();
  }

  const authHeader = req.headers.authorization;
  const queryToken = req.query.token;

  if (!authHeader?.startsWith('Bearer ') && !queryToken) {
    return res.status(401).json({ error: 'Yetkilendirme token\'ı gerekli' });
  }

  const token = queryToken || authHeader.split(' ')[1];
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ error: 'Geçersiz veya süresi dolmuş token' });
  }
  if (!decoded?.id || decoded.pending) {
    return res.status(401).json({ error: 'Geçersiz token' });
  }

  try {
    // Rol, aktiflik ve şube ataması her istekte DB'den — token'daki eski bilgiye güvenilmez.
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, email: true, name: true, role: true, gateId: true, isActive: true, branches: { select: { branchId: true } } },
    });
    if (!user || !user.isActive) {
      return res.status(401).json({ error: 'Hesap bulunamadı veya pasif' });
    }
    const branchIds = user.branches.map((b) => b.branchId);
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      gateId: user.gateId,
      branchIds,
      branchId: branchIds[0] || null, // geriye uyumluluk (tek şube bekleyen kod)
    };
    next();
  } catch (err) {
    next(err);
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

/**
 * Şube kısıtlaması: istekte (query/body) gelen branchId kullanıcının atanmış şubelerinden biri değilse 403.
 * branchId verilmemiş ve kullanıcının tek şubesi varsa onu varsayılan olarak doldurur.
 * (Birden çok şubesi olan kullanıcıda boş bırakılır — liste sorguları branchFilter ile tüm atanmış şubelere daralır.)
 */
function enforceBranch(req, res, next) {
  if (isUnrestricted(req.user)) return next();
  const allowed = allowedBranchIds(req);

  for (const src of [req.query, req.body]) {
    if (!src || typeof src !== 'object') continue;
    if (src.branchId) {
      if (!allowed.includes(src.branchId)) {
        return res.status(403).json({ error: 'Bu şubeye erişim yetkiniz yok' });
      }
    } else if (allowed.length === 1 && src === req.query) {
      req.query.branchId = allowed[0];
    } else if (allowed.length === 1 && src === req.body && req.method !== 'GET') {
      req.body.branchId = allowed[0];
    }
  }
  next();
}

module.exports = {
  authenticate,
  authorize,
  authenticateCamera,
  enforceBranch,
  branchFilter,
  assertBranchAccess,
  canAccessBranch,
  allowedBranchIds,
  isUnrestricted,
  loadUserBranchIds,
  ForbiddenError,
};
