/**
 * ParkNet Sync Routes — ParkNet Desktop (şube bilgisayarı) veri senkronizasyonu
 *
 * x-api-key (SYNC_API_KEY) ile korunur. Desktop yalnız kendi şubesinin verisini çeker:
 * izinli plakalar, kameralar, kara liste, kullanıcılar (offline login) ve giriş/çıkış kayıtlarını gönderir.
 * Ödeme / abonelik / tarife verisi yoktur.
 */

const router = require('express').Router();
const { prisma } = require('../config/database');
const logger = require('../config/logger');
const { saveEmbeddedJpeg } = require('../services/snapshot.service');

// Desktop'tan base64 gömülü ANPR fotoğrafını diske yaz + vehicleLog'a (entry/exitImageUrl) bağla.
// base64 yoksa sessizce geçer (eski desktop sürümü / fotoğraf alınamamış olabilir).
async function saveSyncImage(vehicleLogId, base64, plateNumber, direction) {
  try {
    if (!base64 || typeof base64 !== 'string') return;
    const buffer = Buffer.from(base64, 'base64');
    await saveEmbeddedJpeg(vehicleLogId, buffer, plateNumber, direction);
  } catch (err) {
    logger.warn(`[Sync][Foto] ${plateNumber} ${direction} kaydedilemedi: ${err.message}`);
  }
}

// Sync API Key doğrulama — gateway .env'de SYNC_API_KEY tanımlı olmalı
const SYNC_API_KEY = process.env.SYNC_API_KEY;
router.use((req, res, next) => {
  if (!SYNC_API_KEY) {
    logger.warn('[Sync] SYNC_API_KEY tanımlı değil — sync API erişime kapalı');
    return res.status(503).json({ error: 'Sync API yapılandırılmamış' });
  }
  const key = req.headers['x-api-key'] || req.headers.authorization?.replace('Bearer ', '');
  if (key !== SYNC_API_KEY) {
    return res.status(401).json({ error: 'Geçersiz API anahtarı' });
  }
  next();
});

// ========== CACHE VERİLERİ (Backend → Desktop, periyodik çekme) ==========

// İzinli plaka listesi — yalnız bu şubeye tanımlı aktif kayıtlar (global kayıt yok)
router.get('/free-plates/:branchId', async (req, res, next) => {
  try {
    const plates = await prisma.freePlate.findMany({
      where: { isActive: true, branchId: req.params.branchId },
      select: {
        plateNumber: true,
        name: true,
        description: true,
        institution: { select: { id: true, name: true } },
        company: { select: { id: true, name: true } },
      },
    });

    res.json(plates.map((p) => ({
      plateNumber: p.plateNumber,
      name: p.name,
      reason: p.name, // eski desktop sürümleri 'reason' alanını gösterir
      description: p.description,
      institutionId: p.institution ? p.institution.id : null,
      institutionName: p.institution ? p.institution.name : null,
      companyId: p.company ? p.company.id : null,
      companyName: p.company ? p.company.name : null,
    })));
  } catch (err) { next(err); }
});

// Kara liste plakaları (aktif; global + şube). Desktop lokal cache + ANPR girişte uyarı için.
router.get('/blacklist/:branchId', async (req, res, next) => {
  try {
    // Sadece bu şubenin kara listesi (global branchId=null kayıtlar HARİÇ — desktop şube-izole).
    const items = await prisma.blacklistedPlate.findMany({
      where: {
        isActive: true,
        branchId: req.params.branchId,
      },
      select: { plateNumber: true, reason: true, notes: true },
    });
    res.json(items);
  } catch (err) { next(err); }
});

// Lokal yönetilen kara liste push'u (Desktop → Backend). branchId + plateNumber ile upsert.
// Body: { branchId, items: [{ id, plateNumber, reason, notes, isActive }] }
router.post('/blacklist', async (req, res, next) => {
  try {
    const { branchId, items } = req.body;
    if (!branchId || !Array.isArray(items)) {
      return res.status(400).json({ error: 'branchId ve items dizisi gerekli' });
    }

    // createdBy/removedBy zorunlu (FK, GATEWAY'in user.id'si yok) → sistem kullanıcısı
    const sysUser =
      (await prisma.user.findFirst({ where: { role: 'ADMIN', isActive: true }, orderBy: { createdAt: 'asc' } }))
      || (await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } }));

    let upserted = 0, deactivated = 0, skipped = 0;
    for (const it of items) {
      try {
        const plate = (it.plateNumber || '').replace(/\s/g, '').toUpperCase();
        if (!plate) { skipped++; continue; }

        const existing = await prisma.blacklistedPlate.findFirst({
          where: { plateNumber: { equals: plate, mode: 'insensitive' }, branchId, isActive: true },
        });

        if (it.isActive === false) {
          if (existing) {
            await prisma.blacklistedPlate.update({
              where: { id: existing.id },
              data: { isActive: false, removedBy: sysUser?.id || existing.createdBy, removedAt: new Date() },
            });
            deactivated++;
          } else { skipped++; }
          continue;
        }

        if (existing) {
          await prisma.blacklistedPlate.update({
            where: { id: existing.id },
            data: { reason: it.reason || existing.reason, notes: it.notes ?? existing.notes },
          });
          upserted++;
        } else {
          if (!sysUser) { skipped++; continue; }  // createdBy sağlanamaz
          await prisma.blacklistedPlate.create({
            data: {
              plateNumber: plate,
              branchId,
              reason: it.reason || 'Gateway',
              notes: it.notes || null,
              isActive: true,
              createdBy: sysUser.id,
            },
          });
          upserted++;
        }
      } catch (e) {
        logger.error(`[Sync] Kara liste upsert hatası (${it.plateNumber}): ${e.message}`);
        skipped++;
      }
    }

    logger.info(`[Sync] Kara liste push: ${upserted} upsert, ${deactivated} iptal, ${skipped} atlandı (toplam: ${items.length})`);
    res.json({ success: true, upserted, deactivated, skipped, total: items.length });
  } catch (err) { next(err); }
});

// Kamera bilgileri (IP, tip, credentials, outputId)
router.get('/cameras/:branchId', async (req, res, next) => {
  try {
    const cameras = await prisma.camera.findMany({
      where: {
        branchId: req.params.branchId,
        isActive: true,
      },
      select: {
        ipAddress: true,
        type: true,
        username: true,
        password: true,
        config: true,
      },
    });

    // Kamera şifresi DB'de AES-GCM ile şifreli saklanır → desktop'a Digest auth için ÇÖZÜLMÜŞ gönder.
    // (decrypt: düz-metin/anahtarsız durumu güvenle olduğu gibi geçirir.) Şifreli gönderilirse desktop 401 alır.
    const { decrypt } = require('../config/encryption');
    res.json(cameras.map(c => ({
      ipAddress: c.ipAddress,
      type: c.type,
      username: c.username,
      password: decrypt(c.password),
      outputId: c.config?.outputId || 1,
    })));
  } catch (err) { next(err); }
});

// Bu şubeye atanmış kullanıcılar + ADMIN'ler (offline login için). BCrypt hash dahil — x-api-key korumalı, HTTPS.
// Aktif + pasif birlikte gönderilir (pasifleştirme de yansısın).
// branchIds: kullanıcının tüm atanmış şubeleri (ADMIN için boş = tüm şubeler); branchId: ilk şube (eski sürümler için).
router.get('/users/:branchId', async (req, res, next) => {
  try {
    const users = await prisma.user.findMany({
      where: {
        OR: [
          { role: 'ADMIN' },
          { branches: { some: { branchId: req.params.branchId } } },
        ],
      },
      select: {
        id: true, email: true, username: true, name: true, password: true, role: true, isActive: true,
        branches: { select: { branchId: true } },
      },
    });
    res.json(users.map((u) => {
      const branchIds = u.role === 'ADMIN' ? [] : u.branches.map((b) => b.branchId);
      return {
        id: u.id,
        email: u.email,
        username: u.username,
        name: u.name,
        passwordHash: u.password, // DB'de zaten BCrypt hash
        role: u.role,
        branchId: u.role === 'ADMIN' ? null : req.params.branchId,
        branchIds,
        isActive: u.isActive === true,
      };
    }));
  } catch (err) { next(err); }
});

// İçerideki araçlar (PARKED durumundaki araçlar)
router.get('/vehicles-inside/:branchId', async (req, res, next) => {
  try {
    const vehicles = await prisma.vehicleLog.findMany({
      where: {
        branchId: req.params.branchId,
        status: 'PARKED',
      },
      select: {
        plateNumber: true,
        entryTime: true,
      },
    });

    res.json(vehicles.map(v => ({
      plateNumber: v.plateNumber,
      entryTime: v.entryTime.toISOString(),
    })));
  } catch (err) { next(err); }
});

// ========== İŞLEM SENKRONİZASYONU (Desktop → Backend) ==========
// Body: { branchId, transactions: [{ type: 'entry'|'exit', plateNumber, originalPlateNumber?, entryTime, exitTime?,
//         duration?, entryImageBase64?, exitImageBase64? }] }
// Eski desktop sürümlerinin gönderdiği ücret/ödeme alanları yok sayılır.
router.post('/transactions', async (req, res, next) => {
  try {
    const { branchId, transactions } = req.body;
    if (!branchId || !transactions || !Array.isArray(transactions)) {
      return res.status(400).json({ error: 'branchId ve transactions dizisi gerekli' });
    }
    const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { id: true } });
    if (!branch) return res.status(404).json({ error: 'Şube bulunamadı' });

    let created = 0;
    let skipped = 0;

    for (const tx of transactions) {
      try {
        if (tx.type === 'entry') {
          // Aynı plaka ±60 sn içinde zaten kayıtlıysa atla (tekrar gönderim)
          const existing = await prisma.vehicleLog.findFirst({
            where: {
              branchId,
              plateNumber: { equals: tx.plateNumber, mode: 'insensitive' },
              entryTime: { gte: new Date(new Date(tx.entryTime).getTime() - 60000), lte: new Date(new Date(tx.entryTime).getTime() + 60000) },
            },
          });
          if (existing) { skipped++; continue; }

          const entryLog = await prisma.vehicleLog.create({
            data: {
              branchId,
              plateNumber: tx.plateNumber,
              originalPlateNumber: tx.originalPlateNumber || null,
              entryTime: new Date(tx.entryTime),
              status: tx.exitTime ? 'EXITED' : 'PARKED',
              ...(tx.exitTime ? { exitTime: new Date(tx.exitTime), duration: tx.duration ?? null } : {}),
              notes: 'Desktop giriş kaydı',
            },
          });
          await saveSyncImage(entryLog.id, tx.entryImageBase64, tx.plateNumber, 'entry');
          created++;

        } else if (tx.type === 'exit') {
          // Mevcut PARKED kaydı bul veya (giriş kaydı yoksa) yeni oluştur
          let vehicleLog = await prisma.vehicleLog.findFirst({
            where: { branchId, plateNumber: { equals: tx.plateNumber, mode: 'insensitive' }, status: 'PARKED' },
          });

          if (vehicleLog) {
            vehicleLog = await prisma.vehicleLog.update({
              where: { id: vehicleLog.id },
              data: {
                exitTime: new Date(tx.exitTime),
                duration: tx.duration ?? null,
                status: 'EXITED',
                notes: 'Desktop çıkış',
                ...(tx.originalPlateNumber ? { originalPlateNumber: tx.originalPlateNumber } : {}),
              },
            });
          } else {
            vehicleLog = await prisma.vehicleLog.create({
              data: {
                branchId,
                plateNumber: tx.plateNumber,
                originalPlateNumber: tx.originalPlateNumber || null,
                entryTime: tx.entryTime ? new Date(tx.entryTime) : new Date(tx.exitTime),
                exitTime: new Date(tx.exitTime),
                duration: tx.duration || 0,
                status: 'EXITED',
                notes: 'Desktop çıkış (giriş kaydı yok)',
              },
            });
          }

          // Çıkış tx'i hem giriş hem çıkış fotoğrafını taşıyabilir; eksik olan alanı ezmez.
          await saveSyncImage(vehicleLog.id, tx.entryImageBase64, tx.plateNumber, 'entry');
          await saveSyncImage(vehicleLog.id, tx.exitImageBase64, tx.plateNumber, 'exit');
          created++;
        } else {
          skipped++;
        }
      } catch (txErr) {
        logger.error(`[Sync] İşlem kaydı hatası (${tx.plateNumber}): ${txErr.message}`);
        skipped++;
      }
    }

    logger.info(`[Sync] Desktop senkronizasyonu: ${created} oluşturuldu, ${skipped} atlandı (toplam: ${transactions.length})`);
    res.json({ success: true, created, skipped, total: transactions.length });
  } catch (err) { next(err); }
});

// ========== GERİYE DÖNÜK FOTOĞRAF (Desktop → Backend) ==========
// Daha önce fotoğrafsız senkronize edilmiş kayıtlara, plaka + giriş zamanı eşleşmesiyle ANPR fotoğrafı bağlar.
// Body: { branchId, images: [{ plateNumber, entryTime, exitTime?, entryImageBase64?, exitImageBase64? }] }
// Yalnız boş olan (entry/exit)ImageUrl alanını doldurur — mevcut görseli EZMEZ.
router.post('/backfill-images', async (req, res, next) => {
  try {
    const { branchId, images } = req.body;
    if (!branchId || !Array.isArray(images)) {
      return res.status(400).json({ error: 'branchId ve images dizisi gerekli' });
    }

    let updated = 0, skipped = 0;
    for (const it of images) {
      try {
        const plate = (it.plateNumber || '').trim();
        if (!plate || !it.entryTime) { skipped++; continue; }

        // Kaydı plaka + giriş zamanı penceresiyle bul (transactions ile aynı eşleşme mantığı: ±60sn)
        const et = new Date(it.entryTime).getTime();
        const log = await prisma.vehicleLog.findFirst({
          where: {
            branchId,
            plateNumber: { equals: plate, mode: 'insensitive' },
            entryTime: { gte: new Date(et - 60000), lte: new Date(et + 60000) },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (!log) { skipped++; continue; }

        // Sadece boş olanı doldur (var olanı ezme)
        if (it.entryImageBase64 && !log.entryImageUrl) {
          await saveSyncImage(log.id, it.entryImageBase64, plate, 'entry');
          updated++;
        }
        if (it.exitImageBase64 && !log.exitImageUrl) {
          await saveSyncImage(log.id, it.exitImageBase64, plate, 'exit');
          updated++;
        }
      } catch (e) {
        logger.error(`[Sync][Backfill] ${it.plateNumber}: ${e.message}`);
        skipped++;
      }
    }

    logger.info(`[Sync] Foto backfill: ${updated} görsel bağlandı, ${skipped} atlandı (toplam: ${images.length})`);
    res.json({ success: true, updated, skipped, total: images.length });
  } catch (err) { next(err); }
});

// ========== ESKİ DESKTOP SÜRÜMLERİ İÇİN GEÇİŞ UYUMLULUĞU ==========
// Ödemesiz desktop sürümü tüm şube bilgisayarlarına dağıtılana kadar eski sürümlerin senkron döngüsü
// (ilk adımı başarısız olunca izinli plaka çekimini de atlıyordu) kırılmasın diye boş yanıt verir.
// Eski sürüm branch-config'ten paymentEnabled=false alır → çıkışta yalnız bariyer açar, ücret almaz.
// Tüm şubeler yeni sürüme geçince bu blok silinebilir.
router.get('/subscribers/:branchId', (req, res) => res.json([]));
router.get('/subscription-tariffs/:branchId', (req, res) => res.json([]));
router.get('/tariff/:branchId', (req, res) => res.json({ brackets: [] }));
router.post('/subscribers', (req, res) => res.json({ success: true, results: [] }));
router.post('/subscriber-events', (req, res) => res.json({ success: true, results: [], processed: 0, total: 0 }));
router.get('/branch-config/:branchId', (req, res) => res.json({ paymentEnabled: false, invoiceEnabled: false, vatRate: 0 }));

module.exports = router;
