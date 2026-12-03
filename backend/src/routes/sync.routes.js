/**
 * ParkNet Sync Routes — Offline Gateway için veri senkronizasyon endpoint'leri
 *
 * Bu route'lar sadece offline-gateway tarafından kullanılır.
 * Mevcut route'lara hiç dokunmaz.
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

// ========== CACHE VERİLERİ (Gateway → Backend, periyodik çekme) ==========

// Aktif abonelerin plaka listesi
router.get('/subscribers/:branchId', async (req, res, next) => {
  try {
    const subscribers = await prisma.subscriber.findMany({
      where: {
        branchId: req.params.branchId,
        status: 'ACTIVE',
        endDate: { gte: new Date() },
      },
      select: {
        plateNumber: true,
        name: true,
        startDate: true,
        endDate: true,
      },
    });

    res.json(subscribers.map(s => ({
      plateNumber: s.plateNumber,
      name: s.name,
      validFrom: s.startDate ? s.startDate.toISOString() : null,
      validUntil: s.endDate.toISOString(),
    })));
  } catch (err) { next(err); }
});

// Lokal yönetilen abonelerin push'u (Desktop → Backend). branchId + plateNumber ile upsert.
// Body: { branchId, subscribers: [{ id, plateNumber, name, phone, validUntil, isStaff, isActive,
//   tcNo?, invoiceType?, companyName?, taxNo?, taxOffice?, companyAddress?, vehicleType? }] }
// NOT: Bu uç tahsilatSIZ kimlik/fatura düzenlemesini yayar. Bitiş tarihi (endDate) yalnızca validUntil
// gönderilirse değişir; tarife/ödeme DEĞİŞMEZ — ücretli işlemler /subscriber-events'ten gider.
router.post('/subscribers', async (req, res, next) => {
  try {
    const { branchId, subscribers } = req.body;
    if (!branchId || !Array.isArray(subscribers)) {
      return res.status(400).json({ error: 'branchId ve subscribers dizisi gerekli' });
    }

    // Subscriber.tariffId zorunlu (FK) → varsayılan abonelik tarifesi (bracket olmayan tercih edilir)
    const defaultTariff =
      (await prisma.tariff.findFirst({ where: { isActive: true, minMinutes: null }, orderBy: { sortOrder: 'asc' } }))
      || (await prisma.tariff.findFirst({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }));

    let upserted = 0, deactivated = 0, skipped = 0;
    for (const s of subscribers) {
      try {
        const plate = (s.plateNumber || '').replace(/\s/g, '').toUpperCase();
        if (!plate) { skipped++; continue; }

        const existing = await prisma.subscriber.findFirst({ where: { branchId, plateNumber: plate } });
        const endDate = s.validUntil ? new Date(s.validUntil)
          : (existing?.endDate || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000));
        const status = s.isActive === false ? 'CANCELLED' : 'ACTIVE';

        if (existing) {
          await prisma.subscriber.update({
            where: { id: existing.id },
            data: {
              name: s.name ?? existing.name,
              phone: s.phone ?? existing.phone,
              endDate,
              isStaff: !!s.isStaff,
              status,
              // Kimlik/fatura alanları (tahsilatsız düzenleme) — yalnız gönderildiyse güncelle
              tcNo: s.tcNo ?? existing.tcNo,
              invoiceType: s.invoiceType ?? existing.invoiceType,
              companyName: s.companyName ?? existing.companyName,
              taxNo: s.taxNo ?? existing.taxNo,
              taxOffice: s.taxOffice ?? existing.taxOffice,
              companyAddress: s.companyAddress ?? existing.companyAddress,
              ...(s.vehicleType ? { vehicleType: s.vehicleType } : {}),
              notes: 'Gateway senkronizasyonu',
            },
          });
          if (status === 'CANCELLED') deactivated++; else upserted++;
        } else {
          if (s.isActive === false) { skipped++; continue; }  // zaten yok + pasif → atla
          if (!defaultTariff) { skipped++; continue; }         // tarife yoksa FK sağlanamaz
          await prisma.subscriber.create({
            data: {
              plateNumber: plate,
              name: s.name || plate,
              phone: s.phone || null,
              branchId,
              tariffId: defaultTariff.id,
              startDate: new Date(),
              endDate,
              isStaff: !!s.isStaff,
              status: 'ACTIVE',
              tcNo: s.tcNo || null,
              invoiceType: s.invoiceType || 'BIREYSEL',
              companyName: s.companyName || null,
              taxNo: s.taxNo || null,
              taxOffice: s.taxOffice || null,
              companyAddress: s.companyAddress || null,
              ...(s.vehicleType ? { vehicleType: s.vehicleType } : {}),
              notes: 'Gateway senkronizasyonu',
            },
          });
          upserted++;
        }
      } catch (e) {
        logger.error(`[Sync] Abone upsert hatası (${s.plateNumber}): ${e.message}`);
        skipped++;
      }
    }

    logger.info(`[Sync] Abone push: ${upserted} upsert, ${deactivated} iptal, ${skipped} atlandı (toplam: ${subscribers.length})`);
    res.json({ success: true, upserted, deactivated, skipped, total: subscribers.length });
  } catch (err) { next(err); }
});

// Abonelik tarifeleri (DAILY/WEEKLY/MONTHLY/YEARLY) — desktop offline plan seçimi için cache'ler.
// Tarife şube-bağımsız (global); branchId URL tutarlılığı için. (x-api-key korumalı — router seviyesinde.)
router.get('/subscription-tariffs/:branchId', async (req, res, next) => {
  try {
    const tariffs = await prisma.tariff.findMany({
      where: { isActive: true, type: { in: ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] } },
      orderBy: { sortOrder: 'asc' },
      select: { id: true, name: true, type: true, price: true, unit: true, vehicleType: true },
    });
    res.json(tariffs.map(t => ({
      id: t.id,
      name: t.name,
      type: t.type,
      price: parseFloat(t.price),
      unit: t.unit,
      vehicleType: t.vehicleType,   // null = tüm araç tipleri
    })));
  } catch (err) { next(err); }
});

// Abone FİNANSAL işlem push'u (Desktop → Backend): yeni kayıt / yenileme / tarife değişikliği + POS ödemesi.
// Local-first: desktop önce lokale yazar, sonra bunu ANINDA çağırır; başarısızsa 23:00 toplu push tekrar dener.
// Idempotent: Payment.transactionId UNIQUE → aynı POS slip'i iki kez işlenmez (anında + 23:00 çift gönderim güvenli).
// Body: { branchId, events: [{ id, kind('NEW'|'RENEW'|'TARIFF_CHANGE'), plateNumber, name, phone, tcNo,
//   invoiceType, companyName, taxNo, taxOffice, companyAddress, vehicleType, isStaff, tariffId,
//   startDate, validUntil, payment?: { amount, paymentMethod, transactionId, cardLast4, paidAt } }] }
router.post('/subscriber-events', async (req, res, next) => {
  try {
    const { branchId, events } = req.body;
    if (!branchId || !Array.isArray(events)) {
      return res.status(400).json({ error: 'branchId ve events dizisi gerekli' });
    }

    const results = [];
    for (const ev of events) {
      try {
        const plate = (ev.plateNumber || '').replace(/\s/g, '').toUpperCase();
        if (!plate) { results.push({ id: ev.id, ok: false, error: 'plaka yok' }); continue; }

        let subscriber = await prisma.subscriber.findFirst({ where: { branchId, plateNumber: plate } });

        // Tarife doğrula (FK zorunlu). Geçersiz/eksikse mevcut aboneninkine, yoksa ilk aktif tarifeye düş.
        let tariffId = ev.tariffId || null;
        if (tariffId) {
          const t = await prisma.tariff.findFirst({ where: { id: tariffId, isActive: true }, select: { id: true } });
          if (!t) tariffId = null;
        }
        if (!tariffId) {
          tariffId = subscriber?.tariffId
            || (await prisma.tariff.findFirst({ where: { isActive: true, type: { in: ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] } }, orderBy: { sortOrder: 'asc' }, select: { id: true } }))?.id
            || (await prisma.tariff.findFirst({ where: { isActive: true }, orderBy: { sortOrder: 'asc' }, select: { id: true } }))?.id;
        }
        if (!tariffId) { results.push({ id: ev.id, ok: false, error: 'tarife yok (FK sağlanamadı)' }); continue; }

        const startDate = ev.startDate ? new Date(ev.startDate) : (subscriber?.startDate || new Date());
        const endDate = ev.validUntil ? new Date(ev.validUntil) : (subscriber?.endDate || new Date());

        const subData = {
          name: ev.name || subscriber?.name || plate,
          phone: ev.phone ?? subscriber?.phone ?? null,
          tcNo: ev.tcNo ?? subscriber?.tcNo ?? null,
          invoiceType: ev.invoiceType || subscriber?.invoiceType || 'BIREYSEL',
          companyName: ev.companyName ?? subscriber?.companyName ?? null,
          taxNo: ev.taxNo ?? subscriber?.taxNo ?? null,
          taxOffice: ev.taxOffice ?? subscriber?.taxOffice ?? null,
          companyAddress: ev.companyAddress ?? subscriber?.companyAddress ?? null,
          vehicleType: ev.vehicleType || subscriber?.vehicleType || 'BINEK',
          isStaff: !!ev.isStaff,
          tariffId,
          startDate,
          endDate,
          status: 'ACTIVE',
          activatedAt: new Date(),
          notes: `Desktop ${ev.kind || 'işlem'}`,
        };

        if (subscriber) {
          subscriber = await prisma.subscriber.update({ where: { id: subscriber.id }, data: subData });
        } else {
          subscriber = await prisma.subscriber.create({ data: { plateNumber: plate, branchId, ...subData } });
        }

        // POS ödemesi (varsa) — transactionId ile idempotent.
        let paymentId = null;
        const p = ev.payment;
        if (p && Number(p.amount) > 0 && p.transactionId) {
          const txId = String(p.transactionId);
          const existingPay = await prisma.payment.findUnique({ where: { transactionId: txId } }).catch(() => null);
          if (existingPay) {
            paymentId = existingPay.id;
          } else {
            try {
              const payment = await prisma.payment.create({
                data: {
                  branchId,
                  subscriberId: subscriber.id,
                  amount: Number(p.amount),
                  paymentMethod: p.paymentMethod || 'TEMASSIZ_KART',
                  status: 'COMPLETED',
                  transactionId: txId,
                  paidAt: p.paidAt ? new Date(p.paidAt) : new Date(),
                  description: `Abone ${ev.kind || ''} — ${plate}`.trim(),
                  providerData: { source: 'desktop_pos', kind: ev.kind || null, cardLast4: p.cardLast4 || null, tariffId },
                },
              });
              paymentId = payment.id;
              // E-Arşiv: şube invoiceEnabled + tutar>0 + FREE-değil → InvoiceService kendi içinde gate'ler. Fire-and-forget.
              const { InvoiceService } = require('../services/invoice.service');
              InvoiceService.createInvoiceForPayment(payment.id)
                .catch((e) => logger.error(`[Sync][Abone Fatura] ${plate}: ${e.message}`));
            } catch (payErr) {
              if (payErr.code === 'P2002') {
                // transactionId yarışı (anında + 23:00 çakışması) — zaten oluşturulmuş, onu kullan.
                const ex = await prisma.payment.findUnique({ where: { transactionId: txId } }).catch(() => null);
                paymentId = ex?.id || null;
              } else throw payErr;
            }
          }
        }

        results.push({ id: ev.id, ok: true, subscriberId: subscriber.id, paymentId });
      } catch (e) {
        logger.error(`[Sync] Abone event hatası (${ev.plateNumber}): ${e.message}`);
        results.push({ id: ev.id, ok: false, error: e.message });
      }
    }

    const okCount = results.filter(r => r.ok).length;
    logger.info(`[Sync] Abone event push: ${okCount}/${events.length} işlendi`);
    res.json({ success: true, results, processed: okCount, total: events.length });
  } catch (err) { next(err); }
});

// Ücretsiz plaka listesi
router.get('/free-plates/:branchId', async (req, res, next) => {
  try {
    const plates = await prisma.freePlate.findMany({
      where: {
        isActive: true,
        OR: [
          { branchId: req.params.branchId },
          { branchId: null },
        ],
      },
      select: {
        plateNumber: true,
        reason: true,
        description: true,
        exemptionType: { select: { label: true } },
        institution: { select: { id: true, name: true } },
        company: { select: { id: true, name: true } },
      },
    });

    res.json(plates.map(p => ({
      plateNumber: p.plateNumber,
      reason: p.reason,
      description: p.description,
      exemptionLabel: p.exemptionType ? p.exemptionType.label : null,
      // Kurum / Şirket (kademeli): desktop şubeye göre listede gösterebilsin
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

// Kademe bazlı tarife verileri
router.get('/tariff/:branchId', async (req, res, next) => {
  try {
    // Kademe bazlı tarifeler (bracket sistemi)
    const brackets = await prisma.tariff.findMany({
      where: {
        type: 'HOURLY',
        isActive: true,
        minMinutes: { not: null },
        maxMinutes: { not: null },
      },
      orderBy: { minMinutes: 'asc' },
      select: {
        price: true,
        minMinutes: true,
        maxMinutes: true,
        validStartTime: true,
        validEndTime: true,
        validDays: true,
      },
    });

    // Basit tarife (fallback)
    const simpleTariff = await prisma.tariff.findFirst({
      where: { type: 'HOURLY', isActive: true },
      select: {
        price: true,
        firstHourPrice: true,
        extraHourPrice: true,
        maxDailyPrice: true,
      },
    });

    res.json({
      brackets: brackets.map(b => ({
        price: parseFloat(b.price),
        minMinutes: b.minMinutes,
        maxMinutes: b.maxMinutes,
        validStartTime: b.validStartTime,
        validEndTime: b.validEndTime,
        validDays: b.validDays,
      })),
      ...(simpleTariff ? {
        price: parseFloat(simpleTariff.price),
        firstHourPrice: simpleTariff.firstHourPrice ? parseFloat(simpleTariff.firstHourPrice) : null,
        extraHourPrice: simpleTariff.extraHourPrice ? parseFloat(simpleTariff.extraHourPrice) : null,
        maxDailyPrice: simpleTariff.maxDailyPrice ? parseFloat(simpleTariff.maxDailyPrice) : null,
      } : {}),
    });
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

// Şube + global kullanıcılar (offline login için). BCrypt password hash dahil — x-api-key korumalı, HTTPS.
// Desktop users_local'a yazar; web'de eklenen kullanıcı o PC'de hiç giriş yapmadan iner, şifre değişikliği yansır.
// Aktif + pasif birlikte gönderilir (pasifleştirme de yansısın); branchId null = tüm şubelere erişen (admin).
router.get('/users/:branchId', async (req, res, next) => {
  try {
    const users = await prisma.user.findMany({
      where: { OR: [{ branchId: req.params.branchId }, { branchId: null }] },
      select: { id: true, email: true, username: true, name: true, password: true, role: true, branchId: true, isActive: true },
    });
    res.json(users.map(u => ({
      id: u.id,
      email: u.email,
      username: u.username,
      name: u.name,
      passwordHash: u.password,   // DB'de zaten BCrypt hash
      role: u.role,
      branchId: u.branchId,
      isActive: u.isActive === true,
    })));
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

// ========== İŞLEM SENKRONİZASYONU (Gateway → Backend, internet gelince) ==========

router.post('/transactions', async (req, res, next) => {
  try {
    const { branchId, transactions } = req.body;
    if (!branchId || !transactions || !Array.isArray(transactions)) {
      return res.status(400).json({ error: 'branchId ve transactions dizisi gerekli' });
    }

    let created = 0;
    let skipped = 0;

    for (const tx of transactions) {
      try {
        if (tx.type === 'entry') {
          // Giriş kaydı — zaten çıkmışsa atla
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
              notes: 'Offline giriş kaydı',
            },
          });
          // ANPR giriş fotoğrafı (desktop lokal-first; base64 gömülü) → diske yaz + entryImageUrl bağla
          await saveSyncImage(entryLog.id, tx.entryImageBase64, tx.plateNumber, 'entry');
          created++;

        } else if (tx.type === 'exit') {
          // Offline uygulanan istisna bilgisi (kolon yok → notes'a etiket olarak, vehicle.routes deseni)
          const exemptionTag = tx.exemptionType
            ? ` [İstisna: ${tx.exemptionType}${tx.exemptionNote ? ` — ${tx.exemptionNote}` : ''}]`
            : '';
          // Çıkış kaydı — mevcut PARKED kaydı bul veya yeni oluştur
          let vehicleLog = await prisma.vehicleLog.findFirst({
            where: {
              branchId,
              plateNumber: { equals: tx.plateNumber, mode: 'insensitive' },
              status: 'PARKED',
            },
          });

          if (vehicleLog) {
            // Mevcut kaydı güncelle
            vehicleLog = await prisma.vehicleLog.update({
              where: { id: vehicleLog.id },
              data: {
                exitTime: new Date(tx.exitTime),
                duration: tx.duration,
                amount: tx.amount || 0,
                status: 'EXITED',
                notes: 'Offline çıkış' + exemptionTag,
                ...(tx.originalPlateNumber ? { originalPlateNumber: tx.originalPlateNumber } : {}),
              },
            });
          } else {
            // Yeni kayıt oluştur (giriş kaydı bulunamadı)
            vehicleLog = await prisma.vehicleLog.create({
              data: {
                branchId,
                plateNumber: tx.plateNumber,
                originalPlateNumber: tx.originalPlateNumber || null,
                entryTime: tx.entryTime ? new Date(tx.entryTime) : new Date(tx.exitTime),
                exitTime: new Date(tx.exitTime),
                duration: tx.duration || 0,
                amount: tx.amount || 0,
                status: 'EXITED',
                notes: 'Offline çıkış (giriş kaydı yok)' + exemptionTag,
              },
            });
          }

          // ANPR fotoğrafları (desktop lokal-first; base64 gömülü) → diske yaz + URL bağla.
          // Çıkış tx'i hem giriş hem çıkış fotoğrafını taşır (varsa); eksik olan alanı ezmez.
          await saveSyncImage(vehicleLog.id, tx.entryImageBase64, tx.plateNumber, 'entry');
          await saveSyncImage(vehicleLog.id, tx.exitImageBase64, tx.plateNumber, 'exit');

          // Ödeme kaydı oluştur (eğer yoksa)
          if (tx.amount > 0 || tx.paymentMethod === 'FREE') {
            const existingPayment = await prisma.payment.findFirst({
              where: { vehicleLogId: vehicleLog.id },
            });

            if (!existingPayment) {
              const payment = await prisma.payment.create({
                data: {
                  branchId,
                  vehicleLogId: vehicleLog.id,
                  amount: tx.amount || 0,
                  paymentMethod: tx.paymentMethod || 'FREE',
                  status: 'COMPLETED',
                  transactionId: tx.transactionId || null,
                  providerData: {
                    method: 'offline_gateway',
                    cardNumber: tx.cardNumber || null,
                    offlineCreatedAt: tx.createdAt,
                    exemptionType: tx.exemptionType || null,
                    exemptionNote: tx.exemptionNote || null,
                  },
                  paidAt: new Date(tx.exitTime),
                  description: `Offline ödeme - ${tx.plateNumber}`,
                },
              });

              // E-Arşiv/e-Fatura: ücretli offline ödeme için fatura oluştur (web'deki ödeme akışıyla AYNI).
              // createInvoiceForPayment, şube invoiceEnabled + tutar>0 + FREE-değil + zaten-fatura-var
              // kontrollerini KENDİ içinde yapar. Fire-and-forget: sync yanıtını bekletme; başarısızsa
              // 5 dk'lık retry cron'u (server.js) yeniden dener.
              if ((tx.amount || 0) > 0 && (tx.paymentMethod || 'FREE') !== 'FREE') {
                const { InvoiceService } = require('../services/invoice.service');
                InvoiceService.createInvoiceForPayment(payment.id)
                  .catch((e) => logger.error(`[Sync][Fatura] ${tx.plateNumber}: ${e.message}`));
              }
            }
          }

          created++;
        }
      } catch (txErr) {
        logger.error(`[Sync] İşlem kaydı hatası (${tx.plateNumber}): ${txErr.message}`);
        skipped++;
      }
    }

    logger.info(`[Sync] Offline senkronizasyon: ${created} oluşturuldu, ${skipped} atlandı (toplam: ${transactions.length})`);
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

// ========== ŞUBE KONFİGÜRASYONU (Desktop lokal-first cache) ==========
// Desktop master pull'da çeker: paymentEnabled giriş/çıkış davranışını belirler (kapalı → sadece bariyer),
// invoiceEnabled/vatRate fatura içindir. (x-api-key korumalı — router seviyesinde.)
router.get('/branch-config/:branchId', async (req, res, next) => {
  try {
    const branch = await prisma.branch.findUnique({
      where: { id: req.params.branchId },
      select: { paymentEnabled: true, invoiceEnabled: true, vatRate: true },
    });
    if (!branch) return res.status(404).json({ error: 'Şube bulunamadı' });
    res.json({
      paymentEnabled: branch.paymentEnabled === true,
      invoiceEnabled: branch.invoiceEnabled === true,
      vatRate: branch.vatRate ?? 20,
    });
  } catch (err) { next(err); }
});

module.exports = router;
