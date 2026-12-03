/**
 * İzinli plakaları eski DB'den yeni DB'ye aktar
 *
 * Kullanım: node migrate-plates.js
 *
 * Kaynak: parknet (eski)
 * Hedef:  ebbprotokol (yeni) — .env'deki DATABASE_URL
 */

require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

// Hedef DB (.env'deki DATABASE_URL = ebbprotokol)
const target = new PrismaClient();

// Kaynak DB (eski parknet)
const SOURCE_URL = process.env.DATABASE_URL.replace('/ebbprotokol', '/parknet');
const source = new PrismaClient({
  datasources: { db: { url: SOURCE_URL } },
});

async function migrate() {
  console.log('Kaynak DB:', SOURCE_URL);
  console.log('Hedef DB:', process.env.DATABASE_URL);
  console.log('');

  // Eski DB'den izinli plakaları oku
  const oldPlates = await source.freePlate.findMany();
  console.log(`Kaynak DB'de ${oldPlates.length} izinli plaka bulundu`);

  if (oldPlates.length === 0) {
    console.log('Aktarılacak plaka yok.');
    return;
  }

  // Hedef DB'deki şubeleri al (branchId eşleştirmesi için)
  const targetBranches = await target.branch.findMany();
  console.log(`Hedef DB'de ${targetBranches.length} şube var`);

  let inserted = 0;
  let skipped = 0;

  for (const plate of oldPlates) {
    // Zaten var mı kontrol et
    const exists = await target.freePlate.findFirst({
      where: { plateNumber: { equals: plate.plateNumber, mode: 'insensitive' } },
    });

    if (exists) {
      console.log(`  ATLA: ${plate.plateNumber} (zaten var)`);
      skipped++;
      continue;
    }

    await target.freePlate.create({
      data: {
        plateNumber: plate.plateNumber,
        name: plate.name,
        reason: plate.reason,
        branchId: null, // Tüm şubelere geçerli
        isActive: plate.isActive,
      },
    });

    console.log(`  EKLE: ${plate.plateNumber} — ${plate.name}`);
    inserted++;
  }

  console.log('');
  console.log(`Tamamlandı: ${inserted} eklendi, ${skipped} atlandı`);
}

migrate()
  .catch((e) => { console.error('Hata:', e.message); process.exit(1); })
  .finally(async () => {
    await source.$disconnect();
    await target.$disconnect();
  });
