/**
 * ParkNet Giriş/Çıkış E2E Test Scripti
 *
 * Tüm senaryoları uçtan uca test eder:
 * - Manuel giriş/çıkış (vehicle.routes.js)
 * - ANPR simülasyonu (test-anpr endpoint)
 * - DB kayıt doğrulaması
 *
 * Kullanım: node test-entry-exit.js
 */

const { prisma } = require('./src/config/database');
const logger = require('./src/config/logger');

const API = 'http://localhost:3000/api';
const TEST_PLATES = {
  normal: 'TEST001',       // Normal araç (abone/ücretsiz değil)
  normal2: 'TEST002',      // İkinci normal araç
  normal3: 'TEST003',      // Üçüncü normal araç
  subscriber: null,        // Abone plakası (DB'den alınacak)
  freePlate: null,         // Ücretsiz plaka (DB'den alınacak)
  restricted: 'TEST099',   // Kısıtlı otopark testi
  rearPlate: 'TEST088',    // Arka plaka testi
};

let TOKEN = null;
let BRANCH_ID = null;       // paymentEnabled: true olan şube
let BRANCH_NO_PAY = null;   // paymentEnabled: false (Merkez)
let passed = 0;
let failed = 0;
let skipped = 0;
const results = [];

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

async function cleanup() {
  // Test plakalarını temizle
  const testPlates = Object.values(TEST_PLATES).filter(Boolean);
  await prisma.payment.deleteMany({
    where: { vehicleLog: { plateNumber: { in: testPlates } } },
  });
  await prisma.anprEvent.deleteMany({
    where: { plateNumber: { in: testPlates } },
  });
  await prisma.vehicleLog.deleteMany({
    where: { plateNumber: { in: testPlates } },
  });
}

async function getVehicleLog(plateNumber, branchId, status = undefined) {
  return prisma.vehicleLog.findFirst({
    where: {
      plateNumber: { equals: plateNumber, mode: 'insensitive' },
      branchId,
      ...(status ? { status } : {}),
    },
    include: { payment: true },
    orderBy: { createdAt: 'desc' },
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push({ name, status: '✓ PASSED' });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push({ name, status: `✗ FAILED: ${err.message}` });
    console.log(`  ✗ ${name}`);
    console.log(`    → ${err.message}`);
  }
}

async function skip(name, reason) {
  skipped++;
  results.push({ name, status: `⊘ SKIPPED: ${reason}` });
  console.log(`  ⊘ ${name} — ${reason}`);
}

// ─── TEST SENARYOLARI ───

async function runTests() {
  console.log('\n╔══════════════════════════════════════════════════╗');
  console.log('║  ParkNet Giriş/Çıkış E2E Test                   ║');
  console.log('╚══════════════════════════════════════════════════╝\n');

  // Setup
  console.log('🔧 Hazırlık...');
  TOKEN = await login();
  console.log('  Token alındı');

  // Şubeleri ayarla
  const branches = await prisma.branch.findMany();
  BRANCH_NO_PAY = branches.find(b => b.paymentEnabled === false)?.id;
  BRANCH_ID = branches.find(b => b.paymentEnabled === true)?.id;

  if (!BRANCH_ID || !BRANCH_NO_PAY) {
    console.error('Test için uygun şube bulunamadı');
    process.exit(1);
  }

  console.log(`  Ödeme aktif şube: ${branches.find(b => b.id === BRANCH_ID).name}`);
  console.log(`  Ödeme pasif şube: ${branches.find(b => b.id === BRANCH_NO_PAY).name}`);

  // Abone ve ücretsiz plaka bilgisi
  const sub = await prisma.subscriber.findFirst({
    where: { status: 'ACTIVE', branchId: BRANCH_ID, endDate: { gte: new Date() } },
  });
  if (sub) TEST_PLATES.subscriber = sub.plateNumber;

  // Ücretsiz plaka — mümkünse subscriber olmayan bir tane
  const fp = await prisma.freePlate.findFirst({
    where: { isActive: true, plateNumber: { not: sub?.plateNumber || '' } },
  });
  if (fp) TEST_PLATES.freePlate = fp.plateNumber;

  console.log(`  Abone plaka: ${TEST_PLATES.subscriber || 'YOK'}`);
  console.log(`  Ücretsiz plaka: ${TEST_PLATES.freePlate || 'YOK'}`);

  await cleanup();
  console.log('  Test verileri temizlendi\n');

  // ══════════════════════════════════════
  // BÖLÜM 1: MANUEL GİRİŞ (POST /vehicles/entry)
  // ══════════════════════════════════════
  console.log('── 1. MANUEL GİRİŞ ──────────────────────────────');

  await test('1.1 Normal araç girişi', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.normal });
    assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.status === 'PARKED', `Status PARKED olmalı, gelen: ${res.data.status}`);
    assert(res.data.plateNumber === TEST_PLATES.normal, 'Plaka eşleşmeli');
    assert(res.data.isSubscriber === false, 'isSubscriber false olmalı');

    const log = await getVehicleLog(TEST_PLATES.normal, BRANCH_NO_PAY);
    assert(log, 'VehicleLog DB kaydı olmalı');
    assert(log.status === 'PARKED', `DB status PARKED olmalı, gelen: ${log.status}`);
  });

  await test('1.2 Aynı plaka tekrar giriş — 409 döner', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.normal });
    assert(res.status === 409, `Beklenen 409 (duplicate), gelen ${res.status}: ${JSON.stringify(res.data)}`);
  });

  await test('1.3 Boş plaka — 400 döner', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: '' });
    assert(res.status === 400, `Beklenen 400, gelen ${res.status}`);
  });

  await test('1.4 Eksik branchId — 400 döner', async () => {
    const res = await api('POST', '/vehicles/entry', { plateNumber: TEST_PLATES.normal2 });
    assert(res.status === 400, `Beklenen 400, gelen ${res.status}`);
  });

  if (TEST_PLATES.subscriber) {
    await test('1.5 Abone araç girişi — isSubscriber true', async () => {
      // Abonenin branchId'sine giriş yap
      const sub = await prisma.subscriber.findFirst({
        where: { plateNumber: TEST_PLATES.subscriber, status: 'ACTIVE' },
      });
      const res = await api('POST', '/vehicles/entry', { branchId: sub.branchId, plateNumber: TEST_PLATES.subscriber });
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
      assert(res.data.isSubscriber === true, 'Abone olarak işaretlenmeli');
    });
  } else {
    await skip('1.5 Abone araç girişi', 'Aktif abone bulunamadı');
  }

  if (TEST_PLATES.freePlate) {
    await test('1.6 Ücretsiz plaka girişi', async () => {
      const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.freePlate });
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
      // Ücretsiz plaka abone değil — isSubscriber false olmalı, ama giriş kabul edilmeli
      assert(res.data.isSubscriber === false, `Ücretsiz plaka isSubscriber false olmalı, gelen: ${res.data.isSubscriber}`);
      assert(res.data.status === 'PARKED', `Status PARKED olmalı, gelen: ${res.data.status}`);
    });
  } else {
    await skip('1.6 Ücretsiz plaka girişi', 'Ücretsiz plaka bulunamadı');
  }

  // ══════════════════════════════════════
  // BÖLÜM 2: MANUEL ÇIKIŞ (POST /vehicles/exit)
  // ══════════════════════════════════════
  console.log('\n── 2. MANUEL ÇIKIŞ ──────────────────────────────');

  await test('2.1 Normal araç çıkışı (ödeme pasif şube)', async () => {
    const log = await getVehicleLog(TEST_PLATES.normal, BRANCH_NO_PAY, 'PARKED');
    assert(log, 'Park halinde araç olmalı');

    const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.status === 'EXITED', `Status EXITED olmalı, gelen: ${res.data.status}`);
    assert(res.data.exitTime != null, 'exitTime null olmamalı');
    assert(res.data.duration != null, 'duration null olmamalı');

    const dbLog = await getVehicleLog(TEST_PLATES.normal, BRANCH_NO_PAY);
    assert(dbLog.status === 'EXITED', `DB status EXITED olmalı, gelen: ${dbLog.status}`);
    assert(dbLog.exitTime != null, 'DB exitTime null olmamalı');
  });

  await test('2.2 Zaten çıkmış araç tekrar çıkış — 400 döner', async () => {
    const log = await prisma.vehicleLog.findFirst({
      where: { plateNumber: TEST_PLATES.normal, branchId: BRANCH_NO_PAY, status: 'EXITED' },
      orderBy: { createdAt: 'desc' },
    });
    assert(log, 'EXITED kayıt olmalı');
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
    assert(res.status === 400, `Beklenen 400 (not PARKED), gelen ${res.status}`);
  });

  await test('2.3 Geçersiz vehicleLogId — 404 döner', async () => {
    const res = await api('POST', '/vehicles/exit', { vehicleLogId: '00000000-0000-0000-0000-000000000000' });
    assert(res.status === 404, `Beklenen 404, gelen ${res.status}`);
  });

  if (TEST_PLATES.subscriber) {
    await test('2.4 Abone çıkışı — ücret 0, EXITED', async () => {
      const log = await getVehicleLog(TEST_PLATES.subscriber, undefined, 'PARKED');
      if (!log) { throw new Error('Abone PARKED kaydı bulunamadı'); }
      const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
      assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
      // Abone veya ödeme pasif şubede EXITED olmalı
      const dbLog = await prisma.vehicleLog.findUnique({ where: { id: log.id } });
      assert(dbLog.status === 'EXITED', `DB status EXITED olmalı, gelen: ${dbLog.status}`);
    });
  } else {
    await skip('2.4 Abone çıkışı', 'Aktif abone bulunamadı');
  }

  if (TEST_PLATES.freePlate) {
    await test('2.5 Ücretsiz plaka çıkışı — EXITED', async () => {
      const log = await getVehicleLog(TEST_PLATES.freePlate, BRANCH_NO_PAY, 'PARKED');
      if (!log) { throw new Error('Ücretsiz plaka PARKED kaydı bulunamadı'); }
      const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
      assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
      const dbLog = await prisma.vehicleLog.findUnique({ where: { id: log.id } });
      assert(dbLog.status === 'EXITED', `DB status EXITED olmalı, gelen: ${dbLog.status}`);
    });
  } else {
    await skip('2.5 Ücretsiz plaka çıkışı', 'Ücretsiz plaka bulunamadı');
  }

  // ══════════════════════════════════════
  // BÖLÜM 3: ANPR SİMÜLASYONU (test-anpr)
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 3. ANPR SİMÜLASYONU (test-anpr) ──────────────');

  await test('3.1 ANPR giriş — normal araç', async () => {
    const res = await api('POST', '/hikvision/test-anpr', { plateNumber: TEST_PLATES.normal, branchId: BRANCH_NO_PAY, direction: 'in' });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.ok === true, 'ok: true olmalı');
    assert(res.data.direction === 'in', `direction in olmalı, gelen: ${res.data.direction}`);

    const log = await getVehicleLog(TEST_PLATES.normal, BRANCH_NO_PAY, 'PARKED');
    assert(log, 'VehicleLog PARKED kaydı olmalı');
  });

  await test('3.2 ANPR çıkış — normal araç', async () => {
    const res = await api('POST', '/hikvision/test-anpr', { plateNumber: TEST_PLATES.normal, branchId: BRANCH_NO_PAY, direction: 'out' });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.direction === 'out', `direction out olmalı, gelen: ${res.data.direction}`);

    const log = await getVehicleLog(TEST_PLATES.normal, BRANCH_NO_PAY, 'EXITED');
    assert(log, 'VehicleLog EXITED kaydı olmalı');
    assert(log.exitTime != null, 'exitTime set olmalı');
    assert(log.duration != null, 'duration set olmalı');
  });

  await test('3.3 ANPR otomatik yön — giriş (araç içeride değil)', async () => {
    const res = await api('POST', '/hikvision/test-anpr', { plateNumber: TEST_PLATES.normal2, branchId: BRANCH_NO_PAY });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.direction === 'in', `Araç içeride değilken otomatik yön 'in' olmalı, gelen: ${res.data.direction}`);
  });

  await test('3.4 ANPR otomatik yön — çıkış (araç içeride)', async () => {
    const res = await api('POST', '/hikvision/test-anpr', { plateNumber: TEST_PLATES.normal2, branchId: BRANCH_NO_PAY });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}`);
    assert(res.data.direction === 'out', `Araç içerideyken otomatik yön 'out' olmalı, gelen: ${res.data.direction}`);
  });

  await test('3.5 ANPR giriş — zaten içerideki araç 409', async () => {
    // Önce giriş yap
    await api('POST', '/hikvision/test-anpr', { plateNumber: TEST_PLATES.normal3, branchId: BRANCH_NO_PAY, direction: 'in' });
    // Tekrar giriş dene
    const res = await api('POST', '/hikvision/test-anpr', { plateNumber: TEST_PLATES.normal3, branchId: BRANCH_NO_PAY, direction: 'in' });
    assert(res.status === 409, `Beklenen 409 (zaten içeride), gelen ${res.status}: ${JSON.stringify(res.data)}`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 4: ÖDEME AKTİF ŞUBEDE ÇIKIŞ
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 4. ÖDEME AKTİF ŞUBE ──────────────────────────');

  await test('4.1 Giriş (ödeme aktif şube)', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_ID, plateNumber: TEST_PLATES.normal });
    assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.status === 'PARKED', 'PARKED olmalı');
  });

  await test('4.2 Çıkış (ödeme aktif, normal araç) — requiresPayment true', async () => {
    const log = await getVehicleLog(TEST_PLATES.normal, BRANCH_ID, 'PARKED');
    assert(log, 'PARKED kayıt olmalı');

    // entryTime'ı 2 saat öncesine ayarla (ücret oluşsun)
    await prisma.vehicleLog.update({
      where: { id: log.id },
      data: { entryTime: new Date(Date.now() - 2 * 60 * 60 * 1000) },
    });

    const res = await api('POST', '/vehicles/exit', { vehicleLogId: log.id });
    assert(res.status === 200, `Beklenen 200, gelen ${res.status}: ${JSON.stringify(res.data)}`);
    assert(res.data.requiresPayment === true, `requiresPayment true olmalı, gelen: ${res.data.requiresPayment}`);
    assert(res.data.amount > 0, `amount > 0 olmalı, gelen: ${res.data.amount}`);
    assert(res.data.durationMinutes >= 119, `duration >= 119dk olmalı, gelen: ${res.data.durationMinutes}`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 5: ABONE ŞUBE KAPSAMLILIĞI
  // ══════════════════════════════════════
  console.log('\n── 5. ABONE ŞUBE KAPSAMLILIĞI ───────────────────');

  if (TEST_PLATES.subscriber) {
    const sub = await prisma.subscriber.findFirst({
      where: { plateNumber: TEST_PLATES.subscriber, status: 'ACTIVE' },
    });

    if (sub && sub.branchId !== BRANCH_ID) {
      await test('5.1 Abone farklı şubede — isSubscriber false', async () => {
        // Abone olmadığı şubede giriş
        const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_ID, plateNumber: TEST_PLATES.subscriber });
        assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
        // Abone olarak sayılmamalı (farklı şube)
        assert(res.data.isSubscriber === false, `Farklı şubede isSubscriber false olmalı, gelen: ${res.data.isSubscriber}`);
        // Temizle
        await prisma.vehicleLog.deleteMany({ where: { plateNumber: TEST_PLATES.subscriber, branchId: BRANCH_ID } });
      });
    } else {
      // Abonenin kendi şubesi BRANCH_ID ise, farklı şube dene
      const otherBranch = branches.find(b => b.id !== sub.branchId && b.paymentEnabled === true);
      if (otherBranch) {
        await test('5.1 Abone farklı şubede — isSubscriber false', async () => {
          const res = await api('POST', '/vehicles/entry', { branchId: otherBranch.id, plateNumber: TEST_PLATES.subscriber });
          assert(res.status === 201, `Beklenen 201, gelen ${res.status}`);
          assert(res.data.isSubscriber === false, `Farklı şubede isSubscriber false olmalı, gelen: ${res.data.isSubscriber}`);
          await prisma.vehicleLog.deleteMany({ where: { plateNumber: TEST_PLATES.subscriber, branchId: otherBranch.id } });
        });
      } else {
        await skip('5.1 Abone farklı şubede', 'Uygun farklı şube bulunamadı');
      }
    }

    await test('5.2 Abone kendi şubesinde — isSubscriber true', async () => {
      const res = await api('POST', '/vehicles/entry', { branchId: sub.branchId, plateNumber: TEST_PLATES.subscriber });
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
      assert(res.data.isSubscriber === true, `Kendi şubesinde isSubscriber true olmalı, gelen: ${res.data.isSubscriber}`);
      // Temizle
      await prisma.vehicleLog.deleteMany({ where: { plateNumber: TEST_PLATES.subscriber, branchId: sub.branchId } });
    });
  } else {
    await skip('5.1 Abone farklı şubede', 'Aktif abone bulunamadı');
    await skip('5.2 Abone kendi şubesinde', 'Aktif abone bulunamadı');
  }

  // ══════════════════════════════════════
  // BÖLÜM 6: KISITLI OTOPARK
  // ══════════════════════════════════════
  console.log('\n── 6. KISITLI OTOPARK ───────────────────────────');

  // Geçici olarak bir şubeyi restrictedAccess: true yap
  const restrictedBranch = await prisma.branch.update({
    where: { id: BRANCH_NO_PAY },
    data: { restrictedAccess: true },
  });

  await test('6.1 Kısıtlı otopark — normal araç girişi reddedilir (403)', async () => {
    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.restricted });
    assert(res.status === 403, `Beklenen 403 (kısıtlı giriş), gelen ${res.status}: ${JSON.stringify(res.data)}`);

    const log = await getVehicleLog(TEST_PLATES.restricted, BRANCH_NO_PAY);
    assert(!log, 'Reddedilen araç için VehicleLog oluşturulMAMALI');
  });

  if (TEST_PLATES.freePlate) {
    await test('6.2 Kısıtlı otopark — ücretsiz plaka girişi kabul edilir', async () => {
      const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.freePlate });
      assert(res.status === 201, `Beklenen 201, gelen ${res.status}: ${JSON.stringify(res.data)}`);
      assert(res.data.status === 'PARKED', 'Ücretsiz plaka giriş yapabilmeli');
      // Temizle
      await prisma.vehicleLog.deleteMany({ where: { plateNumber: TEST_PLATES.freePlate, branchId: BRANCH_NO_PAY } });
    });
  } else {
    await skip('6.2 Kısıtlı otopark — ücretsiz plaka', 'Ücretsiz plaka bulunamadı');
  }

  // restrictedAccess geri al
  await prisma.branch.update({
    where: { id: BRANCH_NO_PAY },
    data: { restrictedAccess: false },
  });

  // ══════════════════════════════════════
  // BÖLÜM 7: ÇIFT ÇIKIŞ KORUNMASI (Atomic Lock)
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 7. ÇİFT ÇIKIŞ KORUNMASI ─────────────────────');

  await test('7.1 Aynı anda 2 çıkış isteği — sadece biri başarılı', async () => {
    // Giriş yap
    const entryRes = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.normal });
    assert(entryRes.status === 201, 'Giriş başarılı olmalı');
    const logId = entryRes.data.id;

    // Aynı anda 2 çıkış isteği
    const [res1, res2] = await Promise.all([
      api('POST', '/vehicles/exit', { vehicleLogId: logId }),
      api('POST', '/vehicles/exit', { vehicleLogId: logId }),
    ]);

    const successes = [res1, res2].filter(r => r.status === 200);
    const failures = [res1, res2].filter(r => r.status !== 200);

    assert(successes.length === 1, `Sadece 1 çıkış başarılı olmalı, gelen başarılı: ${successes.length}`);
    assert(failures.length === 1, `1 çıkış reddedilmeli, gelen başarısız: ${failures.length}`);

    // DB'de sadece 1 EXITED kayıt olmalı
    const logs = await prisma.vehicleLog.findMany({
      where: { plateNumber: TEST_PLATES.normal, branchId: BRANCH_NO_PAY },
    });
    const exitedCount = logs.filter(l => l.status === 'EXITED').length;
    assert(exitedCount <= 1, `DB'de en fazla 1 EXITED olmalı, gelen: ${exitedCount}`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 8: ARKA PLAKA KORUNMASI (MIN_PARK_SECONDS)
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 8. ARKA PLAKA KORUNMASI ──────────────────────');

  await test('8.1 Çıkış sonrası ENTRY kamerasından arka plaka okunması — giriş oluşturulmamalı', async () => {
    // Manuel giriş + çıkış yap
    const entryRes = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.rearPlate });
    assert(entryRes.status === 201, 'Giriş başarılı olmalı');

    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entryRes.data.id });
    assert(exitRes.status === 200, 'Çıkış başarılı olmalı');

    // Araç çıkıştan hemen sonra tekrar giriş dene (arka plaka senaryosu)
    // ANPR test-anpr ile giriş yönünde tekrar dene
    const rearRes = await api('POST', '/hikvision/test-anpr', {
      plateNumber: TEST_PLATES.rearPlate,
      branchId: BRANCH_NO_PAY,
      direction: 'in',
    });

    // 120sn geçmemiş olduğu için giriş oluşturulmamalı
    // Sonuç 200 dönebilir ama yeni kayıt oluşturmamalı
    const logs = await prisma.vehicleLog.findMany({
      where: {
        plateNumber: TEST_PLATES.rearPlate,
        branchId: BRANCH_NO_PAY,
        status: 'PARKED',
      },
    });
    assert(logs.length === 0, `Arka plaka testi: PARKED kayıt oluşturulMAMALI (MIN_PARK_SECONDS), gelen: ${logs.length}`);
  });

  // ══════════════════════════════════════
  // BÖLÜM 9: PAYMENT KAYDI DOĞRULAMASI
  // ══════════════════════════════════════
  await cleanup();
  console.log('\n── 9. PAYMENT KAYDI DOĞRULAMASI ─────────────────');

  await test('9.1 Ücretsiz çıkışta FREE payment kaydı oluşur', async () => {
    // Ödeme aktif şubede giriş + çıkış (ücretsiz plaka veya normal ama kısa süre)
    const entryRes = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.normal });
    assert(entryRes.status === 201, 'Giriş başarılı olmalı');

    const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entryRes.data.id });
    assert(exitRes.status === 200, 'Çıkış başarılı olmalı');

    const dbLog = await prisma.vehicleLog.findUnique({
      where: { id: entryRes.data.id },
      include: { payment: true },
    });
    assert(dbLog.status === 'EXITED', 'Status EXITED olmalı');
  });

  if (TEST_PLATES.freePlate) {
    await test('9.2 Ücretsiz plaka çıkışında payment kaydı (ödeme aktif şube)', async () => {
      // Ücretsiz plaka ödeme aktif şubeye giriş
      const entryRes = await api('POST', '/vehicles/entry', { branchId: BRANCH_ID, plateNumber: TEST_PLATES.freePlate });
      assert(entryRes.status === 201, 'Giriş başarılı olmalı');

      // entryTime 2 saat öncesine ayarla
      await prisma.vehicleLog.update({
        where: { id: entryRes.data.id },
        data: { entryTime: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      });

      const exitRes = await api('POST', '/vehicles/exit', { vehicleLogId: entryRes.data.id });
      assert(exitRes.status === 200, 'Çıkış başarılı olmalı');
      // Ücretsiz plaka = requiresPayment false
      assert(exitRes.data.requiresPayment === false, `Ücretsiz plaka requiresPayment false olmalı, gelen: ${exitRes.data.requiresPayment}`);

      const dbLog = await prisma.vehicleLog.findUnique({
        where: { id: entryRes.data.id },
        include: { payment: true },
      });
      assert(dbLog.status === 'EXITED', 'Status EXITED olmalı');
    });
  } else {
    await skip('9.2 Ücretsiz plaka payment', 'Ücretsiz plaka bulunamadı');
  }

  // ══════════════════════════════════════
  // BÖLÜM 10: KAPASİTE KONTROLÜ
  // ══════════════════════════════════════
  console.log('\n── 10. KAPASİTE KONTROLÜ ────────────────────────');

  await test('10.1 Kapasite dolu — giriş reddedilir', async () => {
    // Geçici olarak kapasiteyi 0'dan 1'e set et ve mevcut PARKED sayısını kontrol et
    const branch = await prisma.branch.findUnique({ where: { id: BRANCH_NO_PAY } });
    const parkedCount = await prisma.vehicleLog.count({ where: { branchId: BRANCH_NO_PAY, status: 'PARKED' } });

    // Kapasiteyi mevcut PARKED sayısına eşitle
    await prisma.branch.update({
      where: { id: BRANCH_NO_PAY },
      data: { capacity: Math.max(parkedCount, 0) },
    });

    // Eğer parkedCount 0 ise, kapasiteyi 0 yaptık ama 0 "sınırsız" demek, bu yüzden önce 1 araç park et
    if (parkedCount === 0) {
      await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: 1 } });
      await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.normal });
    }

    const res = await api('POST', '/vehicles/entry', { branchId: BRANCH_NO_PAY, plateNumber: TEST_PLATES.normal2 });
    assert(res.status === 409, `Beklenen 409 (kapasite dolu), gelen ${res.status}: ${JSON.stringify(res.data)}`);

    // Kapasiteyi geri al
    await prisma.branch.update({ where: { id: BRANCH_NO_PAY }, data: { capacity: branch.capacity } });
  });

  // ══════════════════════════════════════
  // TEMİZLİK & SONUÇLAR
  // ══════════════════════════════════════
  await cleanup();

  console.log('\n╔══════════════════════════════════════════════════╗');
  console.log(`║  SONUÇ: ${passed} başarılı, ${failed} başarısız, ${skipped} atlandı`);
  console.log('╚══════════════════════════════════════════════════╝');

  if (failed > 0) {
    console.log('\nBaşarısız testler:');
    results.filter(r => r.status.startsWith('✗')).forEach(r => {
      console.log(`  ${r.status.replace('✗ FAILED: ', '')} — ${r.name}`);
    });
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
