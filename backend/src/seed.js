/**
 * ParkNet - Veritabanı Seed (GELİŞTİRME)
 * Demo verilerle başlangıç — DİKKAT: mevcut verileri siler, production'da çalıştırmayın.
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
  await prisma.anprEvent.deleteMany();
  await prisma.vehicleLog.deleteMany();
  await prisma.freePlate.deleteMany();
  await prisma.camera.deleteMany();
  await prisma.userBranch.deleteMany();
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

  // 3. Kameralar (her şubeye giriş + çıkış)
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

  // 4. İzinli plakalar (her kayıt bir şubeye aittir)
  const freePlatesData = [
    { plateNumber: '25PER001', name: 'Ahmet Personel', branchId: branches[0].id },
    { plateNumber: '25PER002', name: 'Mehmet Güvenlik', branchId: branches[1].id },
    { plateNumber: '25VIP001', name: 'Genel Müdür', branchId: branches[0].id },
    { plateNumber: '06RSM001', name: 'Belediye Aracı', branchId: branches[2].id },
  ];

  for (const data of freePlatesData) {
    await prisma.freePlate.create({ data: { ...data, isActive: true } });
  }
  console.log(`✓ ${freePlatesData.length} izinli plaka oluşturuldu`);

  // 5. Operatör kullanıcılar (her biri bir şubeye atanır — veri izolasyonu)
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
        branches: { create: [{ branchId: branches[i].id }] },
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
