require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { Server: SocketServer } = require('socket.io');
const cron = require('node-cron');
const logger = require('./config/logger');
const { prisma } = require('./config/database');
const { initRedis, getRedis } = require('./config/redis');
const { SystemLogService } = require('./services/systemLog.service');

const path = require('path');

// ========== ENV VALIDATION ==========
const REQUIRED_ENV = ['JWT_SECRET', 'DATABASE_URL'];
const missing = REQUIRED_ENV.filter(key => !process.env[key]);
if (missing.length > 0) {
  console.error(`FATAL: Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}
if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) {
  console.warn('WARNING: JWT_SECRET should be at least 32 characters for production security');
}
const app = express();
app.set('trust proxy', true); // IIS reverse proxy arkasında gerçek client IP'sini al
const server = http.createServer(app);

// CORS origin listesi (virgülle ayrılmış FRONTEND_URL destekler, * = herkese açık)
const rawOrigins = (process.env.FRONTEND_URL || '').trim();
const corsOrigin = rawOrigins === '*' ? true : (rawOrigins ? rawOrigins.split(',').map(o => o.trim()).filter(Boolean) : 'http://localhost:5173');

// Socket.IO
const io = new SocketServer(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST'],
  },
  pingInterval: 10000,
  pingTimeout: 15000,
  connectionStateRecovery: {
    maxDisconnectionDuration: 120000,
  },
});

// Global middleware
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"], // React inline script handlerlar için
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'], // kamera snapshot / ANPR fotoğrafları
      connectSrc: ["'self'", 'ws:', 'wss:'], // Socket.IO
      mediaSrc: ["'self'", 'blob:'],
      frameSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  },
  frameguard: { action: 'deny' }, // X-Frame-Options: DENY — clickjacking koruması
}));
app.use(cors({
  origin: corsOrigin,
  credentials: true,
}));
// URL içinde hassas query parametrelerini maskele (token, password, apiKey, hash)
const SENSITIVE_QUERY_KEYS = ['token', 'password', 'pwd', 'apikey', 'api_key', 'hash', 'Hash', 'store_key'];
morgan.token('url_safe', (req) => {
  let url = req.originalUrl || req.url;
  for (const key of SENSITIVE_QUERY_KEYS) {
    const re = new RegExp(`([?&]${key}=)[^&]+`, 'gi');
    url = url.replace(re, `$1***`);
  }
  return url;
});
// combined formatın url kısmını url_safe ile değiştirdik
const maskedFormat = ':remote-addr - :remote-user [:date[clf]] ":method :url_safe HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"';
app.use(morgan(maskedFormat, { stream: { write: (msg) => logger.info(msg.trim()) } }));

// Rate limiting — DoS koruması
const rateLimit = require('express-rate-limit');
// IIS reverse proxy IP:port formatında gönderebilir — portu çıkar
const stripPort = (ip) => (ip || '').replace(/:\d+$/, '').replace(/^::ffff:/, '') || '127.0.0.1';
app.use('/api/', rateLimit({
  windowMs: 60 * 1000,   // 1 dakika pencere
  max: 300,               // IP başına max 300 istek/dakika
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => stripPort(req.ip),
  message: { error: 'Çok fazla istek — lütfen biraz bekleyin' },
}));
app.use(express.json({ limit: '10mb' })); // desktop sync ANPR fotoğrafları (base64) için
app.use(express.urlencoded({ extended: true }));

// Socket.IO'yu request'lere ekle
app.use((req, res, next) => {
  req.io = io;
  next();
});

// Static files (araç görselleri)
app.use('/uploads', express.static(process.env.UPLOAD_DIR || 'uploads'));

// ========== ROUTES ==========
app.use('/api/auth', require('./routes/auth.routes'));
app.use('/api/branches', require('./routes/branch.routes'));
app.use('/api/vehicles', require('./routes/vehicle.routes'));
app.use('/api/hikvision', require('./routes/hikvision.routes'));
app.use('/api/free-plates', require('./routes/freePlate.routes'));
app.use('/api/institutions', require('./routes/institution.routes'));
app.use('/api/blacklist', require('./routes/blacklist.routes'));
app.use('/api/gates', require('./routes/gate.routes'));
app.use('/api/dashboard', require('./routes/dashboard.routes'));
app.use('/api/logs', require('./routes/log.routes'));
app.use('/api/sync', require('./routes/sync.routes'));
app.use('/api/health', require('./routes/health.routes'));

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', timestamp: new Date().toISOString(), uptime: process.uptime() });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'Database connection failed' });
  }
});

// Frontend static dosyaları (production build)
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

// SPA fallback — API ve statik dosyalar dışındaki route'ları index.html'e yönlendir
app.get('*', (req, res) => {
  // .html, .css, .js vb. statik dosya istekleri SPA'ya düşmesin (404 dönsün)
  if (path.extname(req.path)) {
    return res.status(404).send('Not found');
  }
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) logger.error(`${err.message}
${err.stack}`);
  else logger.warn(`[${status}] ${req.method} ${req.originalUrl} — ${err.message} (${req.user?.email || req.user?.role || '-'})`);
  // 4xx (ör. 403 şube erişimi) mesajı istemciye iletilir; 5xx ayrıntısı production'da gizlenir.
  res.status(status).json({
    error: status < 500 || process.env.NODE_ENV !== 'production' ? err.message : 'Sunucu hatası',
  });
});

// ========== SOCKET.IO ==========
// JWT doğrulama + kullanıcının aktifliği ve atanmış şubeleri DB'den (oda yetkileri bunlara göre)
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token || socket.handshake.query?.token;
  if (!token) {
    return next(new Error('Yetkilendirme token\'ı gerekli'));
  }
  try {
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded?.id || decoded.pending) return next(new Error('Geçersiz token'));
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, email: true, name: true, role: true, isActive: true, branches: { select: { branchId: true } } },
    });
    if (!user || !user.isActive) return next(new Error('Hesap bulunamadı veya pasif'));
    socket.user = { id: user.id, email: user.email, name: user.name, role: user.role, branchIds: user.branches.map((b) => b.branchId) };
    next();
  } catch (err) {
    return next(new Error('Geçersiz veya süresi dolmuş token'));
  }
});

const socketCanAccessBranch = (socket, branchId) =>
  socket.user?.role === 'ADMIN' || (!!branchId && (socket.user?.branchIds || []).includes(branchId));

io.on('connection', (socket) => {
  logger.info(`Socket bağlandı: ${socket.id} (${socket.user?.email || 'unknown'})`);

  socket.on('join-branch', (branchId) => {
    if (!socketCanAccessBranch(socket, branchId)) {
      socket.emit('error', { message: 'Bu şubeye erişim yetkiniz yok' });
      return;
    }
    socket.join(`branch:${branchId}`);
    logger.debug(`Socket ${socket.id} -> branch:${branchId} odasına katıldı`);
  });

  socket.on('leave-branch', (branchId) => {
    socket.leave(`branch:${branchId}`);
  });

  socket.on('join-gate', async (gateId) => {
    try {
      const gate = await prisma.gate.findUnique({ where: { id: gateId }, select: { branchId: true } });
      if (!gate || !socketCanAccessBranch(socket, gate.branchId)) {
        socket.emit('error', { message: 'Bu kapıya erişim yetkiniz yok' });
        return;
      }
      socket.join(`gate:${gateId}`);
      logger.debug(`Socket ${socket.id} -> gate:${gateId} odasına katıldı`);
    } catch (err) {
      logger.error(`[Socket] Gate auth hatası: ${err.message}`);
    }
  });

  socket.on('leave-gate', (gateId) => {
    socket.leave(`gate:${gateId}`);
  });

  socket.on('disconnect', (reason) => {
    logger.debug(`Socket ayrıldı: ${socket.id} (${reason})`);
  });
});

// ========== START ==========
const PORT = process.env.PORT || 3000;

async function start() {
  try {
    // Veritabanı bağlantısı
    await prisma.$connect();
    logger.info('PostgreSQL bağlantısı başarılı');

    // Redis bağlantısı
    await initRedis();
    logger.info('Redis bağlantısı başarılı');

    // ─── Startup Recovery: Takılı araçları kurtar ───
    try {
      const { RecoveryService } = require('./services/recovery.service');
      const recovered = await RecoveryService.recoverStuckVehicles();
      if (recovered > 0) logger.info(`Startup recovery: ${recovered} takılı araç düzeltildi`);
    } catch (err) { logger.error(`Startup recovery hatası: ${err.message}`); }

    // ─── Cron Jobs (Redis kilit mekanizmalı — çift çalışma engeli) ───
    // Kilit: önceki cron bitmeden aynı job tekrar başlamaz
    const cronLocks = new Map();
    async function withCronLock(name, ttlSeconds, fn) {
      if (cronLocks.get(name)) {
        logger.debug(`[Cron] ${name} zaten çalışıyor, atlanıyor`);
        return;
      }
      // Redis kilit dene (multi-instance koruma)
      try {
        const redisClient = getRedis();
        const lockKey = `cron:lock:${name}`;
        const acquired = await redisClient.set(lockKey, Date.now().toString(), 'EX', ttlSeconds, 'NX');
        if (!acquired) {
          logger.debug(`[Cron] ${name} başka instance'da çalışıyor (Redis kilit)`);
          return;
        }
      } catch {
        // Redis yoksa in-memory kilit yeterli
      }
      cronLocks.set(name, true);
      try {
        await fn();
      } catch (err) {
        logger.error(`[Cron] ${name} hata: ${err.message}`);
      } finally {
        cronLocks.delete(name);
        try { const r = getRedis(); await r.del(`cron:lock:${name}`); } catch {}
      }
    }

    // 30 günden eski ANPR fotoğraflarını sil (her gün 03:00'te)
    cron.schedule('0 3 * * *', () => withCronLock('snapshot-cleanup', 300, async () => {
      const fs = require('fs');
      const path = require('path');
      const UPLOAD_DIR = process.env.UPLOAD_DIR || 'uploads';
      const ANPR_DIR = path.join(UPLOAD_DIR, 'anpr');
      const DAYS = 30;
      const cutoff = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);

      // 1. DB'deki eski URL'leri temizle
      const cleaned = await prisma.vehicleLog.updateMany({
        where: {
          entryTime: { lt: cutoff },
          OR: [
            { entryImageUrl: { not: null } },
            { exitImageUrl: { not: null } },
          ],
        },
        data: { entryImageUrl: null, exitImageUrl: null },
      });

      // 2. Dosyaları sil
      let deleted = 0;
      try {
        if (fs.existsSync(ANPR_DIR)) {
          const files = fs.readdirSync(ANPR_DIR);
          const cutoffMs = cutoff.getTime();
          for (const file of files) {
            const filePath = path.join(ANPR_DIR, file);
            try {
              const stat = fs.statSync(filePath);
              if (stat.mtimeMs < cutoffMs) {
                fs.unlinkSync(filePath);
                deleted++;
              }
            } catch (_) {}
          }
        }
      } catch (_) {}

      logger.info(`[Snapshot Cleanup] ${DAYS} günden eski: ${cleaned.count} DB kaydı temizlendi, ${deleted} dosya silindi`);
    }));

    // Takılı araç temizleme (her gün 04:00'te)
    cron.schedule('0 4 * * *', () => withCronLock('stuck-vehicle-cleanup', 300, async () => {
      const { RecoveryService } = require('./services/recovery.service');
      await RecoveryService.recoverStuckVehicles();
    }));

    // MİBOS servisinden eklenen kurum araçlarını güncel tut (varsayılan 6 saatte bir; MIBOS_SYNC_CRON ile değişir)
    const syncCron = process.env.MIBOS_SYNC_CRON || '15 */6 * * *';
    if (cron.validate(syncCron)) {
      cron.schedule(syncCron, () => withCronLock('mibos-sync', 600, async () => {
        const { syncFromService } = require('./services/freePlateSync.service');
        const r = await syncFromService();
        if (r.skipped) logger.warn(`[MİBOS Eşitleme] atlandı: ${r.skipped}`);
      }));
    } else logger.warn(`[MİBOS Eşitleme] geçersiz MIBOS_SYNC_CRON: ${syncCron}`);

    // Otomatik DB yedekleme (her gün 02:00'de)
    cron.schedule('0 2 * * *', () => withCronLock('db-backup', 600, async () => {
      try {
        const { BackupService } = require('./services/backup.service');
        await BackupService.runBackup();
        await BackupService.cleanOldBackups();
      } catch (err) { logger.error(`[Backup] Cron hatası: ${err.message}`); }
    }));

    // Keep-alive açık — Hikvision kamera persistent bağlantı bekliyor
    server.keepAliveTimeout = 120000;   // 2 dakika idle bağlantı timeout
    server.headersTimeout = 125000;     // keepAliveTimeout'tan biraz büyük olmalı

    server.listen(PORT, () => {
      logger.info(`
╔══════════════════════════════════════════╗
║     ParkNet Backend Başlatıldı          ║
║     Port: ${PORT}                           ║
║     Env: ${process.env.NODE_ENV || 'development'}                  ║
╚══════════════════════════════════════════╝
      `);
    });
  } catch (err) {
    logger.error('Başlatma hatası:', err);
    process.exit(1);
  }
}

// ========== PROCESS HANDLERS ==========

// Uncaught exception handler
process.on('uncaughtException', (err) => {
  logger.error(`UNCAUGHT EXCEPTION: ${err.message}\n${err.stack}`);
  // Graceful shutdown sonrası exit
  server.close(() => process.exit(1));
  setTimeout(() => process.exit(1), 10000);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error(`UNHANDLED REJECTION: ${reason}`);
});

// Graceful shutdown
async function gracefulShutdown(signal) {
  logger.info(`${signal} alındı, kapatılıyor...`);

  // Yeni bağlantıları reddet
  server.close(async () => {
    try {
      // Socket.IO bağlantılarını kapat
      io.close();
      logger.info('Socket.IO kapatıldı');

      // Redis bağlantısını kapat
      try {
        const redis = getRedis();
        if (redis) await redis.quit();
        logger.info('Redis bağlantısı kapatıldı');
      } catch {}

      // Veritabanı bağlantısını kapat
      await prisma.$disconnect();
      logger.info('PostgreSQL bağlantısı kapatıldı');

      process.exit(0);
    } catch (err) {
      logger.error(`Shutdown hatası: ${err.message}`);
      process.exit(1);
    }
  });

  // 30 saniye sonra force exit
  setTimeout(() => {
    logger.error('Graceful shutdown zaman aşımı, zorla kapatılıyor...');
    process.exit(1);
  }, 30000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

start();

module.exports = { app, io };
