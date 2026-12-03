/**
 * ParkNet - Veritabanı Seed
 * Demo verilerle başlangıç
 *
 * Çalıştırma: node src/seed.js
 */

require('dotenv').config();
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function seed() {
  console.log('Seeding başlatılıyor...\n');

  // 0. Mevcut verileri temizle (sıralama foreign key'lere uygun)
  await prisma.payment.deleteMany();
  await prisma.anprEvent.deleteMany();
  await prisma.vehicleLog.deleteMany();
  await prisma.subscriber.deleteMany();
  await prisma.freePlate.deleteMany();
  await prisma.camera.deleteMany();
  await prisma.tariffTimeRule.deleteMany();
  await prisma.tariff.deleteMany();
  await prisma.user.deleteMany();
  await prisma.branch.deleteMany();
  console.log('✓ Mevcut veriler temizlendi');

  // 1. Admin kullanıcı
  const adminPassword = await bcrypt.hash('admin123', 12);
  const admin = await prisma.user.upsert({
    where: { email: 'admin@parknet.com.tr' },
    update: {},
    create: {
      email: 'admin@parknet.com.tr',
      password: adminPassword,
      name: 'Admin Yönetici',
      role: 'ADMIN',
    },
  });
  console.log('✓ Admin kullanıcı oluşturuldu');

  // 2. Şubeler
  const branchesData = [
    { name: 'Merkez Otopark', address: 'Cumhuriyet Cad. No:12', district: 'Yakutiye', capacity: 120, latitude: 39.9042, longitude: 41.2679 },
    { name: 'Forum AVM Otopark', address: 'Palandöken Mah. Site Yolu', district: 'Palandöken', capacity: 200, latitude: 39.8912, longitude: 41.2585 },
    { name: 'Havalimanı Otopark', address: 'Havalimanı Yolu Cad.', district: 'Aziziye', capacity: 80, latitude: 39.9565, longitude: 41.1702 },
    { name: 'Üniversite Otopark', address: 'Atatürk Üniversitesi Kampüs İçi', district: 'Yakutiye', capacity: 150, latitude: 39.8983, longitude: 41.2350 },
    { name: 'Yakutiye Otopark', address: 'Yakutiye Merkez', district: 'Yakutiye', capacity: 90, latitude: 39.9070, longitude: 41.2750 },
    { name: 'Dadaşkent Otopark', address: 'Dadaşkent Sitesi', district: 'Palandöken', capacity: 60, latitude: 39.9200, longitude: 41.2400 },
  ];

  const branches = [];
  for (const data of branchesData) {
    const branch = await prisma.branch.create({ data: { ...data, city: 'Erzurum' } });
    branches.push(branch);
  }
  console.log(`✓ ${branches.length} şube oluşturuldu`);

  // 3. Tarifeler — Kademe bazlı saatlik + aylık abonelik (araç tipine göre + zaman kısıtlamaları)
  const tariffsData = [
    // Saatlik kademeler (araç tipi ayrımı yok)
    { name: '0-15 Dakika (Ücretsiz)', type: 'HOURLY', price: 0,   unit: 'saat', sortOrder: 1, minMinutes: 0,   maxMinutes: 15,   validStartTime: '07:30', validEndTime: '20:00', validDays: 'ALL' },
    { name: '0-1 Saat',               type: 'HOURLY', price: 40,  unit: 'saat', sortOrder: 2, minMinutes: 15,  maxMinutes: 60   },
    { name: '1-3 Saat',               type: 'HOURLY', price: 60,  unit: 'saat', sortOrder: 3, minMinutes: 60,  maxMinutes: 180  },
    { name: '3-6 Saat',               type: 'HOURLY', price: 80,  unit: 'saat', sortOrder: 4, minMinutes: 180, maxMinutes: 360  },
    { name: '6-12 Saat',              type: 'HOURLY', price: 160, unit: 'saat', sortOrder: 5, minMinutes: 360, maxMinutes: 720  },
    { name: '12-24 Saat',             type: 'HOURLY', price: 320, unit: 'saat', sortOrder: 6, minMinutes: 720, maxMinutes: 1440 },

    // Aylık abonelik — Binek araç
    { name: 'Aylık Abonelik (Gecelik)',              type: 'MONTHLY', price: 3000, unit: 'ay', sortOrder: 10, vehicleType: 'BINEK', validStartTime: '20:00', validEndTime: '08:00', validDays: 'ALL' },
    { name: 'Aylık Abonelik (Kamu Kurum Personeli)',  type: 'MONTHLY', price: 3000, unit: 'ay', sortOrder: 11, vehicleType: 'BINEK', validStartTime: '07:30', validEndTime: '18:00', validDays: 'WEEKDAY' },

    // Aylık abonelik — Büyük araç
    { name: 'Aylık Abonelik (Gecelik)',              type: 'MONTHLY', price: 5000, unit: 'ay', sortOrder: 12, vehicleType: 'BUYUK', validStartTime: '20:00', validEndTime: '08:00', validDays: 'ALL' },
    { name: 'Aylık Abonelik (Kamu Kurum Personeli)',  type: 'MONTHLY', price: 5000, unit: 'ay', sortOrder: 13, vehicleType: 'BUYUK', validStartTime: '07:30', validEndTime: '18:00', validDays: 'WEEKDAY' },

    // Büyükşehir Belediye Personeli
    { name: 'Büyükşehir Belediye Personeli',          type: 'MONTHLY', price: 1050, unit: 'ay', sortOrder: 14, vehicleType: 'BINEK', validStartTime: '07:00', validEndTime: '18:30', validDays: 'WEEKDAY' },
  ];

  const tariffs = [];
  for (const data of tariffsData) {
    const tariff = await prisma.tariff.create({ data });
    tariffs.push(tariff);
  }
  console.log(`✓ ${tariffs.length} tarife oluşturuldu`);

  // 4. Kameralar (her şubeye giriş + çıkış)
  for (let i = 0; i < branches.length; i++) {
    await prisma.camera.createMany({
      data: [
        {
          branchId: branches[i].id,
          name: `${branches[i].name} - Giriş Kamerası`,
          ipAddress: `192.168.1.${10 + i * 2}`,
          port: 80,
          username: 'admin',
          password: 'Hik12345',
          type: 'ENTRY',
          model: 'DS-2CD7A26G0/P-IZHS',
        },
        {
          branchId: branches[i].id,
          name: `${branches[i].name} - Çıkış Kamerası`,
          ipAddress: `192.168.1.${11 + i * 2}`,
          port: 80,
          username: 'admin',
          password: 'Hik12345',
          type: 'EXIT',
          model: 'DS-2CD7A26G0/P-IZHS',
        },
      ],
    });
  }
  console.log(`✓ ${branches.length * 2} kamera oluşturuldu`);

  // 5. Aboneler
  const monthlyBinek    = tariffs.find((t) => t.type === 'MONTHLY' && t.vehicleType === 'BINEK' && t.name.includes('Gecelik'));
  const monthlyBuyuk    = tariffs.find((t) => t.type === 'MONTHLY' && t.vehicleType === 'BUYUK' && t.name.includes('Gecelik'));
  const monthlyKamu     = tariffs.find((t) => t.type === 'MONTHLY' && t.vehicleType === 'BINEK' && t.name.includes('Kamu'));
  const monthlyBelediye = tariffs.find((t) => t.type === 'MONTHLY' && t.name.includes('Belediye'));

  const subscribersData = [
    { plateNumber: '25 ABC 123', name: 'Ahmet Yılmaz', phone: '0532 111 2233', branchId: branches[0].id, tariffId: monthlyBinek.id, vehicleType: 'BINEK', paymentMethod: 'KENTKART' },
    { plateNumber: '25 DEF 456', name: 'Mehmet Kaya', phone: '0533 222 3344', branchId: branches[1].id, tariffId: monthlyBuyuk.id, vehicleType: 'BUYUK', paymentMethod: 'TEMASSIZ_KART' },
    { plateNumber: '25 GHI 789', name: 'Fatma Demir', phone: '0534 333 4455', branchId: branches[0].id, tariffId: monthlyKamu.id, vehicleType: 'BINEK', paymentMethod: 'KENTKART' },
    { plateNumber: '25 JKL 012', name: 'Ali Çelik', phone: '0535 444 5566', branchId: branches[2].id, tariffId: monthlyBelediye.id, vehicleType: 'BINEK', paymentMethod: 'KENTKART' },
    { plateNumber: '25 MNO 345', name: 'Ayşe Arslan', phone: '0536 555 6677', branchId: branches[3].id, tariffId: monthlyBinek.id, vehicleType: 'BINEK', paymentMethod: 'TEMASSIZ_KART' },
    { plateNumber: '06 PQR 678', name: 'Hasan Öztürk', phone: '0537 666 7788', branchId: branches[1].id, tariffId: monthlyBuyuk.id, vehicleType: 'BUYUK', paymentMethod: 'KENTKART' },
    { plateNumber: '25 STU 901', name: 'Zeynep Koç', phone: '0538 777 8899', branchId: branches[4].id, tariffId: monthlyBinek.id, vehicleType: 'BINEK', paymentMethod: 'TEMASSIZ_KART' },
    { plateNumber: '34 VWX 234', name: 'Mustafa Şahin', phone: '0539 888 9900', branchId: branches[5].id, tariffId: monthlyBinek.id, vehicleType: 'BINEK', paymentMethod: 'KENTKART' },
  ];

  for (const data of subscribersData) {
    const start = new Date();
    const end = new Date();
    end.setMonth(end.getMonth() + 1);

    await prisma.subscriber.create({
      data: { ...data, startDate: start, endDate: end, status: 'ACTIVE' },
    });
  }
  console.log(`✓ ${subscribersData.length} abone oluşturuldu`);

  // 6. Ücretsiz plakalar
  const freePlatesData = [
    { plateNumber: '25PER001', name: 'Ahmet Personel', reason: 'Personel', branchId: branches[0].id },
    { plateNumber: '25PER002', name: 'Mehmet Güvenlik', reason: 'Personel', branchId: branches[1].id },
    { plateNumber: '25VIP001', name: 'Genel Müdür', reason: 'VIP', branchId: null },
    { plateNumber: '06RSM001', name: 'Belediye Aracı', reason: 'Resmi Araç', branchId: null },
  ];

  for (const data of freePlatesData) {
    await prisma.freePlate.create({ data: { ...data, isActive: true } });
  }
  console.log(`✓ ${freePlatesData.length} ücretsiz plaka oluşturuldu`);

  // 7. Operatör kullanıcılar
  const opPassword = await bcrypt.hash('operator123', 12);
  for (let i = 0; i < 3; i++) {
    const email = `operator${i + 1}@parknet.com.tr`;
    await prisma.user.upsert({
      where: { email },
      update: {},
      create: {
        email,
        password: opPassword,
        name: `Operatör ${i + 1}`,
        role: 'OPERATOR',
        branchId: branches[i].id,
      },
    });
  }
  console.log('✓ 3 operatör kullanıcı oluşturuldu');

  console.log('\n═══════════════════════════════════════');
  console.log('  Seed tamamlandı!');
  console.log('═══════════════════════════════════════');
  console.log('\n  Giriş bilgileri:');
  console.log('  Admin:    admin@parknet.com.tr / admin123');
  console.log('  Operatör: operator1@parknet.com.tr / operator123');
  console.log('');
}

seed()
  .catch((e) => { console.error('Seed hatası:', e); process.exit(1); })
  .finally(() => prisma.$disconnect());
