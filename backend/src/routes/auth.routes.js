const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const logger = require('../config/logger');

const OTP_PURPOSE_LOGIN = 'login';
const OTP_EXPIRY_MIN = 5;
const OTP_MAX_ATTEMPTS = 5;

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { error: 'Çok fazla giriş denemesi. 15 dakika sonra tekrar deneyin.' },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.body?.email || req.ip,
});

// OTP isteme (resend + ilk gönderim) rate limit — IP + user bazlı
const otpRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { error: 'Çok fazla OTP isteği. 1 saat sonra tekrar deneyin.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function generateOtp() {
  // 6 haneli rakam, crypto.randomInt cryptographically secure
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function maskPhone(phone) {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '***';
  return digits.slice(0, 3) + '****' + digits.slice(-2);
}

async function sendLoginOtp(user, ipAddress) {
  // Son 1 dakikada OTP gönderildiyse yine gönderme (kötüye kullanım)
  const recent = await prisma.otpCode.findFirst({
    where: {
      userId: user.id,
      purpose: OTP_PURPOSE_LOGIN,
      createdAt: { gte: new Date(Date.now() - 60 * 1000) },
    },
    orderBy: { createdAt: 'desc' },
  });
  if (recent) {
    const wait = 60 - Math.floor((Date.now() - recent.createdAt.getTime()) / 1000);
    throw Object.assign(new Error(`Önceki kod hâlâ geçerli. ${wait} saniye sonra yeni kod isteyebilirsiniz.`), { statusCode: 429 });
  }

  // Son 24 saatte kaç OTP gönderildi?
  const dailyCount = await prisma.otpCode.count({
    where: {
      userId: user.id,
      purpose: OTP_PURPOSE_LOGIN,
      createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    },
  });
  if (dailyCount >= 100) {
    throw Object.assign(new Error('Günlük OTP limitine ulaşıldı (100). 24 saat sonra tekrar deneyin.'), { statusCode: 429 });
  }

  const code = generateOtp();
  const codeHash = await bcrypt.hash(code, 10);
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MIN * 60 * 1000);

  await prisma.otpCode.create({
    data: {
      userId: user.id,
      codeHash,
      purpose: OTP_PURPOSE_LOGIN,
      expiresAt,
      ipAddress,
    },
  });

  // SMS gönder
  const { sendSms } = require('../services/sms.service');
  const message = `ParkNet giriş kodunuz: ${code}. ${OTP_EXPIRY_MIN} dakika geçerli. Kimseyle paylaşmayın.`;
  const result = await sendSms(user.phone, message);
  if (!result.success) {
    // OTP_LOG_FALLBACK=true ise hata fırlatma, kodu log'a yaz (acil durum)
    if (process.env.OTP_LOG_FALLBACK === 'true') {
      logger.warn(`[OTP] SMS başarısız (${result.error}) — FALLBACK: kullanıcı log'dan okuyabilir`);
      logger.warn(`[OTP] ⚠️  ${user.email} için OTP kodu: ${code} (${OTP_EXPIRY_MIN}dk geçerli)`);
      return { expiresAt };
    }
    logger.error(`[OTP] SMS gönderilemedi: ${user.email} (${maskPhone(user.phone)}) — ${result.error}`);
    throw Object.assign(new Error('SMS gönderilemedi, lütfen tekrar deneyin'), { statusCode: 502 });
  }
  logger.info(`[OTP] Giriş kodu gönderildi: ${user.email} → ${maskPhone(user.phone)}`);
  return { expiresAt };
}

function makeTempToken(userId) {
  return jwt.sign(
    { pendingUserId: userId, pending: true },
    process.env.JWT_SECRET,
    { expiresIn: `${OTP_EXPIRY_MIN + 2}m` }
  );
}

// Token yalnız kimlik taşır; rol/şube ataması her istekte DB'den okunur (middleware/auth.js → authenticate).
function makeAuthToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
  );
}

const VALID_ROLES = ['ADMIN', 'MANAGER', 'OPERATOR'];

// Login/me sorgularında kullanılan ilişkiler
const USER_INCLUDE = { gate: true, branches: { include: { branch: { select: { id: true, name: true } } } } };

// İstemciye dönen kullanıcı nesnesi. branchIds: atanmış şubeler (ADMIN için boş = tüm şubeler).
// branchId: geriye uyumluluk için ilk atanmış şube.
function toUserPayload(user) {
  const branches = (user.branches || []).map((ub) => ub.branch).filter(Boolean);
  return {
    id: user.id,
    email: user.email,
    username: user.username || null,
    name: user.name,
    role: user.role,
    branchIds: branches.map((b) => b.id),
    branches,
    branchId: branches[0]?.id || null,
    gateId: user.gateId,
    gate: user.gate || null,
  };
}

/** Kullanıcı formundan gelen şube listesini doğrular. Non-admin için en az bir şube zorunlu. */
async function normalizeBranchIds(role, branchIds) {
  const ids = [...new Set((Array.isArray(branchIds) ? branchIds : []).filter((x) => typeof x === 'string' && x.trim()))];
  if (role !== 'ADMIN' && ids.length === 0) {
    throw Object.assign(new Error('Admin dışındaki kullanıcılara en az bir şube atanmalıdır'), { status: 400 });
  }
  if (ids.length) {
    const found = await prisma.branch.count({ where: { id: { in: ids } } });
    if (found !== ids.length) throw Object.assign(new Error('Geçersiz şube seçimi'), { status: 400 });
  }
  return ids;
}

/** Kapı seçildiyse atanmış şubelerden birine ait olmalı. */
async function validateGate(gateId, role, branchIds) {
  if (!gateId) return null;
  const gate = await prisma.gate.findUnique({ where: { id: gateId }, select: { branchId: true } });
  if (!gate) throw Object.assign(new Error('Geçersiz kapı'), { status: 400 });
  if (role !== 'ADMIN' && !branchIds.includes(gate.branchId)) {
    throw Object.assign(new Error('Kapı, kullanıcıya atanmış şubelerden birine ait olmalı'), { status: 400 });
  }
  return gateId;
}

// Login ekranı konfigürasyonu (PUBLIC) — OTP açık mı? Frontend buton/metnini buna göre gösterir
// (kapalıysa "SMS Kodu Gönder" yerine "Giriş Yap", SMS uyarısı gizli).
router.get('/config', (req, res) => {
  res.json({ otpEnabled: process.env.LOGIN_OTP_ENABLED === 'true' });
});

// 1. ADIM — E-posta + şifre doğrulama
// EXTERNAL_AUTH_ENABLED=true ise Ertansa Central Service ile doğrulanır, telefon dış sistemden alınır.
// Kapalı ise local User.password + local User.phone kullanılır.
router.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const { email: rawIdentifier, password } = req.body;
    if (!rawIdentifier) return res.status(400).json({ error: 'E-posta veya telefon gerekli' });
    if (!password) return res.status(400).json({ error: 'Şifre gerekli' });

    // Kimlik tipi algıla: @ → e-posta, yalnız telefon karakterleri → telefon, aksi halde → kullanıcı adı
    const identifier = rawIdentifier.trim();
    let user = null;
    if (identifier.includes('@')) {
      user = await prisma.user.findUnique({ where: { email: identifier }, include: USER_INCLUDE });
    } else if (/^[\d\s()+\-]{7,}$/.test(identifier)) {
      const phoneClean = identifier.replace(/\D/g, '');
      const phoneTail = phoneClean.slice(-10);
      const found = await prisma.$queryRawUnsafe(
        `SELECT email FROM users WHERE RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 10) = $1 AND "isActive" = true LIMIT 1`,
        phoneTail
      );
      if (found.length) user = await prisma.user.findUnique({ where: { email: found[0].email }, include: USER_INCLUDE });
    } else {
      // Kullanıcı adı (büyük/küçük harf duyarsız)
      user = await prisma.user.findFirst({ where: { username: { equals: identifier, mode: 'insensitive' } }, include: USER_INCLUDE });
    }
    if (!user || !user.isActive) return res.status(401).json({ error: 'Geçersiz kimlik bilgileri' });

    // Şifre doğrulama (zorunlu) — OTP'den önce.
    if (!user.password) {
      logger.warn(`[Auth] Şifresiz hesap login denemesi: ${user.email}`);
      return res.status(401).json({ error: 'Bu hesap için şifre tanımlı değil, yöneticinize başvurun' });
    }
    const passwordValid = await bcrypt.compare(String(password), user.password);
    if (!passwordValid) {
      logger.warn(`[Auth] Hatalı şifre: ${user.email}`);
      return res.status(401).json({ error: 'Geçersiz kimlik bilgileri' });
    }

    // SMS OTP (2FA) açık mı? Varsayılan KAPALI — yalnız LOGIN_OTP_ENABLED=true ise istenir.
    // Kapalıyken telefonu olsa bile direkt JWT döner (kod tabanlı default; deploy'da geri gelmez).
    const otpEnabled = process.env.LOGIN_OTP_ENABLED === 'true';

    // Telefon yoksa VEYA OTP kapalıysa direkt JWT
    if (!user.phone || !otpEnabled) {
      logger.info(`[Auth] Direkt login (${!user.phone ? 'telefon yok' : 'OTP kapalı'}): ${user.email}`);
      const token = makeAuthToken(user);
      return res.json({ token, user: toUserPayload(user) });
    }

    // 2FA zorunlu → OTP gönder + tempToken döndür
    try {
      const { expiresAt } = await sendLoginOtp(user, req.ip);
      const tempToken = makeTempToken(user.id);
      return res.json({
        requiresOtp: true,
        tempToken,
        phoneMasked: maskPhone(user.phone),
        expiresAt,
      });
    } catch (otpErr) {
      return res.status(otpErr.statusCode || 500).json({ error: otpErr.message });
    }
  } catch (err) { next(err); }
});

// 2. ADIM — SMS OTP doğrulama → gerçek JWT
router.post('/verify-otp', async (req, res, next) => {
  try {
    const { tempToken, code } = req.body;
    if (!tempToken || !code) return res.status(400).json({ error: 'tempToken ve kod gerekli' });

    let decoded;
    try {
      decoded = jwt.verify(tempToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Geçici oturum süresi doldu, tekrar giriş yapın' });
    }
    if (!decoded.pending || !decoded.pendingUserId) return res.status(401).json({ error: 'Geçersiz token' });

    const user = await prisma.user.findUnique({ where: { id: decoded.pendingUserId }, include: USER_INCLUDE });
    if (!user || !user.isActive) return res.status(401).json({ error: 'Kullanıcı bulunamadı' });

    // En son oluşturulmuş, kullanılmamış, süresi geçmemiş OTP'yi bul
    const otp = await prisma.otpCode.findFirst({
      where: {
        userId: user.id,
        purpose: OTP_PURPOSE_LOGIN,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!otp) return res.status(401).json({ error: 'Kod süresi doldu, yeni kod isteyin' });

    if (otp.attempts >= OTP_MAX_ATTEMPTS) {
      await prisma.otpCode.update({ where: { id: otp.id }, data: { usedAt: new Date() } });
      logger.warn(`[OTP] Maks deneme aşıldı: ${user.email}`);
      return res.status(429).json({ error: 'Çok fazla yanlış deneme. Yeni kod isteyin.' });
    }

    const codeStr = String(code).trim();
    const isValid = await bcrypt.compare(codeStr, otp.codeHash);

    if (!isValid) {
      await prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      const remaining = OTP_MAX_ATTEMPTS - (otp.attempts + 1);
      return res.status(401).json({ error: `Kod yanlış. ${remaining} hakkınız kaldı.` });
    }

    // Doğru → OTP'yi tüket, JWT üret
    await prisma.otpCode.update({ where: { id: otp.id }, data: { usedAt: new Date() } });
    const token = makeAuthToken(user);
    logger.info(`[OTP] Başarılı giriş: ${user.email}`);
    res.json({ token, user: toUserPayload(user) });
  } catch (err) { next(err); }
});

// OTP yeniden gönder
router.post('/resend-otp', otpRequestLimiter, async (req, res, next) => {
  try {
    const { tempToken } = req.body;
    if (!tempToken) return res.status(400).json({ error: 'tempToken gerekli' });

    let decoded;
    try {
      decoded = jwt.verify(tempToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Geçici oturum süresi doldu, tekrar giriş yapın' });
    }
    if (!decoded.pending || !decoded.pendingUserId) return res.status(401).json({ error: 'Geçersiz token' });

    const user = await prisma.user.findUnique({ where: { id: decoded.pendingUserId } });
    if (!user || !user.isActive || !user.phone) return res.status(401).json({ error: 'Kullanıcı bulunamadı' });

    try {
      const { expiresAt } = await sendLoginOtp(user, req.ip);
      res.json({ success: true, phoneMasked: maskPhone(user.phone), expiresAt });
    } catch (otpErr) {
      return res.status(otpErr.statusCode || 500).json({ error: otpErr.message });
    }
  } catch (err) { next(err); }
});

const USER_LIST_SELECT = {
  id: true, email: true, username: true, name: true, role: true, isActive: true, gateId: true, phone: true,
  externalUserId: true, createdAt: true,
  gate: { select: { id: true, name: true } },
  branches: { select: { branch: { select: { id: true, name: true } } } },
};

function toListUser(u) {
  const branches = (u.branches || []).map((x) => x.branch);
  return { ...u, branches, branchIds: branches.map((b) => b.id) };
}

function handleUniqueError(err, res) {
  const target = err.meta?.target || [];
  if (target.includes('username')) return res.status(409).json({ error: 'Bu kullanıcı adı zaten kayıtlı' });
  if (target.includes('phone')) return res.status(409).json({ error: 'Bu telefon numarası zaten kayıtlı' });
  return res.status(409).json({ error: 'Bu e-posta zaten kayıtlı' });
}

// Kayıt (sadece admin)
router.post('/register', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const { email, username, password, name, gateId, phone } = req.body;
    const role = req.body.role || 'OPERATOR';
    if (!email || !password || !name) {
      return res.status(400).json({ error: 'E-posta, şifre ve ad zorunludur' });
    }
    if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: 'Geçersiz rol' });
    const branchIds = await normalizeBranchIds(role, req.body.branchIds);
    const validGateId = await validateGate(gateId && gateId.trim() ? gateId : null, role, branchIds);
    const hashedPassword = await bcrypt.hash(password, 12);

    const user = await prisma.user.create({
      data: {
        email, password: hashedPassword, name,
        username: username && username.trim() ? username.trim() : null,
        role,
        gateId: validGateId,
        phone: phone ? phone.trim() : null,
        branches: { create: branchIds.map((branchId) => ({ branchId })) },
      },
      select: USER_LIST_SELECT,
    });

    res.status(201).json(toListUser(user));
  } catch (err) {
    if (err.code === 'P2002') return handleUniqueError(err, res);
    if (err.status === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

// Mevcut kullanıcı (atanmış şubelerle birlikte)
router.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: USER_INCLUDE });
    res.json(toUserPayload(user));
  } catch (err) { next(err); }
});

// Tüm kullanıcıları listele (sadece admin)
router.get('/users', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const users = await prisma.user.findMany({ select: USER_LIST_SELECT, orderBy: { createdAt: 'desc' } });
    res.json(users.map(toListUser));
  } catch (err) { next(err); }
});

// Kullanıcı güncelle (sadece admin). branchIds gönderilirse şube atamaları tamamen bununla değiştirilir.
router.put('/users/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const { name, email, username, role, gateId, isActive, password, phone, branchIds } = req.body;
    const existing = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true, role: true, gateId: true, branches: { select: { branchId: true } } },
    });
    if (!existing) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });

    const nextRole = role !== undefined ? role : existing.role;
    if (!VALID_ROLES.includes(nextRole)) return res.status(400).json({ error: 'Geçersiz rol' });
    if (req.params.id === req.user.id && (nextRole !== 'ADMIN' || isActive === false)) {
      return res.status(400).json({ error: 'Kendi admin yetkinizi kaldıramaz veya hesabınızı pasif edemezsiniz' });
    }
    // Şube zorunluluğu yalnız rol veya şube ataması değişirken denetlenir (ör. sadece pasifleştirme engellenmez).
    const nextBranchIds = (branchIds !== undefined || role !== undefined)
      ? await normalizeBranchIds(nextRole, branchIds !== undefined ? branchIds : existing.branches.map((b) => b.branchId))
      : existing.branches.map((b) => b.branchId);
    const nextGateId = gateId !== undefined ? (gateId || null) : existing.gateId;

    const data = {};
    if (name !== undefined) data.name = name;
    if (email !== undefined) data.email = email;
    if (username !== undefined) data.username = username && username.trim() ? username.trim() : null;
    if (role !== undefined) data.role = role;
    data.gateId = await validateGate(nextGateId, nextRole, nextBranchIds);
    if (isActive !== undefined) data.isActive = isActive;
    if (phone !== undefined) data.phone = phone ? phone.trim() : null;
    if (password) data.password = await bcrypt.hash(password, 12);

    const user = await prisma.$transaction(async (tx) => {
      if (branchIds !== undefined) {
        await tx.userBranch.deleteMany({ where: { userId: req.params.id } });
        if (nextBranchIds.length) {
          await tx.userBranch.createMany({ data: nextBranchIds.map((branchId) => ({ userId: req.params.id, branchId })) });
        }
      }
      return tx.user.update({ where: { id: req.params.id }, data, select: USER_LIST_SELECT });
    });
    res.json(toListUser(user));
  } catch (err) {
    if (err.code === 'P2002') return handleUniqueError(err, res);
    if (err.status === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

// Kullanıcı deaktif et (sadece admin)
router.delete('/users/:id', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    if (req.params.id === req.user.id) {
      return res.status(400).json({ error: 'Kendi hesabınızı deaktif edemezsiniz' });
    }
    await prisma.user.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });
    res.json({ message: 'Kullanıcı deaktif edildi' });
  } catch (err) { next(err); }
});

module.exports = router;
