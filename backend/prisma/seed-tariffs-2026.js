/**
 * ParkNet - 2026 Yılı Ücret Tarifesi Seed
 * Komisyon Raporu'na göre tüm tarifeleri siler ve yeniden oluşturur.
 */

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  // Eski tarife ID'lerini kaydet
  const oldTariffs = await prisma.tariff.findMany({ select: { id: true } });
  const oldIds = oldTariffs.map(t => t.id);

  // ========== OTOPARK ÜCRET TARİFESİ (Saatlik) ==========
  const hourlyTariffs = [
    { name: '0-15 Dakika (Ücretsiz)', type: 'HOURLY', price: 0, unit: 'dakika', sortOrder: 1, minMinutes: 0, maxMinutes: 15, description: '15 dakikaya kadar ücretsiz' },
    { name: '0-1 Saat', type: 'HOURLY', price: 40, unit: 'saat', sortOrder: 2, minMinutes: 0, maxMinutes: 60, description: '1 saate kadar' },
    { name: '1-3 Saat', type: 'HOURLY', price: 60, unit: 'saat', sortOrder: 3, minMinutes: 60, maxMinutes: 180, description: '1-3 saat arası' },
    { name: '3-6 Saat', type: 'HOURLY', price: 80, unit: 'saat', sortOrder: 4, minMinutes: 180, maxMinutes: 360, description: '3-6 saat arası' },
    { name: '6-12 Saat', type: 'HOURLY', price: 160, unit: 'saat', sortOrder: 5, minMinutes: 360, maxMinutes: 720, description: '6-12 saat arası' },
    { name: '12-24 Saat', type: 'HOURLY', price: 320, unit: 'saat', sortOrder: 6, minMinutes: 720, maxMinutes: 1440, description: '12-24 saat arası (günlük maksimum)' },
  ];

  // ========== AYLIK ABONELİK TARİFESİ ==========
  const monthlyTariffs = [
    { name: 'Aylık Tam Gün (24 Saat) - Binek', type: 'MONTHLY', price: 2500, unit: 'ay', sortOrder: 10, vehicleType: 'BINEK', description: 'Tam gün 24 saat abonelik - Binek araç' },
    { name: 'Aylık Tam Gün (24 Saat) - Büyük Araç', type: 'MONTHLY', price: 4000, unit: 'ay', sortOrder: 11, vehicleType: 'BUYUK', description: 'Tam gün 24 saat abonelik - Büyük araç' },
    { name: 'Aylık Gündüz (07:00-20:00) - Binek', type: 'MONTHLY', price: 1500, unit: 'ay', sortOrder: 12, vehicleType: 'BINEK', validStartTime: '07:00', validEndTime: '20:00', validDays: 'ALL', description: 'Gündüz abonelik 07:00-20:00 - Binek araç' },
    { name: 'Aylık Gündüz (07:00-20:00) - Büyük Araç', type: 'MONTHLY', price: 3000, unit: 'ay', sortOrder: 13, vehicleType: 'BUYUK', validStartTime: '07:00', validEndTime: '20:00', validDays: 'ALL', description: 'Gündüz abonelik 07:00-20:00 - Büyük araç' },
    { name: 'Aylık Gece (17:00-09:00) - Binek', type: 'MONTHLY', price: 1500, unit: 'ay', sortOrder: 14, vehicleType: 'BINEK', validStartTime: '17:00', validEndTime: '09:00', validDays: 'ALL', description: 'Gece abonelik 17:00-09:00 - Binek araç' },
    { name: 'Aylık Gece (17:00-09:00) - Büyük Araç', type: 'MONTHLY', price: 3000, unit: 'ay', sortOrder: 15, vehicleType: 'BUYUK', validStartTime: '17:00', validEndTime: '09:00', validDays: 'ALL', description: 'Gece abonelik 17:00-09:00 - Büyük araç' },
  ];

  // Yeni tarifeleri oluştur
  const allNew = [...hourlyTariffs, ...monthlyTariffs];
  const created = [];
  for (const t of allNew) {
    const c = await prisma.tariff.create({ data: t });
    created.push(c);
  }
  console.log(`${created.length} yeni tarife oluşturuldu`);

  // Varsayılan tarife (mevcut subscriber'ları buraya taşıyacağız)
  const defaultMonthly = created.find(t => t.name.includes('Tam Gün') && t.vehicleType === 'BINEK');

  // Eski tarifelere bağlı subscriber'ları varsayılan tarifeye taşı
  if (oldIds.length > 0 && defaultMonthly) {
    const updated = await prisma.subscriber.updateMany({
      where: { tariffId: { in: oldIds } },
      data: { tariffId: defaultMonthly.id },
    });
    if (updated.count > 0) {
      console.log(`${updated.count} abone varsayılan tarifeye (${defaultMonthly.name}) taşındı`);
    }
  }

  // Eski tarifelere bağlı vehicleLog'ları null'a çek (tariffId nullable)
  if (oldIds.length > 0) {
    await prisma.vehicleLog.updateMany({
      where: { tariffId: { in: oldIds } },
      data: { tariffId: null },
    });
  }

  // Eski tarife zaman kurallarını sil
  if (oldIds.length > 0) {
    await prisma.tariffTimeRule.deleteMany({
      where: { tariffId: { in: oldIds } },
    });
  }

  // Eski tarifeleri sil
  if (oldIds.length > 0) {
    const deleted = await prisma.tariff.deleteMany({
      where: { id: { in: oldIds } },
    });
    console.log(`${deleted.count} eski tarife silindi`);
  }

  console.log('\n✅ 2026 yılı ücret tarifesi başarıyla yüklendi.');
  console.log('\nÖzet:');
  console.log('─────────────────────────────────────');
  console.log('OTOPARK ÜCRET TARİFESİ');
  console.log('  0-15 dk:   Ücretsiz');
  console.log('  0-1 saat:  ₺40');
  console.log('  1-3 saat:  ₺60');
  console.log('  3-6 saat:  ₺80');
  console.log('  6-12 saat: ₺160');
  console.log('  12-24 saat:₺320');
  console.log('─────────────────────────────────────');
  console.log('AYLIK ABONELİK TARİFESİ');
  console.log('                    Binek    Büyük');
  console.log('  Tam Gün (24s):   ₺2.500   ₺4.000');
  console.log('  Gündüz (07-20):  ₺1.500   ₺3.000');
  console.log('  Gece (17-09):    ₺1.500   ₺3.000');
  console.log('─────────────────────────────────────');
}

main()
  .catch(e => { console.error('Hata:', e); process.exit(1); })
  .finally(() => prisma.$disconnect());
