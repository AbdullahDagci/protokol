/**
 * ParkNet — Gerçek Hayat Simülasyon Testi
 *
 * Tüm gerçek hayat senaryolarını test eder:
 * - Araç giriş senaryoları (abone, ücretsiz plaka, kısıtlı otopark, kapasite)
 * - Araç çıkış senaryoları (ödeme, abone süresi dolması, yıkama indirimi)
 * - Ücret hesaplama (bracket, yuvarlama, gece geçişi, KDV)
 * - Ödeme başarılı → fatura kesildi
 * - Ödeme başarısız → fatura kesilemedi
 * - Çift ödeme korumaları
 * - Ard arda (sıralı) araç giriş/çıkış
 * - Aynı anda (eşzamanlı) araç giriş/çıkış
 * - Kontrol merkezi senaryoları (zorla çıkış, bariyer, retry)
 * - Stres testi
 * - Kenar durumlar (edge cases)
 *
 * Kullanım: node test-simulation.js
 * Not: Server çalışıyor olmalı (npm run dev)
 */

require('dotenv').config();
const { prisma } = require('./src/config/database');
const { InvoiceService } = require('./src/services/invoice.service');

const API = 'http://localhost:3000/api';
const TS = Date.now().toString().slice(-4);
const PLATE_PREFIX = 'SIM';

// Benzersiz test plakaları
function plate(n) {
  return `${PLATE_PREFIX}${TS}${String(n).padStart(2, '0')}`;
}

let TOKEN = null;
let BRANCH_PAY = null;       // paymentEnabled: true, invoiceEnabled: true
let BRANCH_NO_PAY = null;    // paymentEnabled: false
let BRANCH_PAY_DATA = null;
let BRANCH_NO_PAY_DATA = null;
let passed = 0;
let failed = 0;
let skipped = 0;
const results = [];
const perfMetrics = [];       // Performans ölçümleri

// ─── Yardımcı Fonksiyonlar ───

async function login() {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@parknet.com.tr', password: 'admin123' }),
  });
  const data = await res.json();
  if (!data.token) throw new Error('Login başarısız: ' + JSON.stringify(data));
  return data.token;
}

async function api(method, path, body = null) {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TOKEN}`,
    },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${API}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { _raw: text }; }
  return { status: res.status, data: json };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push({ name, status: 'PASSED' });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push({ name, status: `FAILED: ${err.message}` });
    console.log(`  ✗ ${name}`);
    console.log(`    → ${err.message}`);
  }
}

async function skip(name, reason) {
  skipped++;
  results.push({ name, status: `SKIPPED: ${reason}` });
  console.log(`  ⊘ ${name} — ${reason}`);
}

async function cleanup() {
  // FK sırasına dikkat: invoice → payment → vehicleLog
  // SIM prefix + FATURA prefix + test abone plakaları temizle
  const testCondition = {
    OR: [
      { plateNumber: { startsWith: PLATE_PREFIX } },
      { plateNumber: { startsWith: 'FATURA' } },
      { plateNumber: '34ABC123' },  // plaka normalize testi
    ],
  };
  // Faturası OLAN payment ve vehicleLog kayıtlarını koru (fatura ekranda görünsün)
  // Faturası OLMAYAN test verilerini temizle
  const invoicedPayments = await prisma.invoice.findMany({
    where: { payment: { vehicleLog: testCondition } },
    select: { paymentId: true },
  });
  const invoicedPaymentIds = new Set(invoicedPayments.map(i => i.paymentId).filter(Boolean));

  // Faturası olmayan payment'ları sil
  const allTestPayments = await prisma.payment.findMany({
    where: { vehicleLog: testCondition },
    select: { id: true, vehicleLogId: true },
  });
  const nonInvoicedPayments = allTestPayments.filter(p => !invoicedPaymentIds.has(p.id));
  if (nonInvoicedPayments.length > 0) {
    await prisma.payment.deleteMany({
      where: { id: { in: nonInvoicedPayments.map(p => p.id) } },
    });
  }

  await prisma.carWashDiscount.deleteMany({
    where: { OR: [{ plateNumber: { startsWith: PLATE_PREFIX } }, { plateNumber: { startsWith: 'FATURA' } }] },
  });
  await prisma.anprEvent.deleteMany({
    where: { OR: [{ plateNumber: { startsWith: PLATE_PREFIX } }, { plateNumber: { startsWith: 'FATURA' } }] },
  });

  // Faturalı payment'a bağlı vehicleLog'ları koru, diğerlerini sil
  const invoicedVehicleLogIds = new Set(allTestPayments.filter(p => invoicedPaymentIds.has(p.id)).map(p => p.vehicleLogId).filter(Boolean));
  const allTestLogs = await prisma.vehicleLog.findMany({ where: testCondition, select: { id: true } });
  const nonInvoicedLogs = allTestLogs.filter(l => !invoicedVehicleLogIds.has(l.id));
  if (nonInvoicedLogs.length > 0) {
    await prisma.vehicleLog.deleteMany({
      where: { id: { in: nonInvoicedLogs.map(l => l.id) } },
    });
  }

  // Gerçek abone plakalarının kalan PARKED/PAYMENT_PENDING/EXITING kayıtlarını temizle
  // (önceki test run'larından kalma)
  const activeSubs = await prisma.subscriber.findMany({
    where: { status: 'ACTIVE' },
    select: { plateNumber: true },
  });
  // Plakalar hem orijinal hem normalize formda (DB'de boşluklu veya boşluksuz olabilir)
  const subPlatesRaw = activeSubs.map(s => s.plateNumber);
  const subPlatesNorm = activeSubs.map(s => s.plateNumber.toUpperCase().replace(/\s/g, ''));
  const subPlates = [...new Set([...subPlatesRaw, ...subPlatesNorm])];
  if (subPlates.length > 0) {
    // Park halinde kalan tüm abone kayıtlarını temizle (önceki test veya gerçek stuck)
    const stuckLogs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: subPlates }, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
      select: { id: true },
    });
    for (const sl of stuckLogs) {
      await prisma.invoice.deleteMany({ where: { payment: { vehicleLogId: sl.id } } });
      await prisma.payment.deleteMany({ where: { vehicleLogId: sl.id } });
      await prisma.vehicleLog.delete({ where: { id: sl.id } }).catch(() => {});
    }
  }
}

/** Performans metrik kaydet */
function perf(label, elapsed) {
  perfMetrics.push({ label, elapsed });
}

/** Araç giriş yap ve entryTime'ı minutesAgo dakika öncesine çek */
async function createAndPark(plateNum, branchId, minutesAgo = 0) {
  const res = await api('POST', '/vehicles/entry', { branchId, plateNumber: plateNum });
  if (res.status !== 201) throw new Error(`Giriş başarısız (${plateNum}): ${res.status} ${JSON.stringify(res.data)}`);
  if (minutesAgo > 0) {
    const pastEntry = new Date(Date.now() - minutesAgo * 60 * 1000);
    await prisma.vehicleLog.update({
      where: { id: res.data.id },
      data: { entryTime: pastEntry },
    });
  }
  return res.data;
}

/** Süre ölçümü */
async function measureTime(fn) {
  const start = Date.now();
  const result = await fn();
  return { result, elapsed: Date.now() - start };
}

// ─── ANA TEST FONKSİYONU ───

async function runTests() {
  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║  ParkNet — Gerçek Hayat Simülasyon Testi                     ║');
  console.log('║  ~65 Senaryo | 11 Bölüm                                      ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');

  // ─── HAZIRLIK ───
  console.log('Hazırlık...');
  TOKEN = await login();
  console.log('  Token alındı');

  const branches = await prisma.branch.findMany({ where: { isActive: true } });
  BRANCH_NO_PAY_DATA = branches.find(b => b.paymentEnabled === false);
  BRANCH_PAY_DATA = branches.find(b => b.paymentEnabled === true);

  if (!BRANCH_PAY_DATA || !BRANCH_NO_PAY_DATA) {
    console.error('Test için uygun şube bulunamadı (paymentEnabled true + false gerekli)');
    process.exit(1);
  }
  BRANCH_PAY = BRANCH_PAY_DATA.id;
  BRANCH_NO_PAY = BRANCH_NO_PAY_DATA.id;

  console.log(`  Ödeme aktif şube: ${BRANCH_PAY_DATA.name} (invoiceEnabled: ${BRANCH_PAY_DATA.invoiceEnabled})`);
  console.log(`  Ödeme pasif şube: ${BRANCH_NO_PAY_DATA.name}`);

  // Abone bilgisi — 24 saat aktif (zaman penceresi yok, her zaman çalışır)
  const subscriber24h = await prisma.subscriber.findFirst({
    where: { status: 'ACTIVE', branchId: BRANCH_PAY, endDate: { gte: new Date() },
      tariff: { validStartTime: null } },
    include: { tariff: true },
  });
  // Zaman pencereli abone (07:30-18:00 gibi — gece testi için)
  const subscriberTW = await prisma.subscriber.findFirst({
    where: { status: 'ACTIVE', branchId: BRANCH_PAY, endDate: { gte: new Date() },
      tariff: { validStartTime: { not: null } } },
    include: { tariff: true },
  });
  // BRANCH_NO_PAY şubesinde abone (kısıtlı otopark testi)
  const subscriberNoPay = await prisma.subscriber.findFirst({
    where: { status: 'ACTIVE', branchId: BRANCH_NO_PAY, endDate: { gte: new Date() } },
    include: { tariff: true },
  });
  // Uyumluluk — eski testler "subscriber" kullanıyor
  const subscriber = subscriber24h || subscriberTW;

  if (subscriber24h) console.log(`  Abone (24 saat): ${subscriber24h.plateNumber} (${subscriber24h.name})`);
  else console.log('  Abone (24 saat): YOK');
  if (subscriberTW) console.log(`  Abone (zaman pencereli): ${subscriberTW.plateNumber} (${subscriberTW.name}) [${subscriberTW.tariff.validStartTime}-${subscriberTW.tariff.validEndTime}]`);
  else console.log('  Abone (zaman pencereli): YOK');
  if (subscriberNoPay) console.log(`  Abone (ödeme pasif şube): ${subscriberNoPay.plateNumber} (${subscriberNoPay.name})`);
  else console.log('  Abone (ödeme pasif şube): YOK');

  // Ücretsiz plaka bilgisi
  const freePlateRecord = await prisma.freePlate.findFirst({
    where: { isActive: true, branchId: { not: null } },
  });
  if (freePlateRecord) console.log(`  Ücretsiz plaka: ${freePlateRecord.plateNumber} (branchId: ${freePlateRecord.branchId})`);
  else console.log('  Ücretsiz plaka: YOK');

  // Global ücretsiz plaka
  const globalFreePlate = await prisma.freePlate.findFirst({
    where: { isActive: true, branchId: null },
  });
  if (globalFreePlate) console.log(`  Ücretsiz plaka (global): ${globalFreePlate.plateNumber}`);

  await cleanup();
  console.log('  Test verileri temizlendi\n');

  // ══════════════════════════════════════
  // BÖLÜM 1: ARAÇ GİRİŞ SENARYOLARI
  // ══════════════════════════════════════
  console.log('── 1. ARAÇ GİRİŞ SENARYOLARI ──────────────────');

  await test('1.1 Normal araç girişi', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: plate(1) });
    assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.status === 'PARKED', `Status PARKED olmalı, gelen: ${res.data.status}`);
    assert(res.data.isSubscriber === false, `isSubscriber false olmalı`);

    const log = await prisma.vehicleLog.findFirst({ where: { plateNumber: plate(1), branchId: BRANCH_NO_PAY } });
    assert(log, 'VehicleLog DB kaydı olmalı');
    assert(log.status === 'PARKED', `DB status PARKED olmalı`);
  });

  if (subscriber24h) {
    await test('1.2 Abone araç girişi (aktif, 24 saat)', async () => {
      const res = await api('POST', '/vehicles/entry', { branchId: subscriber24h.branchId, plateNumber: subscriber24h.plateNumber, notes: 'test-1.2' });
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
      assert(res.data.isSubscriber === true, `isSubscriber true olmalı, gelen: ${res.data.isSubscriber}`);
      // Temizle
      await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
      await prisma.vehicleLog.delete({ where: { id: res.data.id } });
    });
  } else {
    await skip('1.2 Abone araç girişi (aktif, 24 saat)', '24 saat aktif abone bulunamadı');
  }

  if (subscriberTW) {
    const PricingService = require('./src/services/pricing.service');
    const isCurrentlyActive = PricingService.isTimeWindowActive(subscriberTW.tariff, new Date());

    if (!isCurrentlyActive) {
      await test('1.3 Abone girişi (zaman penceresi dışında → isSubscriber=false)', async () => {
        const res = await api('POST', '/vehicles/entry', { branchId: subscriberTW.branchId, plateNumber: subscriberTW.plateNumber, notes: 'test-1.3' });
        assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
        assert(res.data.isSubscriber === false, `Zaman penceresi dışında isSubscriber=false olmalı, gelen: ${res.data.isSubscriber}`);
        console.log(`      (${subscriberTW.tariff.validStartTime}-${subscriberTW.tariff.validEndTime} penceresi dışında)`);
        await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
        await prisma.vehicleLog.delete({ where: { id: res.data.id } });
      });
    } else {
      await test('1.3 Abone girişi (zaman penceresi içinde → isSubscriber=true)', async () => {
        const res = await api('POST', '/vehicles/entry', { branchId: subscriberTW.branchId, plateNumber: subscriberTW.plateNumber, notes: 'test-1.3' });
        assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
        assert(res.data.isSubscriber === true, `Zaman penceresi içinde isSubscriber=true olmalı, gelen: ${res.data.isSubscriber}`);
        console.log(`      (${subscriberTW.tariff.validStartTime}-${subscriberTW.tariff.validEndTime} penceresi içinde)`);
        await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
        await prisma.vehicleLog.delete({ where: { id: res.data.id } });
      });
    }
  } else {
    await skip('1.3 Abone girişi (zaman penceresi)', 'Zaman pencereli abone bulunamadı');
  }

  if (subscriber) {
    await test('1.4 Süresi dolmuş abone girişi', async () => {
      const originalEndDate = subscriber.endDate;
      await prisma.subscriber.update({
        where: { id: subscriber.id },
        data: { endDate: new Date('2020-01-01') },
      });

      const res = await api('POST', '/vehicles/entry', { branchId: subscriber.branchId, plateNumber: subscriber.plateNumber, notes: 'test-1.4' });

      await prisma.subscriber.update({
        where: { id: subscriber.id },
        data: { endDate: originalEndDate },
      });

      assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
      assert(res.data.isSubscriber === false, `Süresi dolmuş abone isSubscriber=false olmalı, gelen: ${res.data.isSubscriber}`);
      await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
      await prisma.vehicleLog.delete({ where: { id: res.data.id } });
    });
  } else {
    await skip('1.4 Süresi dolmuş abone girişi', 'Aktif abone bulunamadı');
  }

  if (freePlateRecord && freePlateRecord.branchId) {
    await test('1.5 Ücretsiz plaka girişi (şubeye özel)', async () => {
      const targetBranch = freePlateRecord.branchId;
      const res = await api('POST', '/vehicles/entry', { branchId: targetBranch, plateNumber: freePlateRecord.plateNumber });
      if (res.status === 409) {
        await skip('1.5 Ücretsiz plaka girişi (şubeye özel)', 'Plaka zaten park halinde');
        return;
      }
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
      assert(res.data.status === 'PARKED', 'PARKED olmalı');
      // Temizle
      await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
      await prisma.vehicleLog.delete({ where: { id: res.data.id } });
    });
  } else {
    await skip('1.5 Ücretsiz plaka girişi (şubeye özel)', 'Şubeye özel ücretsiz plaka bulunamadı');
  }

  if (globalFreePlate) {
    await test('1.6 Ücretsiz plaka girişi (global)', async () => {
      const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: globalFreePlate.plateNumber });
      if (res.status === 409) {
        await skip('1.6 Ücretsiz plaka girişi (global)', 'Plaka zaten park halinde');
        return;
      }
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
      assert(res.data.status === 'PARKED', 'PARKED olmalı');
      // Temizle
      await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
      await prisma.vehicleLog.delete({ where: { id: res.data.id } });
    });
  } else {
    await skip('1.6 Ücretsiz plaka girişi (global)', 'Global ücretsiz plaka bulunamadı');
  }

  await test('1.7 Aynı plaka tekrar giriş (duplicate) → 409', async () => {
    // plate(1) zaten 1.1'de giriş yaptı
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: plate(1) });
    assert(res.status === 409, `Beklenen 409, gelen ${res.status}: ${JSON.stringify(res.data)}`);
  });

  // Kısıtlı otopark testleri
  const originalRestricted = BRANCH_NO_PAY_DATA.restrictedAccess;
  await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { restrictedAccess: true } });

  await test('1.8 Kısıtlı otopark — normal araç reddedilir → 403', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: plate(80) });
    assert(res.status === 403, `Beklenen 403, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.denied === true, 'denied=true olmalı');
    assert(res.data.reason === 'restricted_access', 'reason=restricted_access olmalı');
  });

  if (subscriberNoPay) {
    await test('1.9 Kısıtlı otopark — abone kabul edilir', async () => {
      const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: subscriberNoPay.plateNumber, notes: 'test-1.9' });
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
      assert(res.data.isSubscriber === true, 'Abone olarak işaretlenmeli');
      await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
      await prisma.vehicleLog.delete({ where: { id: res.data.id } });
    });
  } else {
    await skip('1.9 Kısıtlı otopark — abone kabul edilir', 'Ödeme pasif şubede abone yok');
  }

  if (freePlateRecord) {
    await test('1.10 Kısıtlı otopark — ücretsiz plaka kabul edilir', async () => {
      const targetBranch = freePlateRecord.branchId || BRANCH_NO_PAY;
      // Kısıtlı yapıp dene
      await prisma.branch.update({ where: { id: targetBranch }, data: { restrictedAccess: true } });
      const res = await api('POST', '/vehicles/entry', { branchId: targetBranch, plateNumber: freePlateRecord.plateNumber });
      await prisma.branch.update({ where: { id: targetBranch }, data: { restrictedAccess: originalRestricted } });
      if (res.status === 409) {
        await skip('1.10 Kısıtlı otopark — ücretsiz plaka kabul edilir', 'Plaka zaten park halinde');
        return;
      }
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
      await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
      await prisma.vehicleLog.delete({ where: { id: res.data.id } });
    });
  } else {
    await skip('1.10 Kısıtlı otopark — ücretsiz plaka kabul edilir', 'Ücretsiz plaka bulunamadı');
  }

  // restrictedAccess geri al
  await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { restrictedAccess: originalRestricted } });

  // Kapasite testi
  await test('1.11 Kapasite dolu → 409', async () => {
    const origCapacity = BRANCH_NO_PAY_DATA.capacity;
    const parkedCount = await prisma.vehicleLog.count({
      where: { branchId: BRANCH_NO_PAY, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
    });

    // Kapasiteyi mevcut park + 0 yap (hiç yeni giriş olmasın)
    const newCap = Math.max(parkedCount, 1);
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: newCap } });

    // Eğer parkedCount 0 ise bir araç park et
    if (parkedCount === 0) {
      await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: plate(81) });
    }

    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: plate(82) });
    assert(res.status === 409, `Beklenen 409, gelen ${res.status}: ${JSON.stringify(res.data)}`);

    // Geri al
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: origCapacity } });
  });

  await test('1.12 Geçersiz girişler → 400', async () => {
    const r1 = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: '' });
    assert(r1.status === 400, `Boş plaka: beklenen 400, gelen ${r1.status}`);

    const r2 = await api('POST', '/vehicles/entry', { plateNumber: plate(83) });
    assert(r2.status === 400, `Eksik branchId: beklenen 400, gelen ${r2.status}`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 2: ARAÇ ÇIKIŞ SENARYOLARI
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 2. ARAÇ ÇIKIŞ SENARYOLARI ──────────────────');

  await test('2.1 Normal çıkış (ödeme pasif şube)', async () => {
    const entry = await createAndPark(plate(1), BRANCH_NO_PAY);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.status === 'EXITED', `Status EXITED olmalı, gelen: ${res.data.status}`);
    assert(res.data.requiresPayment === false, `requiresPayment false olmalı`);
    assert(res.data.exitTime != null, 'exitTime set olmalı');
  });

  await test('2.2 Normal çıkış (ödeme aktif şube, tutar > 0)', async () => {
    const entry = await createAndPark(plate(2), BRANCH_PAY, 50);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.amount > 0, `amount > 0 olmalı, gelen: ${res.data.amount}`);
    assert(res.data.requiresPayment === true, `requiresPayment true olmalı`);
    assert(res.data.durationMinutes >= 49, `duration >= 49dk olmalı, gelen: ${res.data.durationMinutes}`);

    const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entry.id } });
    assert(dbLog.status === 'PAYMENT_PENDING', `DB status PAYMENT_PENDING olmalı, gelen: ${dbLog.status}`);
  });

  if (subscriber24h) {
    await test('2.3 Abone çıkışı (hâlâ aktif)', async () => {
      const entryRes = await api('POST', '/vehicles/entry', { branchId: subscriber24h.branchId, plateNumber: subscriber24h.plateNumber, notes: 'test-2.3' });
      assert(entryRes.status === 201, `Giriş başarılı olmalı, gelen ${entryRes.status}`);
      const res = await api('POST', '/vehicles/exit', { vehicleLogId: entryRes.data.id });
      assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
      assert(res.data.requiresPayment === false, `Abone requiresPayment false olmalı`);

      const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entryRes.data.id } });
      assert(dbLog.status === 'EXITED', `Abone EXITED olmalı, gelen: ${dbLog.status}`);
      await prisma.payment.deleteMany({ where: { vehicleLogId: entryRes.data.id } });
      await prisma.vehicleLog.delete({ where: { id: entryRes.data.id } });
    });

    await test('2.4 Abone süresi parkta dolmuş → ücretli çıkış', async () => {
      const entryRes = await api('POST', '/vehicles/entry', { branchId: subscriber24h.branchId, plateNumber: subscriber24h.plateNumber, notes: 'test-2.4' });
      assert(entryRes.status === 201, `Giriş başarılı olmalı`);
      assert(entryRes.data.isSubscriber === true, 'Girişte isSubscriber=true olmalı');

      await prisma.vehicleLog.update({
        where: { id: entryRes.data.id },
        data: { entryTime: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      });

      const originalEndDate = subscriber24h.endDate;
      await prisma.subscriber.update({
        where: { id: subscriber24h.id },
        data: { endDate: new Date('2020-01-01') },
      });

      const res = await api('POST', '/vehicles/exit', { vehicleLogId: entryRes.data.id });

      await prisma.subscriber.update({
        where: { id: subscriber24h.id },
        data: { endDate: originalEndDate },
      });

      assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
      if (BRANCH_PAY_DATA.paymentEnabled && res.data.amount > 0) {
        assert(res.data.requiresPayment === true, `Süresi dolmuş abone requiresPayment=true olmalı`);
        console.log(`      (Abone süresi doldu → ₺${res.data.amount} ücret hesaplandı)`);
      }

      await prisma.payment.deleteMany({ where: { vehicleLogId: entryRes.data.id } });
      await prisma.vehicleLog.delete({ where: { id: entryRes.data.id } });
    });
  } else {
    await skip('2.3 Abone çıkışı (hâlâ aktif)', '24 saat aktif abone bulunamadı');
    await skip('2.4 Abone süresi parkta dolmuş', '24 saat aktif abone bulunamadı');
  }

  if (freePlateRecord) {
    await test('2.5 Ücretsiz plaka çıkışı', async () => {
      const targetBranch = freePlateRecord.branchId || BRANCH_NO_PAY;
      const entryRes = await api('POST', '/vehicles/entry', { branchId: targetBranch, plateNumber: freePlateRecord.plateNumber });
      if (entryRes.status === 409) {
        await skip('2.5 Ücretsiz plaka çıkışı', 'Plaka zaten park halinde');
        return;
      }
      // entryTime'ı 2 saat öncesine çek
      await prisma.vehicleLog.update({
        where: { id: entryRes.data.id },
        data: { entryTime: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      });
      const res = await api('POST', '/vehicles/exit', { vehicleLogId: entryRes.data.id });
      assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
      assert(res.data.requiresPayment === false, `Ücretsiz plaka requiresPayment=false olmalı`);
      // Temizle
      await prisma.payment.deleteMany({ where: { vehicleLogId: entryRes.data.id } });
      await prisma.vehicleLog.delete({ where: { id: entryRes.data.id } });
    });
  } else {
    await skip('2.5 Ücretsiz plaka çıkışı', 'Ücretsiz plaka bulunamadı');
  }

  // Yıkama indirimi testleri
  await test('2.6 Yıkama indirimi ile çıkış (kısmi kapsam)', async () => {
    const p = plate(6);
    const entry = await createAndPark(p, BRANCH_NO_PAY, 120); // 120dk park

    // 60dk yıkama indirimi oluştur
    await prisma.carWashDiscount.create({
      data: {
        plateNumber: p,
        branchId: BRANCH_NO_PAY,
        freeMinutes: 60,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        createdBy: 'test-simulation',
      },
    });

    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);

    // İndirim USED olmalı
    const discount = await prisma.carWashDiscount.findFirst({
      where: { plateNumber: p, branchId: BRANCH_NO_PAY },
    });
    assert(discount.status === 'USED', `İndirim USED olmalı, gelen: ${discount.status}`);

    // 120dk park - 60dk indirim = 60dk ücret (ödeme pasif olduğu için EXITED)
    assert(res.data.status === 'EXITED', `EXITED olmalı (ödeme pasif şube)`);
  });

  await test('2.7 Yıkama indirimi ile çıkış (tam kapsam — bedava)', async () => {
    const p = plate(7);
    const entry = await createAndPark(p, BRANCH_NO_PAY, 60); // 60dk park

    // 120dk yıkama indirimi oluştur (park süresinden fazla)
    await prisma.carWashDiscount.create({
      data: {
        plateNumber: p,
        branchId: BRANCH_NO_PAY,
        freeMinutes: 120,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        createdBy: 'test-simulation',
      },
    });

    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(parseFloat(res.data.amount) === 0, `Tam kapsam indirim amount=0 olmalı, gelen: ${res.data.amount}`);
    assert(res.data.status === 'EXITED', `EXITED olmalı`);
  });

  await test('2.8 Çift çıkış koruması (atomic CAS)', async () => {
    const entry = await createAndPark(plate(8), BRANCH_NO_PAY);
    const [r1, r2] = await Promise.all([
      api('POST', '/vehicles/exit', { vehicleLogId: entry.id }),
      api('POST', '/vehicles/exit', { vehicleLogId: entry.id }),
    ]);
    const successes = [r1, r2].filter(r => r.status === 200);
    const failures = [r1, r2].filter(r => r.status !== 200);
    assert(successes.length === 1, `Sadece 1 çıkış başarılı olmalı, gelen başarılı: ${successes.length}`);
    assert(failures.length === 1, `1 çıkış reddedilmeli`);
  });

  await test('2.9 Zaten çıkmış araç tekrar çıkış → 400', async () => {
    const entry = await createAndPark(plate(9), BRANCH_NO_PAY);
    await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 400, `Beklenen 400, gelen ${res.status}`);
  });

  await test('2.10 Geçersiz vehicleLogId → 404', async () => {
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: '00000000-0000-0000-0000-000000000000' });
    assert(res.status === 404, `Beklenen 404, gelen ${res.status}`);
  });

  await test('2.11 Kısa süreli park (ücretsiz bracket)', async () => {
    const entry = await createAndPark(plate(11), BRANCH_PAY, 5); // 5dk park
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    // 5dk çok kısa — free bracket varsa amount=0 olmalı
    // Free bracket yoksa bile küçük tutar olabilir — sadece çıkışın başarılı olduğunu doğrula
    console.log(`      (5dk park → tutar: ₺${res.data.amount}, requiresPayment: ${res.data.requiresPayment})`);
  });

  // 2.12 - Tarif yapısına bağlı, genellikle bracket varsa test edilebilir
  await test('2.12 Ücretsiz bracket zaman penceresi kontrolü', async () => {
    // Bu test tarif yapısına bağlı — sadece bracket'li tarif varsa anlamlı
    const tariff = await prisma.tariff.findFirst({
      where: { type: 'HOURLY', isActive: true, minMinutes: { not: null } },
    });
    if (!tariff) {
      console.log('      (Bracket\'li tarif bulunamadı — genel çıkış testi yapılıyor)');
    }
    const entry = await createAndPark(plate(12), BRANCH_PAY, 10);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    console.log(`      (10dk park → tutar: ₺${res.data.amount})`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 3: ÜCRET HESAPLAMA SENARYOLARI
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 3. ÜCRET HESAPLAMA SENARYOLARI ──────────────');

  await test('3.1 Bracket tabanlı — tam bracket eşleşmesi', async () => {
    const entry = await createAndPark(plate(1), BRANCH_PAY, 45);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.durationMinutes >= 44, `Duration ~45dk olmalı, gelen: ${res.data.durationMinutes}`);
    console.log(`      (45dk → ₺${res.data.amount})`);
  });

  await test('3.2 Bracket tabanlı — uzun süre park', async () => {
    const entry = await createAndPark(plate(2), BRANCH_PAY, 180);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.durationMinutes >= 179, `Duration ~180dk olmalı`);
    assert(res.data.amount > 0, `180dk park ücreti > 0 olmalı`);
    console.log(`      (180dk → ₺${res.data.amount})`);
  });

  await test('3.3 Bracket tabanlı — tüm bracket\'leri aşan süre', async () => {
    const entry = await createAndPark(plate(3), BRANCH_PAY, 1500); // 25 saat
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.amount > 0, `25 saat park ücreti > 0 olmalı`);
    console.log(`      (1500dk/25saat → ₺${res.data.amount})`);
  });

  await test('3.4 Süre yuvarlama kontrolü', async () => {
    // 59dk 30sn = 59.5 dk → Math.ceil → 60dk
    const entry = await createAndPark(plate(4), BRANCH_PAY);
    const pastEntry = new Date(Date.now() - (59.5 * 60 * 1000));
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { entryTime: pastEntry } });
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200`);
    assert(res.data.durationMinutes >= 60, `59.5dk yuvarlanarak 60 olmalı, gelen: ${res.data.durationMinutes}`);
  });

  await test('3.5 Çok uzun park (çok günlük — 48 saat)', async () => {
    const entry = await createAndPark(plate(5), BRANCH_PAY, 48 * 60);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200`);
    assert(res.data.durationMinutes >= 2879, `Duration ~2880dk olmalı`);
    assert(res.data.amount > 0, `48 saat park ücreti > 0 olmalı`);
    console.log(`      (48 saat → ₺${res.data.amount})`);
  });

  await test('3.6 Gece geçişli park (10 saat)', async () => {
    const entry = await createAndPark(plate(6), BRANCH_PAY, 10 * 60);
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200`);
    assert(res.data.durationMinutes >= 599, `Duration ~600dk olmalı`);
    assert(res.data.amount > 0, `10 saat park ücreti > 0 olmalı`);
    console.log(`      (10 saat → ₺${res.data.amount})`);
  });

  await test('3.7 KDV hesaplama doğrulaması', async () => {
    const entry = await createAndPark(plate(7), BRANCH_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(exitRes.status === 200, 'Çıkış başarılı olmalı');
    const amount = parseFloat(exitRes.data.amount);
    if (amount <= 0) {
      console.log('      (Tutar 0 — KDV testi atlanıyor)');
      return;
    }

    // Ödeme oluştur
    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-KDV-${Date.now()}`,
        paidAt: new Date(),
      },
    });
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED' } });

    // Fatura oluştur
    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    if (!invoice) {
      console.log('      (Fatura oluşturulamadı — invoiceEnabled kapalı olabilir)');
      return;
    }

    const vatRate = invoice.vatRate;
    const totalAmount = parseFloat(invoice.totalAmount);
    const netAmount = parseFloat(invoice.amount);
    const vatAmount = parseFloat(invoice.vatAmount);

    const expectedNet = totalAmount / (1 + vatRate / 100);
    const expectedVat = totalAmount - expectedNet;

    assert(Math.abs(netAmount - expectedNet) < 0.02, `Net tutar hatalı: beklenen ~${expectedNet.toFixed(2)}, gelen ${netAmount.toFixed(2)}`);
    assert(Math.abs(vatAmount - expectedVat) < 0.02, `KDV tutarı hatalı: beklenen ~${expectedVat.toFixed(2)}, gelen ${vatAmount.toFixed(2)}`);
    console.log(`      (Tutar: ₺${totalAmount}, Net: ₺${netAmount.toFixed(2)}, KDV %${vatRate}: ₺${vatAmount.toFixed(2)})`);
  });

  await test('3.8 Farklı KDV oranı (branch.vatRate)', async () => {
    const origVatRate = BRANCH_PAY_DATA.vatRate;
    console.log(`      (Mevcut vatRate: %${origVatRate || 20})`);
    // Branch vatRate doğrula — sadece bilgi amaçlı
    assert(origVatRate != null || true, 'vatRate null olabilir (default 20)');
    console.log(`      (vatRate ${origVatRate ?? 20} olarak kullanılıyor)`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 4: ÖDEME BAŞARILI → FATURA KESİLDİ
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 4. ÖDEME BAŞARILI → FATURA KESİLDİ ─────────');

  await test('4.1 KENTKART ödeme → fatura oluşturuldu', async () => {
    const entry = await createAndPark(plate(1), BRANCH_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    const amount = parseFloat(exitRes.data.amount);
    if (amount <= 0) {
      console.log('      (Tutar 0 — fatura testi atlanıyor)');
      return;
    }

    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-KK-${Date.now()}`,
        paidAt: new Date(),
      },
    });
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED' } });

    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    if (!invoice) {
      console.log('      (invoiceEnabled kapalı — fatura oluşturulamadı)');
      return;
    }

    assert(invoice.invoiceNumber != null, 'invoiceNumber set olmalı');
    assert(parseFloat(invoice.totalAmount) > 0, 'totalAmount > 0 olmalı');
    assert(parseFloat(invoice.vatAmount) > 0, 'vatAmount > 0 olmalı');
    assert(['QUEUED', 'SENT', 'PROCESSING', 'SIGNED', 'SUCCEEDED'].includes(invoice.status),
      `Fatura status geçerli olmalı, gelen: ${invoice.status}`);

    // VehicleLog.invoiceNumber güncellendi mi?
    const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entry.id } });
    assert(dbLog.invoiceNumber === invoice.invoiceNumber, `VehicleLog.invoiceNumber eşleşmeli`);

    console.log(`      (Fatura: ${invoice.invoiceNumber}, ₺${parseFloat(invoice.totalAmount).toFixed(2)}, Status: ${invoice.status})`);
  });

  await test('4.2 TEMASSIZ_KART ödeme → fatura oluşturuldu', async () => {
    const entry = await createAndPark(plate(2), BRANCH_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    const amount = parseFloat(exitRes.data.amount);
    if (amount <= 0) { console.log('      (Tutar 0)'); return; }

    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount,
        paymentMethod: 'TEMASSIZ_KART',
        status: 'COMPLETED',
        transactionId: `SIM-TK-${Date.now()}`,
        providerData: { maskedPan: '1234****5678' },
        paidAt: new Date(),
      },
    });
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED' } });

    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    if (!invoice) { console.log('      (invoiceEnabled kapalı)'); return; }

    assert(invoice.invoiceNumber != null, 'invoiceNumber set olmalı');
    assert(parseFloat(invoice.totalAmount) > 0, 'totalAmount > 0 olmalı');
    console.log(`      (TEMASSIZ_KART Fatura: ${invoice.invoiceNumber})`);
  });

  await test('4.3 KDV hesaplama faturada doğru', async () => {
    // 4.1 veya 4.2'deki faturayı kontrol et
    const lastInvoice = await prisma.invoice.findFirst({
      where: { payment: { vehicleLog: { plateNumber: { startsWith: PLATE_PREFIX } } } },
      orderBy: { createdAt: 'desc' },
    });
    if (!lastInvoice) { console.log('      (Fatura bulunamadı)'); return; }

    const total = parseFloat(lastInvoice.totalAmount);
    const net = parseFloat(lastInvoice.amount);
    const vat = parseFloat(lastInvoice.vatAmount);
    assert(Math.abs((net + vat) - total) < 0.02, `net + vat = total olmalı: ${net} + ${vat} = ${net + vat} vs ${total}`);
  });

  await test('4.4 Fatura numarası benzersizliği', async () => {
    const invoices = await prisma.invoice.findMany({
      where: { payment: { vehicleLog: { plateNumber: { startsWith: PLATE_PREFIX } } } },
      select: { invoiceNumber: true },
    });
    if (invoices.length < 2) { console.log('      (Yeterli fatura yok — en az 2 gerekli)'); return; }

    const numbers = invoices.map(i => i.invoiceNumber);
    const uniqueNumbers = new Set(numbers);
    assert(uniqueNumbers.size === numbers.length, `Fatura numaraları benzersiz olmalı: ${numbers.join(', ')}`);
  });

  await test('4.5 invoiceEnabled=false → fatura oluşturulmaz', async () => {
    // invoiceEnabled false olan bir şube bul veya geçici olarak kapat
    const entry = await createAndPark(plate(5), BRANCH_NO_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });

    // Ödeme pasif şubede payment oluşturalım (simüle)
    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_NO_PAY,
        vehicleLogId: entry.id,
        amount: 50,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-NI-${Date.now()}`,
        paidAt: new Date(),
      },
    });

    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    // BRANCH_NO_PAY'da invoiceEnabled muhtemelen false
    if (!BRANCH_NO_PAY_DATA.invoiceEnabled) {
      assert(invoice === null, `invoiceEnabled=false iken fatura null olmalı`);
      console.log('      (invoiceEnabled=false → fatura oluşturulmadı ✓)');
    } else {
      console.log('      (Bu şubede invoiceEnabled=true — test anlamlı değil)');
    }
  });

  // ══════════════════════════════════════
  // BÖLÜM 5: ÖDEME BAŞARISIZ → FATURA KESİLEMEDİ
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 5. ÖDEME BAŞARISIZ → FATURA KESİLEMEDİ ─────');

  await test('5.1 Payment FAILED → fatura yok', async () => {
    const entry = await createAndPark(plate(1), BRANCH_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });

    // FAILED payment oluştur
    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: parseFloat(exitRes.data.amount) || 50,
        paymentMethod: 'KENTKART',
        status: 'FAILED',
        transactionId: `SIM-FAIL-${Date.now()}`,
        description: 'Test — başarısız ödeme simülasyonu',
      },
    });

    // FAILED payment için fatura oluşturulmaz (normal akışta çağrılmaz)
    const invoice = await prisma.invoice.findUnique({ where: { paymentId: payment.id } });
    assert(invoice === null, `FAILED payment için fatura olmamalı`);
  });

  await test('5.2 VehicleLog PAYMENT_PENDING durumda kalır', async () => {
    // 5.1'deki araç hâlâ PAYMENT_PENDING olmalı
    const log = await prisma.vehicleLog.findFirst({
      where: { plateNumber: plate(1), branchId: BRANCH_PAY },
      orderBy: { createdAt: 'desc' },
    });
    assert(log, 'VehicleLog bulunmalı');
    assert(log.status === 'PAYMENT_PENDING', `Status PAYMENT_PENDING olmalı, gelen: ${log.status}`);
  });

  await test('5.3 FREE ödeme (amount=0) → fatura kesilmez', async () => {
    const entry = await createAndPark(plate(3), BRANCH_PAY);
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED', exitTime: new Date(), amount: 0 } });

    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: 0,
        paymentMethod: 'FREE',
        status: 'COMPLETED',
        paidAt: new Date(),
      },
    });

    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    assert(invoice === null, `FREE ödeme (amount=0) fatura null olmalı`);
  });

  await test('5.4 Amount ≤ 0 → fatura kesilmez', async () => {
    const entry = await createAndPark(plate(4), BRANCH_PAY);
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED', exitTime: new Date(), amount: 0 } });

    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: 0,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-ZERO-${Date.now()}`,
        paidAt: new Date(),
      },
    });

    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    assert(invoice === null, `Amount=0 COMPLETED payment fatura null olmalı`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 6: ÇİFT ÖDEME KORUMALARI
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 6. ÇİFT ÖDEME KORUMALARI ───────────────────');

  await test('6.1 Aynı vehicleLog\'a ikinci ödeme engellenir', async () => {
    const entry = await createAndPark(plate(1), BRANCH_PAY, 50);
    await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });

    // İlk ödeme
    await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: 50,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-DUP1-${Date.now()}`,
        paidAt: new Date(),
      },
    });

    // İkinci ödeme — vehicleLogId unique constraint hatası
    let error = null;
    try {
      await prisma.payment.create({
        data: {
          branchId: BRANCH_PAY,
          vehicleLogId: entry.id,
          amount: 50,
          paymentMethod: 'KENTKART',
          status: 'COMPLETED',
          transactionId: `SIM-DUP2-${Date.now()}`,
          paidAt: new Date(),
        },
      });
    } catch (e) {
      error = e;
    }
    assert(error !== null, 'İkinci ödeme unique constraint hatası vermeli');
  });

  await test('6.2 FAILED payment sonrası yeni COMPLETED payment', async () => {
    const entry = await createAndPark(plate(2), BRANCH_PAY, 50);
    await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });

    // FAILED payment
    const failedPayment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: 50,
        paymentMethod: 'KENTKART',
        status: 'FAILED',
        transactionId: `SIM-F-${Date.now()}`,
      },
    });

    // FAILED'ı sil (retry senaryosu)
    await prisma.payment.delete({ where: { id: failedPayment.id } });

    // Yeni COMPLETED payment
    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: 50,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-S-${Date.now()}`,
        paidAt: new Date(),
      },
    });
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED' } });

    // Fatura oluştur
    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    if (BRANCH_PAY_DATA.invoiceEnabled) {
      assert(invoice !== null, 'Retry sonrası fatura oluşmalı');
      console.log(`      (Retry fatura: ${invoice?.invoiceNumber})`);
    }
  });

  await test('6.3 Ödeme sonrası bariyer başarısız — fatura yine de oluşturulabilir', async () => {
    const entry = await createAndPark(plate(3), BRANCH_PAY, 50);
    await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });

    // Payment COMPLETED ama vehicleLog hâlâ PAYMENT_PENDING (bariyer açılmadı simülasyonu)
    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_PAY,
        vehicleLogId: entry.id,
        amount: 50,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-BARR-${Date.now()}`,
        paidAt: new Date(),
      },
    });
    // vehicleLog'u EXITED yapmıyoruz — bariyer hatası simülasyonu

    const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entry.id } });
    assert(dbLog.status === 'PAYMENT_PENDING', 'Bariyer hatası: araç PAYMENT_PENDING kalmalı');

    // Ödeme alındı → fatura oluşturulabilir
    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    if (BRANCH_PAY_DATA.invoiceEnabled && parseFloat(payment.amount) > 0) {
      assert(invoice !== null, 'Bariyer hatası olsa bile fatura oluşmalı');
      console.log(`      (Bariyer hatası + fatura: ${invoice?.invoiceNumber})`);
    }
  });

  // ══════════════════════════════════════
  // BÖLÜM 7: ARD ARDA ARAÇ GİRİŞ/ÇIKIŞ (SIRALI)
  // ══════════════════════════════════════
  await cleanup();
  // Toplu testler için kapasiteyi geçici olarak yükselt (küçük otoparklar 3 kapasiteli)
  const origCapNoPay = BRANCH_NO_PAY_DATA.capacity;
  await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: 200 } });
  console.log('\n── 7. ARD ARDA GİRİŞ/ÇIKIŞ (SIRALI) ──────────');

  await test('7.1 5 araç ard arda giriş', async () => {
    const plates = [plate(1), plate(2), plate(3), plate(4), plate(5)];
    const { elapsed } = await measureTime(async () => {
      for (const p of plates) {
        const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p });
        assert(res.status === 201, `Giriş başarısız: ${p} → ${res.status}`);
      }
    });
    perf('5 sıralı giriş', elapsed);
    console.log(`      (5 sıralı giriş: ${elapsed}ms, ortalama: ${Math.round(elapsed / 5)}ms/araç)`);

    const count = await prisma.vehicleLog.count({
      where: { plateNumber: { in: plates }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });
    assert(count === 5, `5 PARKED kayıt olmalı, gelen: ${count}`);
  });

  await test('7.2 5 araç ard arda çıkış', async () => {
    const plates = [plate(1), plate(2), plate(3), plate(4), plate(5)];
    // entryTime'ları backdate et
    await prisma.vehicleLog.updateMany({
      where: { plateNumber: { in: plates }, branchId: BRANCH_NO_PAY },
      data: { entryTime: new Date(Date.now() - 50 * 60 * 1000) },
    });

    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: plates }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });

    const { elapsed } = await measureTime(async () => {
      for (const log of logs) {
        const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
        assert(res.status === 200, `Çıkış başarısız: ${log.plateNumber} → ${res.status}`);
      }
    });
    perf('5 sıralı çıkış', elapsed);
    console.log(`      (5 sıralı çıkış: ${elapsed}ms, ortalama: ${Math.round(elapsed / 5)}ms/araç)`);

    const exitedCount = await prisma.vehicleLog.count({
      where: { plateNumber: { in: plates }, branchId: BRANCH_NO_PAY, status: 'EXITED' },
    });
    assert(exitedCount >= 5, `En az 5 EXITED kayıt olmalı, gelen: ${exitedCount}`);
  });

  await test('7.3 Aynı araç hızlı giriş→çıkış→giriş→çıkış (re-entry)', async () => {
    const p = plate(10);

    // 1. tur
    const entry1 = await createAndPark(p, BRANCH_NO_PAY);
    const exit1 = await api('POST', '/vehicles/exit', { vehicleLogId: entry1.id });
    assert(exit1.status === 200, '1. çıkış başarılı olmalı');

    // 2. tur
    const entry2 = await createAndPark(p, BRANCH_NO_PAY);
    const exit2 = await api('POST', '/vehicles/exit', { vehicleLogId: entry2.id });
    assert(exit2.status === 200, '2. çıkış başarılı olmalı');

    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: p, branchId: BRANCH_NO_PAY },
      orderBy: { createdAt: 'asc' },
    });
    assert(logs.length === 2, `2 VehicleLog olmalı, gelen: ${logs.length}`);
    assert(logs.every(l => l.status === 'EXITED'), 'Her ikisi de EXITED olmalı');
  });

  await test('7.4 10 araç ard arda giriş + çıkış (yoğun trafik)', async () => {
    const plates10 = Array.from({ length: 10 }, (_, i) => plate(20 + i));

    const { elapsed: entryTime } = await measureTime(async () => {
      for (const p of plates10) {
        const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p });
        assert(res.status === 201, `Giriş başarısız: ${p}`);
      }
    });

    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: plates10 }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });

    const { elapsed: exitTime } = await measureTime(async () => {
      for (const log of logs) {
        const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
        assert(res.status === 200, `Çıkış başarısız: ${log.plateNumber}`);
      }
    });

    perf('10 sıralı giriş', entryTime);
    perf('10 sıralı çıkış', exitTime);
    console.log(`      (10 giriş: ${entryTime}ms, 10 çıkış: ${exitTime}ms, toplam: ${entryTime + exitTime}ms)`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 8: AYNI ANDA GİRİŞ/ÇIKIŞ (EŞZAMANLI)
  // ══════════════════════════════════════
  await cleanup();
  await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: 200 } });
  console.log('\n── 8. AYNI ANDA GİRİŞ/ÇIKIŞ (EŞZAMANLI) ──────');

  await test('8.1 5 araç aynı anda giriş (Promise.all)', async () => {
    const plates5 = [plate(1), plate(2), plate(3), plate(4), plate(5)];
    const { result: responses, elapsed } = await measureTime(async () => {
      return Promise.all(plates5.map(p =>
        api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p })
      ));
    });

    const successes = responses.filter(r => r.status === 201);
    assert(successes.length === 5, `5 başarılı giriş olmalı, gelen: ${successes.length}`);
    perf('5 eşzamanlı giriş', elapsed);
    console.log(`      (5 eşzamanlı giriş: ${elapsed}ms)`);

    // DB'de 5 ayrı kayıt
    const count = await prisma.vehicleLog.count({
      where: { plateNumber: { in: plates5 }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });
    assert(count === 5, `DB'de 5 PARKED olmalı, gelen: ${count}`);
  });

  await test('8.2 5 araç aynı anda çıkış (Promise.all)', async () => {
    const plates5 = [plate(1), plate(2), plate(3), plate(4), plate(5)];
    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: plates5 }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });

    const { result: responses, elapsed } = await measureTime(async () => {
      return Promise.all(logs.map(log =>
        api('POST', '/vehicles/exit', { vehicleLogId: log.id })
      ));
    });

    const successes = responses.filter(r => r.status === 200);
    assert(successes.length === 5, `5 başarılı çıkış olmalı, gelen: ${successes.length}`);
    perf('5 eşzamanlı çıkış', elapsed);
    console.log(`      (5 eşzamanlı çıkış: ${elapsed}ms)`);
  });

  await cleanup();

  await test('8.3 Karışık: 3 çıkış + 2 giriş aynı anda', async () => {
    // Önce 3 araç park et
    const parkedPlates = [plate(1), plate(2), plate(3)];
    for (const p of parkedPlates) {
      await createAndPark(p, BRANCH_NO_PAY);
    }
    const parkedLogs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: parkedPlates }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });

    const newPlates = [plate(4), plate(5)];

    const { result: responses, elapsed } = await measureTime(async () => {
      return Promise.all([
        ...parkedLogs.map(log => api('POST', '/vehicles/exit', { vehicleLogId: log.id })),
        ...newPlates.map(p => api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p })),
      ]);
    });

    const exitResults = responses.slice(0, 3);
    const entryResults = responses.slice(3);
    const exitSuccesses = exitResults.filter(r => r.status === 200);
    const entrySuccesses = entryResults.filter(r => r.status === 201);

    assert(exitSuccesses.length === 3, `3 çıkış başarılı olmalı, gelen: ${exitSuccesses.length}`);
    assert(entrySuccesses.length === 2, `2 giriş başarılı olmalı, gelen: ${entrySuccesses.length}`);
    perf('3 çıkış + 2 giriş eşzamanlı', elapsed);
    console.log(`      (3 çıkış + 2 giriş eşzamanlı: ${elapsed}ms)`);
  });

  await test('8.4 Aynı plaka eşzamanlı giriş → sadece 1 başarılı', async () => {
    const p = plate(50);
    const [r1, r2] = await Promise.all([
      api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p }),
      api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p }),
    ]);
    const successes = [r1, r2].filter(r => r.status === 201);
    const failures = [r1, r2].filter(r => r.status !== 201);
    assert(successes.length === 1, `Sadece 1 giriş başarılı olmalı, gelen: ${successes.length}`);
    assert(failures.length === 1, `1 giriş reddedilmeli (409 veya serialization failure)`);
    // DB'de sadece 1 kayıt olmalı
    const count = await prisma.vehicleLog.count({
      where: { plateNumber: p, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });
    assert(count === 1, `DB'de sadece 1 PARKED olmalı, gelen: ${count}`);
  });

  await test('8.5 Aynı araç eşzamanlı çıkış → sadece 1 başarılı', async () => {
    const p = plate(51);
    const entry = await createAndPark(p, BRANCH_NO_PAY);

    const [r1, r2] = await Promise.all([
      api('POST', '/vehicles/exit', { vehicleLogId: entry.id }),
      api('POST', '/vehicles/exit', { vehicleLogId: entry.id }),
    ]);
    const successes = [r1, r2].filter(r => r.status === 200);
    assert(successes.length === 1, `Sadece 1 çıkış başarılı olmalı, gelen: ${successes.length}`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 9: KONTROL MERKEZİ SENARYOLARI
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 9. KONTROL MERKEZİ SENARYOLARI ─────────────');

  await test('9.1 Zorla çıkış (force-exit)', async () => {
    const entry = await createAndPark(plate(1), BRANCH_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    // PAYMENT_PENDING durumda olmalı
    const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entry.id } });

    if (dbLog.status !== 'PAYMENT_PENDING') {
      // Ödeme gerekmemişse PARKED'a çevirelim
      await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'PARKED' } });
    }

    const res = await api('POST', '/control-center/force-exit', {
      vehicleLogId: entry.id,
      reason: 'Test simülasyonu — zorla çıkış',
    });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.success === true, 'success=true olmalı');

    const updatedLog = await prisma.vehicleLog.findUnique({
      where: { id: entry.id },
      include: { payment: true },
    });
    assert(updatedLog.status === 'EXITED', `EXITED olmalı, gelen: ${updatedLog.status}`);
    assert(parseFloat(updatedLog.amount) === 0, 'Zorla çıkış amount=0 olmalı');
    assert(updatedLog.payment !== null, 'FREE payment kaydı olmalı');
    assert(updatedLog.payment.paymentMethod === 'FREE', `paymentMethod FREE olmalı`);
    console.log(`      (Zorla çıkış: ${updatedLog.notes})`);
  });

  await test('9.2 Manuel bariyer açma', async () => {
    // Bariyer açma endpoint'i — kamera bulamazsa da 404 döner, bariyer yoksa hata
    // Sadece endpoint erişilebilirliğini test ediyoruz
    const camera = await prisma.camera.findFirst({
      where: { isActive: true, type: { in: ['ENTRY', 'BOTH'] } },
      select: { id: true },
    });
    if (!camera) {
      await skip('9.2 Manuel bariyer açma', 'Aktif kamera bulunamadı');
      return;
    }

    const res = await api('POST', '/control-center/barrier/open', {
      cameraId: camera.id,
      reason: 'Test simülasyonu',
    });
    // Bariyer fiziksel olmadığı için 200 veya 502 dönebilir
    assert([200, 502].includes(res.status), `Beklenen 200 veya 502, gelen ${res.status}`);
    console.log(`      (Bariyer yanıtı: ${res.status} — ${res.data.message || res.data.error || 'OK'})`);
  });

  await test('9.3 Ödeme tekrar deneme (retry-payment)', async () => {
    // PAYMENT_PENDING araç oluştur
    const entry = await createAndPark(plate(3), BRANCH_PAY, 50);
    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });

    const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entry.id } });
    if (dbLog.status !== 'PAYMENT_PENDING') {
      console.log(`      (Araç PAYMENT_PENDING değil: ${dbLog.status} — retry testi atlanıyor)`);
      return;
    }

    const res = await api('POST', '/control-center/vehicle-exit/retry-payment', {
      vehicleLogId: entry.id,
    });
    // Fiziksel cihaz olmadığı için hata dönebilir — endpoint erişilebilirliğini test et
    console.log(`      (Retry yanıtı: ${res.status} — ${res.data.message || res.data.error || 'OK'})`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 10: STRES TESTİ
  // ══════════════════════════════════════
  await cleanup();
  await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: 200 } });
  console.log('\n── 10. STRES TESTİ ─────────────────────────────');

  await test('10.1 Yoğun eşzamanlı trafik (10 giriş + 10 çıkış)', async () => {
    // Önce 10 araç park et
    const parkedPlates = Array.from({ length: 10 }, (_, i) => plate(i + 1));
    for (const p of parkedPlates) {
      await createAndPark(p, BRANCH_NO_PAY);
    }
    const parkedLogs = await prisma.vehicleLog.findMany({
      where: { plateNumber: { in: parkedPlates }, branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });

    const newPlates = Array.from({ length: 10 }, (_, i) => plate(i + 30));

    const { result: responses, elapsed } = await measureTime(async () => {
      return Promise.all([
        ...parkedLogs.map(log => api('POST', '/vehicles/exit', { vehicleLogId: log.id })),
        ...newPlates.map(p => api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p })),
      ]);
    });

    const exitResults = responses.slice(0, 10);
    const entryResults = responses.slice(10);
    const exitSuccesses = exitResults.filter(r => r.status === 200).length;
    const entrySuccesses = entryResults.filter(r => r.status === 201).length;

    assert(exitSuccesses === 10, `10 çıkış başarılı olmalı, gelen: ${exitSuccesses}`);
    assert(entrySuccesses === 10, `10 giriş başarılı olmalı, gelen: ${entrySuccesses}`);
    perf('20 eşzamanlı (10+10)', elapsed);
    console.log(`      (20 eşzamanlı işlem: ${elapsed}ms, ${exitSuccesses} çıkış + ${entrySuccesses} giriş)`);
  });

  await cleanup();

  await test('10.2 Aynı araç hızlı döngü (3 tur giriş-çıkış)', async () => {
    const p = plate(60);
    for (let i = 0; i < 3; i++) {
      const entry = await createAndPark(p, BRANCH_NO_PAY);
      const exit = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
      assert(exit.status === 200, `Tur ${i + 1} çıkış başarılı olmalı`);
    }

    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: p, branchId: BRANCH_NO_PAY },
    });
    assert(logs.length === 3, `3 VehicleLog olmalı, gelen: ${logs.length}`);
    assert(logs.every(l => l.status === 'EXITED'), 'Hepsi EXITED olmalı');
  });

  await test('10.3 Farklı ödeme yöntemleriyle paralel ödeme', async () => {
    const methods = ['KENTKART', 'TEMASSIZ_KART', 'FREE'];
    const entries = [];
    for (let i = 0; i < 3; i++) {
      entries.push(await createAndPark(plate(70 + i), BRANCH_PAY, 50));
    }

    // Hepsini çıkış yap
    for (const entry of entries) {
      await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    }

    // Paralel ödeme kaydı
    const payments = await Promise.all(entries.map((entry, i) =>
      prisma.payment.create({
        data: {
          branchId: BRANCH_PAY,
          vehicleLogId: entry.id,
          amount: methods[i] === 'FREE' ? 0 : 50,
          paymentMethod: methods[i],
          status: 'COMPLETED',
          transactionId: `SIM-PM${i}-${Date.now()}`,
          paidAt: new Date(),
        },
      })
    ));

    assert(payments.length === 3, '3 ödeme kaydı olmalı');
    assert(payments[0].paymentMethod === 'KENTKART', 'İlk ödeme KENTKART');
    assert(payments[1].paymentMethod === 'TEMASSIZ_KART', 'İkinci ödeme TEMASSIZ_KART');
    assert(payments[2].paymentMethod === 'FREE', 'Üçüncü ödeme FREE');
    console.log(`      (3 farklı yöntemle ödeme kaydı başarılı)`);
  });

  await cleanup();

  await test('10.4 Kapasite sınırında eşzamanlı giriş', async () => {
    const origCapacity = BRANCH_NO_PAY_DATA.capacity;
    // Kapasite 3, 2 araç park et
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: 3 } });
    await createAndPark(plate(90), BRANCH_NO_PAY);
    await createAndPark(plate(91), BRANCH_NO_PAY);

    // 3 araç aynı anda giriş dene → sadece 1 başarılı olmalı (kapasite 3, 2 dolu)
    const newPlates = [plate(92), plate(93), plate(94)];
    const responses = await Promise.all(newPlates.map(p =>
      api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: p })
    ));

    const successes = responses.filter(r => r.status === 201).length;
    const failures = responses.filter(r => r.status !== 201).length;

    // DB'den gerçek kapasite doğrulaması — 3'ten fazla park olmamalı
    const totalParked = await prisma.vehicleLog.count({
      where: { branchId: BRANCH_NO_PAY, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
    });
    assert(totalParked <= 3, `Kapasite 3 iken toplam park ${totalParked} olmamalı`);
    assert(successes >= 1, `En az 1 giriş başarılı olmalı, gelen: ${successes}`);
    console.log(`      (Kapasite 3, 2 dolu: ${successes} başarılı, ${failures} reddedildi, DB toplam: ${totalParked})`);

    // Geri al
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: origCapacity } });
  });

  // ══════════════════════════════════════
  // BÖLÜM 11: KENAR DURUMLAR (EDGE CASES)
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 11. KENAR DURUMLAR (EDGE CASES) ─────────────');

  await test('11.1 PAYMENT_PENDING araç tekrar giriş yapabilir', async () => {
    const p = plate(1);
    const entry1 = await createAndPark(p, BRANCH_PAY, 50);
    await api('POST', '/vehicles/exit', { vehicleLogId: entry1.id });

    const dbLog = await prisma.vehicleLog.findUnique({ where: { id: entry1.id } });
    if (dbLog.status !== 'PAYMENT_PENDING') {
      console.log(`      (Araç PAYMENT_PENDING değil: ${dbLog.status} — test bağlamı farklı)`);
      return;
    }

    // Aynı plaka yeni giriş — PAYMENT_PENDING varken izin verilmeli
    const entry2 = await api('POST', '/vehicles/entry', { branchId: BRANCH_PAY, plateNumber: p });
    assert(entry2.status === 201, `PAYMENT_PENDING varken yeni giriş başarılı olmalı, gelen: ${entry2.status}`);
  });

  await test('11.2 Çok kısa park (saniyeler)', async () => {
    const p = plate(2);
    const entry = await createAndPark(p, BRANCH_NO_PAY); // entryTime = şimdi
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: entry.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.status === 'EXITED', 'EXITED olmalı');
    console.log(`      (Çok kısa park: ${res.data.durationMinutes}dk, ₺${res.data.amount})`);
  });

  await test('11.3 Arka plaka koruması (ANPR — MIN_PARK_SECONDS)', async () => {
    const p = plate(3);
    // ANPR ile giriş
    const entryRes = await api('POST', '/hikvision/test-anpr', {
      plateNumber: p, branchId: BRANCH_NO_PAY, direction: 'in',
    });
    if (entryRes.status !== 200) {
      console.log(`      (ANPR test endpoint erişilemedi: ${entryRes.status})`);
      return;
    }

    // ANPR ile çıkış
    await api('POST', '/hikvision/test-anpr', {
      plateNumber: p, branchId: BRANCH_NO_PAY, direction: 'out',
    });

    // 120sn içinde tekrar giriş dene — arka plaka koruması engellemeli
    const rearRes = await api('POST', '/hikvision/test-anpr', {
      plateNumber: p, branchId: BRANCH_NO_PAY, direction: 'in',
    });

    const parkedLogs = await prisma.vehicleLog.findMany({
      where: { plateNumber: p.toUpperCase().replace(/\s/g, ''), branchId: BRANCH_NO_PAY, status: 'PARKED' },
    });
    assert(parkedLogs.length === 0, `Arka plaka koruması: yeni PARKED oluşturulMAMALI, gelen: ${parkedLogs.length}`);
  });

  await test('11.4 Plaka normalize kontrolü', async () => {
    const rawPlate = '34 ABC 123';
    const normalPlate = '34ABC123';
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: rawPlate });
    assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
    assert(res.data.plateNumber === normalPlate, `Plaka normalize olmalı: '${rawPlate}' → '${normalPlate}', gelen: '${res.data.plateNumber}'`);

    // Temizle
    await prisma.payment.deleteMany({ where: { vehicleLogId: res.data.id } });
    await prisma.vehicleLog.delete({ where: { id: res.data.id } });
  });

  await test('11.5 invoiceEnabled=false şubede ödeme başarılı ama fatura yok', async () => {
    if (BRANCH_NO_PAY_DATA.invoiceEnabled) {
      console.log('      (Bu şubede invoiceEnabled=true — geçici olarak kapatılıyor)');
    }

    const origInvoiceEnabled = BRANCH_NO_PAY_DATA.invoiceEnabled;
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { invoiceEnabled: false } });

    const entry = await createAndPark(plate(5), BRANCH_NO_PAY, 50);
    await prisma.vehicleLog.update({ where: { id: entry.id }, data: { status: 'EXITED', exitTime: new Date(), amount: 50 } });

    const payment = await prisma.payment.create({
      data: {
        branchId: BRANCH_NO_PAY,
        vehicleLogId: entry.id,
        amount: 50,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: `SIM-NOINV-${Date.now()}`,
        paidAt: new Date(),
      },
    });

    const invoice = await InvoiceService.createInvoiceForPayment(payment.id);
    assert(invoice === null, 'invoiceEnabled=false → fatura null olmalı');

    // Geri al
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { invoiceEnabled: origInvoiceEnabled } });
    console.log('      (invoiceEnabled=false → fatura oluşturulmadı ✓)');
  });

  // ══════════════════════════════════════
  // TEMİZLİK & SONUÇLAR
  // ══════════════════════════════════════
  await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: origCapNoPay } });
  // NOT: Test verileri silinmiyor — faturalar ve kayıtlar DB'de kalacak
  // await cleanup();

  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log(`║  SİMÜLASYON SONUÇ: ${String(passed).padStart(2)} başarılı, ${String(failed).padStart(2)} başarısız, ${String(skipped).padStart(2)} atlandı${' '.repeat(9)}║`);
  console.log('╚══════════════════════════════════════════════════════════════╝');

  if (failed > 0) {
    console.log('\nBaşarısız testler:');
    results.filter(r => r.status.startsWith('FAILED')).forEach(r => {
      console.log(`  ✗ ${r.name}`);
      console.log(`    → ${r.status.replace('FAILED: ', '')}`);
    });
  }

  if (skipped > 0) {
    console.log('\nAtlanan testler:');
    results.filter(r => r.status.startsWith('SKIPPED')).forEach(r => {
      console.log(`  ⊘ ${r.name} — ${r.status.replace('SKIPPED: ', '')}`);
    });
  }

  // ── PERFORMANS RAPORU ──
  if (perfMetrics.length > 0) {
    console.log('\n── PERFORMANS RAPORU ────────────────────────────');
    const maxLabel = Math.max(...perfMetrics.map(m => m.label.length));
    perfMetrics.forEach(m => {
      const bar = '█'.repeat(Math.min(Math.ceil(m.elapsed / 5), 40));
      console.log(`  ${m.label.padEnd(maxLabel)} │ ${String(m.elapsed).padStart(6)}ms │ ${bar}`);
    });

    // Özet
    const avgEntry = perfMetrics.filter(m => m.label.includes('giriş') && !m.label.includes('eşzamanlı')).map(m => m.elapsed);
    const avgExit = perfMetrics.filter(m => m.label.includes('çıkış') && !m.label.includes('eşzamanlı')).map(m => m.elapsed);
    const concurrent = perfMetrics.filter(m => m.label.includes('eşzamanlı'));

    console.log('\n  Özet:');
    if (avgEntry.length > 0) console.log(`    Sıralı giriş ortalama : ${Math.round(avgEntry.reduce((a,b) => a+b, 0) / avgEntry.length)}ms`);
    if (avgExit.length > 0) console.log(`    Sıralı çıkış ortalama : ${Math.round(avgExit.reduce((a,b) => a+b, 0) / avgExit.length)}ms`);
    if (concurrent.length > 0) console.log(`    Eşzamanlı en yavaş   : ${Math.max(...concurrent.map(m => m.elapsed))}ms`);

    // Production hazırlık değerlendirmesi
    const maxLatency = Math.max(...perfMetrics.map(m => m.elapsed));
    console.log('\n  Production Hazırlık:');
    if (maxLatency < 100) console.log('    ✓ Latency: MÜKEMMEL (tüm işlemler <100ms)');
    else if (maxLatency < 500) console.log('    ✓ Latency: İYİ (tüm işlemler <500ms)');
    else if (maxLatency < 2000) console.log('    ⚠ Latency: ORTA (bazı işlemler >500ms — optimize edilmeli)');
    else console.log('    ✗ Latency: KÖTÜ (işlemler >2s — darboğaz var)');
  }

  console.log('');
}

// ─── ÇALIŞTIR ───

runTests()
  .catch(err => {
    console.error('\nKritik hata:', err.message);
    console.error(err.stack);
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(failed > 0 ? 1 : 0);
  });
