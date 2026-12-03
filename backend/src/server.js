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
const { HikvisionPollingService } = require('./services/hikvision.service');
const { SubscriptionCronService } = require('./services/subscription-cron.service');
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
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'], // kamera snapshot/İZİBİZ portal PDF linkleri
      connectSrc: ["'self'", 'ws:', 'wss:'], // Socket.IO + serial bridge WS
      mediaSrc: ["'self'", 'blob:'],
      frameSrc: ["'self'", 'https://*.halkbank.com.tr', 'https://*.asseco-see.com.tr'], // 3D Secure iframe
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'", 'https://*.halkbank.com.tr', 'https://*.asseco-see.com.tr'], // bankaya POST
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
// ANPR endpoint'i kameralardan yoğun trafik alabilir — ayrı limit
app.use('/api/hikvision/anpr-event', rateLimit({
  windowMs: 60 * 1000,
  max: 600,               // Kameralar dakikada çok istek gönderebilir
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => stripPort(req.ip),
}));

app.use(express.json({ limit: '10mb' })); // ANPR image'ları için yeterli, 50mb gereksiz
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
app.use('/api/subscribers', require('./routes/subscriber.routes'));
app.use('/api/tariffs', require('./routes/tariff.routes'));
app.use('/api/payments', require('./routes/payment.routes'));
app.use('/api/hikvision', require('./routes/hikvision.routes'));
app.use('/api/free-plates', require('./routes/freePlate.routes'));
app.use('/api/institutions', require('./routes/institution.routes'));
app.use('/api/blacklist', require('./routes/blacklist.routes'));
app.use('/api/exemption-types', require('./routes/exemptionType.routes'));
app.use('/api/gates', require('./routes/gate.routes'));
app.use('/api/car-wash', require('./routes/carWash.routes'));
app.use('/api/dashboard', require('./routes/dashboard.routes'));
app.use('/api/logs', require('./routes/log.routes'));
app.use('/api/sync', require('./routes/sync.routes'));
app.use('/api/control-center', require('./routes/controlCenter.routes'));
app.use('/api/mobile', require('./routes/mobile.routes'));
app.use('/api/subscription-registration', require('./routes/subscription-registration.routes'));
app.use('/api/shifts', require('./routes/shift.routes'));
app.use('/api/health', require('./routes/health.routes'));
const smsTemplateModule = require('./routes/smsTemplate.routes');
app.use('/api/sms-templates', smsTemplateModule.router);
app.use('/api/bulk-sms', require('./routes/bulkSms.routes'));
// Sistem SMS şablonlarını seed et (idempotent)
smsTemplateModule.seedSystemTemplates().catch(() => {});
app.use('/api/invoices', require('./routes/invoice.routes'));

// Fatura görüntüleme (SMS/e-posta linki — UUID ile erişim)
const invoiceViewLimiter = require('express-rate-limit')({
  windowMs: 15 * 60 * 1000, // 15 dakika
  max: 30, // IP başına 30 istek
  standardHeaders: true,
  legacyHeaders: false,
});
app.get('/fatura/:id', invoiceViewLimiter, async (req, res) => {
  try {
    // UUID format doğrulaması (tahmin-brute-force koruması)
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(req.params.id)) {
      return res.status(400).send('<html><body style="font-family:sans-serif;text-align:center;padding:60px"><h2>Geçersiz fatura bağlantısı</h2></body></html>');
    }
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      include: {
        branch: { select: { name: true } },
        payment: {
          select: {
            paymentMethod: true, paidAt: true,
            vehicleLog: { select: { plateNumber: true, entryTime: true, exitTime: true, duration: true } },
            subscriber: { select: { plateNumber: true, name: true } },
          },
        },
      },
    });
    if (!invoice || invoice.status === 'CANCELLED') {
      return res.status(404).send('<html><body style="font-family:sans-serif;text-align:center;padding:60px"><h2>Fatura bulunamadı</h2><p>Bu fatura mevcut değil veya iptal edilmiş olabilir.</p></body></html>');
    }

    const plate = invoice.payment?.vehicleLog?.plateNumber || invoice.payment?.subscriber?.plateNumber || '-';
    const paidAt = invoice.payment?.paidAt ? new Date(invoice.payment.paidAt).toLocaleString('tr-TR') : new Date(invoice.createdAt).toLocaleString('tr-TR');
    const entryTime = invoice.payment?.vehicleLog?.entryTime ? new Date(invoice.payment.vehicleLog.entryTime).toLocaleString('tr-TR') : '';
    const exitTime = invoice.payment?.vehicleLog?.exitTime ? new Date(invoice.payment.vehicleLog.exitTime).toLocaleString('tr-TR') : '';
    const duration = invoice.payment?.vehicleLog?.duration || '';

    const html = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ParkNet e-Fatura — ${invoice.invoiceNumber}</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Segoe UI',system-ui,sans-serif;background:#f0f2f5;color:#1a1a2e;padding:20px}
    .container{max-width:600px;margin:0 auto;background:#fff;border-radius:16px;box-shadow:0 4px 24px rgba(0,0,0,0.08);overflow:hidden}
    .header{background:linear-gradient(135deg,#0ea5e9,#6366f1);color:#fff;padding:28px 32px;text-align:center}
    .header h1{font-size:22px;font-weight:700;margin-bottom:4px}
    .header p{font-size:13px;opacity:0.85}
    .body{padding:28px 32px}
    .invoice-no{text-align:center;margin-bottom:24px;padding:12px;background:#f8fafc;border-radius:10px;border:1px solid #e2e8f0}
    .invoice-no span{font-size:20px;font-weight:700;font-family:'Courier New',monospace;color:#0ea5e9;letter-spacing:1px}
    .row{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:14px}
    .row:last-child{border-bottom:none}
    .row .label{color:#64748b;font-weight:500}
    .row .value{font-weight:600;text-align:right}
    .total-row{background:#f8fafc;padding:16px;border-radius:10px;margin-top:16px;display:flex;justify-content:space-between;align-items:center}
    .total-row .label{font-size:16px;font-weight:600}
    .total-row .value{font-size:24px;font-weight:800;color:#0ea5e9}
    .footer{text-align:center;padding:20px 32px;border-top:1px solid #f1f5f9;color:#94a3b8;font-size:12px}
    .print-btn{display:block;margin:20px auto 0;padding:10px 32px;background:#0ea5e9;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer}
    .print-btn:hover{background:#0284c7}
    @media print{.print-btn{display:none !important}body{background:#fff;padding:0}.container{box-shadow:none}}
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>ParkNet e-Fatura</h1>
      <p>${invoice.branch?.name || 'ParkNet'} — Otopark Yönetim Sistemi</p>
    </div>
    <div class="body">
      <div class="invoice-no"><span>${invoice.invoiceNumber || '-'}</span></div>
      <div class="row"><span class="label">Alıcı</span><span class="value">${invoice.buyerName || 'Muhtelif'}</span></div>
      ${invoice.buyerTaxNo ? `<div class="row"><span class="label">VKN</span><span class="value">${invoice.buyerTaxNo}</span></div>` : ''}
      ${invoice.buyerTcNo && invoice.buyerTcNo !== '11111111111' ? `<div class="row"><span class="label">TCKN</span><span class="value">${invoice.buyerTcNo}</span></div>` : ''}
      <div class="row"><span class="label">Plaka</span><span class="value">${plate}</span></div>
      <div class="row"><span class="label">Tarih</span><span class="value">${paidAt}</span></div>
      ${entryTime ? `<div class="row"><span class="label">Giriş</span><span class="value">${entryTime}</span></div>` : ''}
      ${exitTime ? `<div class="row"><span class="label">Çıkış</span><span class="value">${exitTime}</span></div>` : ''}
      ${duration ? `<div class="row"><span class="label">Süre</span><span class="value">${duration} dk</span></div>` : ''}
      <div class="row"><span class="label">Net Tutar</span><span class="value">₺${Number(invoice.amount).toFixed(2)}</span></div>
      <div class="row"><span class="label">KDV (%${invoice.vatRate})</span><span class="value">₺${Number(invoice.vatAmount).toFixed(2)}</span></div>
      <div class="total-row">
        <span class="label">Toplam</span>
        <span class="value">₺${Number(invoice.totalAmount).toFixed(2)}</span>
      </div>
      ${invoice.description ? `<div style="margin-top:16px;padding:10px;background:#f8fafc;border-radius:8px;font-size:13px;color:#64748b">${invoice.description}</div>` : ''}
      <button class="print-btn" onclick="window.print()">🖨️ Yazdır</button>
    </div>
    <div class="footer">
      Bu belge ParkNet Otopark Yönetim Sistemi tarafından oluşturulmuştur.<br>
      Fatura No: ${invoice.invoiceNumber || '-'}
    </div>
  </div>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err) {
    logger.error(`[Fatura View] Hata: ${err.message}`);
    res.status(500).send('<html><body style="font-family:sans-serif;text-align:center;padding:60px"><h2>Bir hata oluştu</h2></body></html>');
  }
});

// Fatura XSLT önizleme (public — mobil uygulama için)
app.get('/fatura-preview/:id', invoiceViewLimiter, async (req, res) => {
  try {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(req.params.id)) {
      return res.status(400).send('<html><body style="font-family:sans-serif;text-align:center;padding:60px"><h2>Geçersiz bağlantı</h2></body></html>');
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      select: { invoiceNumber: true, ublXml: true, status: true },
    });

    if (!invoice || invoice.status === 'CANCELLED') {
      // UBL XML yoksa basit fatura görünümüne yönlendir
      return res.redirect(`/fatura/${req.params.id}`);
    }

    if (!invoice.ublXml) {
      return res.redirect(`/fatura/${req.params.id}`);
    }

    const xsltMatch = invoice.ublXml.match(/<cbc:EmbeddedDocumentBinaryObject[^>]*>([\s\S]*?)<\/cbc:EmbeddedDocumentBinaryObject>/);
    if (!xsltMatch) {
      return res.redirect(`/fatura/${req.params.id}`);
    }

    let xsltContent = Buffer.from(xsltMatch[1].trim(), 'base64').toString('utf-8');
    xsltContent = xsltContent.replace(/<xsl:character-map[\s\S]*?<\/xsl:character-map>/g, '');
    xsltContent = xsltContent.replace(/\s*use-character-maps="[^"]*"/g, '');
    xsltContent = xsltContent.replace(/version="2\.0"/, 'version="1.0"');

    const xmlB64 = Buffer.from(invoice.ublXml, 'utf-8').toString('base64');
    const xsltB64 = Buffer.from(xsltContent, 'utf-8').toString('base64');

    const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>e-Fatura — ${invoice.invoiceNumber}</title>
<style>
  body { margin: 0; padding: 0; }
  #loading { text-align: center; padding: 40px; font-family: sans-serif; color: #666; }
  #error { text-align: center; padding: 40px; font-family: sans-serif; color: #dc2626; display: none; }
</style>
</head><body>
<div id="loading">Fatura yükleniyor...</div>
<div id="error"></div>
<div id="output"></div>
<script>
(function() {
  function decodeB64UTF8(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }
  try {
    var parser = new DOMParser();
    var xmlDoc = parser.parseFromString(decodeB64UTF8('${xmlB64}'), 'application/xml');
    var xsltDoc = parser.parseFromString(decodeB64UTF8('${xsltB64}'), 'application/xml');
    var processor = new XSLTProcessor();
    processor.importStylesheet(xsltDoc);
    var result = processor.transformToFragment(xmlDoc, document);
    document.getElementById('loading').style.display = 'none';
    document.getElementById('output').appendChild(result);
  } catch(e) {
    document.getElementById('loading').style.display = 'none';
    document.getElementById('error').style.display = 'block';
    document.getElementById('error').textContent = 'Fatura görüntülenemedi: ' + e.message;
  }
})();
</script>
</body></html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err) {
    logger.error(`[Fatura Preview] ${err.message}`);
    res.redirect(`/fatura/${req.params.id}`);
  }
});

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
  logger.error(`${err.message}\n${err.stack}`);
  res.status(err.status || 500).json({
    error: process.env.NODE_ENV === 'production' ? 'Sunucu hatası' : err.message,
  });
});

// ========== SOCKET.IO ==========
// JWT doğrulama middleware
io.use((socket, next) => {
  const token = socket.handshake.auth?.token || socket.handshake.query?.token;
  if (!token) {
    return next(new Error('Yetkilendirme token\'ı gerekli'));
  }
  try {
    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    socket.user = decoded;
    next();
  } catch (err) {
    return next(new Error('Geçersiz veya süresi dolmuş token'));
  }
});

// PushService'e io instance'ını ver
try { const { PushService } = require('./services/push.service'); PushService.setIO(io); } catch (_) {}

io.on('connection', (socket) => {
  const userLabel = socket.user?.type === 'mobile' ? `mobile:${socket.user.phone}` : (socket.user?.email || 'unknown');
  logger.info(`Socket bağlandı: ${socket.id} (${userLabel})`);

  // Mobil kullanıcı — kendi odasına otomatik katıl
  if (socket.user?.type === 'mobile' && socket.user?.id) {
    socket.join(`mobile:${socket.user.id}`);
    logger.info(`Socket ${socket.id} -> mobile:${socket.user.id} odasına katıldı`);
  }

  // Mobil kullanıcı plaka odalarına katılma
  socket.on('join-mobile', (data) => {
    if (socket.user?.type === 'mobile' && socket.user?.id) {
      socket.join(`mobile:${socket.user.id}`);
    }
  });

  socket.on('join-branch', (branchId) => {
    // Authorization: non-admin kullanıcılar sadece kendi şubesine katılabilir
    if (socket.user.role !== 'ADMIN' && socket.user.branchId && socket.user.branchId !== branchId) {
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
    // Authorization: gate'in branch'ine erişimi kontrol et
    if (socket.user.role !== 'ADMIN' && socket.user.branchId) {
      try {
        const gate = await prisma.gate.findUnique({ where: { id: gateId }, select: { branchId: true } });
        if (gate && gate.branchId !== socket.user.branchId) {
          socket.emit('error', { message: 'Bu kapıya erişim yetkiniz yok' });
          return;
        }
      } catch (err) {
        logger.error(`[Socket] Gate auth hatası: ${err.message}`);
      }
    }
    socket.join(`gate:${gateId}`);
    logger.debug(`Socket ${socket.id} -> gate:${gateId} odasına katıldı`);
  });

  socket.on('leave-gate', (gateId) => {
    socket.leave(`gate:${gateId}`);
  });

  // Kontrol Merkezi — tüm şubeleri izle (sadece ADMIN, MANAGER, OPERATOR)
  socket.on('join-control-center', async () => {
    if (!['ADMIN', 'MANAGER', 'OPERATOR'].includes(socket.user.role)) {
      socket.emit('error', { message: 'Kontrol merkezine erişim yetkiniz yok' });
      return;
    }
    socket.join('control-center');
    try {
      // ADMIN tüm şubelere, diğerleri sadece kendi şubesine
      const whereClause = socket.user.role === 'ADMIN'
        ? { isActive: true }
        : { isActive: true, id: socket.user.branchId };
      const branches = await prisma.branch.findMany({ where: whereClause, select: { id: true } });
      branches.forEach(b => socket.join(`branch:${b.id}`));
      logger.info(`[Kontrol Merkezi] ${socket.user?.name || socket.id} katıldı (${branches.length} şube)`);
      socket.to('control-center').emit('control-center-presence', {
        userId: socket.user?.id,
        name: socket.user?.name,
        action: 'joined',
      });
    } catch (err) {
      logger.error(`[Kontrol Merkezi] Şube room join hatası: ${err.message}`);
    }
  });

  socket.on('leave-control-center', () => {
    socket.leave('control-center');
    socket.to('control-center').emit('control-center-presence', {
      userId: socket.user?.id,
      name: socket.user?.name,
      action: 'left',
    });
    logger.debug(`[Kontrol Merkezi] ${socket.user?.name || socket.id} ayrıldı`);
  });

  socket.on('disconnect', (reason) => {
    // Tüm room'lardan temizle (phantom socket önleme)
    const rooms = Array.from(socket.rooms);
    rooms.forEach(room => {
      if (room !== socket.id) socket.leave(room);
    });

    // Kontrol merkezinden ayrılma bildirimi
    socket.to('control-center').emit('control-center-presence', {
      userId: socket.user?.id,
      name: socket.user?.name,
      action: 'left',
    });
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

    // Hikvision kamera AlertStream (sadece kameralarla aynı ağdaysa)
    if (process.env.ENABLE_ALERT_STREAM !== 'false') {
      const hikvisionService = new HikvisionPollingService(io);
      await hikvisionService.startPolling();
      app.set('hikvisionService', hikvisionService);
      logger.info('Hikvision ANPR polling başlatıldı');
    } else {
      logger.info('AlertStream devre dışı (ENABLE_ALERT_STREAM=false). HTTP Callback kullanılıyor.');
    }

    // ─── Startup Recovery: Takılı araçları kurtar ───
    try {
      const { RecoveryService } = require('./services/recovery.service');
      const recovered = await RecoveryService.recoverStuckVehicles();
      if (recovered > 0) logger.info(`Startup recovery: ${recovered} takılı araç düzeltildi`);
    } catch (err) { logger.error(`Startup recovery hatası: ${err.message}`); }

    // ─── Startup Reset: Tüm validatörlerde bekleyen zombie komutları temizle ───
    // Önceki session'dan asılı kalmış "kart bekle" state'leri sıfırlanır
    try {
      const SerialBridgeClient = require('./services/serial-bridge-client.service');
      const gates = await prisma.gate.findMany({
        where: { isActive: true, serialBridgeUrl: { not: null } },
        select: { serialBridgeUrl: true, branchId: true, name: true },
      });
      const uniqueUrls = [...new Set(gates.map(g => g.serialBridgeUrl).filter(Boolean))];
      for (const url of uniqueUrls) {
        SerialBridgeClient.disconnectCard(url).catch(() => {});
      }
      if (uniqueUrls.length > 0) {
        logger.info(`Startup validator reset: ${uniqueUrls.length} validatöre disconnect-card gönderildi`);
      }
    } catch (err) { logger.warn(`Startup validator reset hatası: ${err.message}`); }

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

    // Her gün 00:05'te süresi dolan abonelikleri kontrol et
    cron.schedule('5 0 * * *', () => withCronLock('subscription-check', 300, async () => {
      logger.info('Abonelik kontrol cron çalışıyor...');
      await SubscriptionCronService.checkExpiringSubscriptions();
    }));

    // Her gün 09:00'da hatırlatma SMS'lerini gönder
    cron.schedule('0 9 * * *', () => withCronLock('subscription-sms', 600, async () => {
      logger.info('Abonelik hatırlatma SMS cron çalışıyor...');
      await SubscriptionCronService.sendExpiryReminders();
    }));

    // Her 5 dakikada e-fatura retry ve durum sorgulama
    cron.schedule('*/5 * * * *', () => withCronLock('invoice-retry', 240, async () => {
      const { InvoiceService } = require('./services/invoice.service');
      await InvoiceService.retryFailed();
      await InvoiceService.pollPendingStatuses();
    }));

    // Her saat doluluk istatistiklerini cache'le
    cron.schedule('0 * * * *', () => withCronLock('occupancy-cache', 120, async () => {
      await SubscriptionCronService.cacheOccupancyStats();
    }));

    // Her 10 dakikada eski uyarıları otomatik kapat
    cron.schedule('*/10 * * * *', () => withCronLock('alert-expire', 120, async () => {
      const { AlertService } = require('./services/alert.service');
      await AlertService.expireOldAlerts();
    }));

    // Her saat süresi dolan araç yıkama indirimlerini expire et
    cron.schedule('30 * * * *', () => withCronLock('carwash-expire', 120, async () => {
      const { CarWashService } = require('./services/car-wash.service');
      await CarWashService.expireOldDiscounts();
    }));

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

    // ========== WebSocket Bridge Proxy ==========
    // HTTPS sayfadan ws:// validatöre direkt bağlanılamaz (mixed content)
    // Bu proxy: wss://DOMAIN/ws/bridge/GATE_ID → ws://VALIDATÖR_IP:PORT
    const WebSocket = require('ws');
    const jwt = require('jsonwebtoken');
    const wss = new WebSocket.Server({ noServer: true });

    server.on('upgrade', async (req, socket, head) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (!url.pathname.startsWith('/ws/bridge/')) return;

      // JWT doğrula
      const token = url.searchParams.get('token');
      if (!token) { socket.destroy(); return; }
      try { jwt.verify(token, process.env.JWT_SECRET); } catch { socket.destroy(); return; }

      const gateId = url.pathname.replace('/ws/bridge/', '');
      if (!gateId) { socket.destroy(); return; }

      // Gate'in serialBridgeUrl'ini al
      const gate = await prisma.gate.findUnique({ where: { id: gateId }, select: { serialBridgeUrl: true } });
      if (!gate?.serialBridgeUrl) { socket.destroy(); return; }

      wss.handleUpgrade(req, socket, head, (clientWs) => {
        // Validatöre bağlan
        let bridgeWs;
        try {
          bridgeWs = new WebSocket(gate.serialBridgeUrl, { handshakeTimeout: 5000 });
        } catch { clientWs.close(1011, 'Bridge bağlantı hatası'); return; }

        bridgeWs.on('open', () => {
          logger.info(`[WS Proxy] Bridge bağlandı: ${gateId} → ${gate.serialBridgeUrl}`);
        });

        // İki yönlü veri aktarımı
        clientWs.on('message', (data) => {
          if (bridgeWs.readyState === WebSocket.OPEN) bridgeWs.send(data);
        });
        bridgeWs.on('message', (data) => {
          if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data);
        });

        // Kapanış
        clientWs.on('close', () => { try { bridgeWs.close(); } catch {} });
        bridgeWs.on('close', () => { try { clientWs.close(); } catch {} });
        bridgeWs.on('error', (err) => {
          logger.warn(`[WS Proxy] Bridge hatası (${gateId}): ${err.message}`);
          try { clientWs.close(1011, 'Bridge hatası'); } catch {}
        });
        clientWs.on('error', () => { try { bridgeWs.close(); } catch {} });
      });
    });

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
