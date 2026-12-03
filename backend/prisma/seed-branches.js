const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const BRANCHES = [
  { name: 'Yakutiye Otopark', address: 'Yakutiye Meydanı No:1', district: 'Yakutiye', capacity: 150 },
  { name: 'Palandöken AVM Otopark', address: 'Palandöken Cad. No:25', district: 'Palandöken', capacity: 300 },
  { name: 'Aziziye Katlı Otopark', address: 'Aziziye Mah. Atatürk Blv. No:40', district: 'Aziziye', capacity: 200 },
  { name: 'Dadaşkent Otopark', address: 'Dadaşkent 1. Etap', district: 'Palandöken', capacity: 120 },
  { name: 'Havalimanı Otopark', address: 'Erzurum Havalimanı', district: 'Aziziye', capacity: 500 },
  { name: 'Şehir Hastanesi Otopark', address: 'Şehir Hastanesi Kampüsü', district: 'Yakutiye', capacity: 400 },
  { name: 'Atatürk Üniversitesi Otopark', address: 'Atatürk Üni. Kampüs Girişi', district: 'Yakutiye', capacity: 250 },
  { name: 'Lalapaşa Otopark', address: 'Lalapaşa Mah. Cumhuriyet Cad.', district: 'Yakutiye', capacity: 80 },
  { name: 'MNG AVM Otopark', address: 'MNG AVM Zemin Kat', district: 'Palandöken', capacity: 350 },
  { name: 'Forum Erzurum Otopark', address: 'Forum AVM Altı', district: 'Palandöken', capacity: 450 },
  { name: 'Tortum Yolu Otopark', address: 'Tortum Yolu Üzeri Km:3', district: 'Aziziye', capacity: 100 },
  { name: 'Ilıca Termal Otopark', address: 'Ilıca Termal Tesisleri', district: 'Aziziye', capacity: 60 },
];

async function main() {
  console.log('Seeding 12 branches with gates and cameras...');

  for (let i = 0; i < BRANCHES.length; i++) {
    const b = BRANCHES[i];
    const ipBase = `192.168.${i + 10}`;

    const branch = await prisma.branch.create({
      data: {
        name: b.name,
        address: b.address,
        city: 'Erzurum',
        district: b.district,
        capacity: b.capacity,
        isActive: true,
      },
    });

    const gate = await prisma.gate.create({
      data: {
        branchId: branch.id,
        name: `${b.name} - Ana Kapı`,
        isActive: true,
      },
    });

    // Giriş kamerası
    await prisma.camera.create({
      data: {
        branchId: branch.id,
        gateId: gate.id,
        name: `${b.name} - Giriş Kamerası`,
        ipAddress: `${ipBase}.101`,
        port: 80,
        username: 'admin',
        password: 'Admin123',
        type: 'ENTRY',
        model: 'DS-2CD7A26G0/P-IZHS',
        isActive: true,
      },
    });

    // Çıkış kamerası
    await prisma.camera.create({
      data: {
        branchId: branch.id,
        gateId: gate.id,
        name: `${b.name} - Çıkış Kamerası`,
        ipAddress: `${ipBase}.102`,
        port: 80,
        username: 'admin',
        password: 'Admin123',
        type: 'EXIT',
        model: 'DS-2CD7A26G0/P-IZHS',
        isActive: true,
      },
    });

    console.log(`  ✓ ${b.name} (kapasite: ${b.capacity}, kapı: 1, kamera: 2)`);
  }

  console.log('\nTamamlandı! 12 şube, 12 kapı, 24 kamera eklendi.');
}

main()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
