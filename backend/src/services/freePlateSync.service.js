// ============================================================
// freePlateSync.service.js — servisten (MİBOS) eklenen KURUM kayıtlarını periyodik güncel tutar
//
// Eşleştirme: FreePlate.externalId = servis "numara". Güncellenen alanlar: plaka, sürücü, firma,
// daire başkanlığı/müdürlük, araç bilgisi, araç türü.
// Kurallar:
//  - Servis değeri boşsa yerel değer korunur (kısmi/eksik veri kaydı silmesin).
//  - Servisten silinen araç otomatik pasife ALINMAZ; yalnız özet kaydında sayılır.
//  - Servise ulaşılamazsa veya liste olağandışı küçükse hiçbir şey değiştirilmez.
//  - Plaka değişirse kameralarda eski plaka whitelist'ten çıkarılır, yenisi eklenir.
// ============================================================
const { prisma } = require('../config/database');
const logger = require('../config/logger');
const mibos = require('./mibos.service');
const audit = require('./freePlateAudit.service');
const { HikvisionISAPI } = require('./hikvision.service');

const MIN_RECORDS = 50; // servis bunun altında kayıt dönerse bozuk sayılır
// Bir turda bu orandan/sayıdan fazla araç birden 'serviste yok' çıkarsa servis yanıtı hatalı sayılır, pasife alma yapılmaz.
const MAX_DEACTIVATE_RATIO = 0.25;
const MAX_DEACTIVATE_FLOOR = 10;

/** Servisten ekleme yalnız Protokol şubesinde: PROTOKOL_BRANCH_ID, yoksa adında "protokol" geçen aktif şube. */
async function getServiceBranch() {
  const id = process.env.PROTOKOL_BRANCH_ID;
  if (id) return prisma.branch.findUnique({ where: { id }, select: { id: true, name: true } });
  return prisma.branch.findFirst({
    where: { isActive: true, name: { contains: 'protokol', mode: 'insensitive' } },
    select: { id: true, name: true },
  });
}

async function removeFromWhitelist(branchId, plate) {
  const cameras = await prisma.camera.findMany({ where: { isActive: true, branchId } });
  for (const camera of cameras) {
    try { await new HikvisionISAPI(camera).removeFromWhitelist(plate); }
    catch (err) { logger.warn(`Whitelist silme başarısız (${camera.ipAddress}): ${err.message}`); }
  }
}

async function updateWhitelist(branchId, oldPlate, newPlate, name) {
  const cameras = await prisma.camera.findMany({ where: { isActive: true, branchId } });
  for (const camera of cameras) {
    const isapi = new HikvisionISAPI(camera);
    try { await isapi.removeFromWhitelist(oldPlate); } catch (err) { logger.warn(`Whitelist silme başarısız (${camera.ipAddress}): ${err.message}`); }
    try { await isapi.addToWhitelist(newPlate, name); } catch (err) { logger.warn(`Whitelist ekleme başarısız (${camera.ipAddress}): ${err.message}`); }
  }
}

/**
 * Eşitleme. Dönüş: { updated, linked, deactivated, unchanged, missing, conflicts, total } veya { skipped: 'neden' }
 * @param {object} actor  { userId, ip } — cron'da boş
 */
async function syncFromService(actor = {}) {
  if (!mibos.isConfigured()) return { skipped: 'Servis ayarlı değil (MIBOS_USER/MIBOS_PASS)' };

  let records;
  try { records = await mibos.getAllRecords({ force: true }); }
  catch (err) { return { skipped: `Servise ulaşılamadı: ${err.message}` }; }
  if (!records || records.length < MIN_RECORDS) return { skipped: `Servis listesi beklenenden küçük (${records ? records.length : 0})` };

  const byId = new Map(records.map((r) => [r.externalId, r]));
  const rows = await prisma.freePlate.findMany({
    where: { externalId: { not: null }, isActive: true },
    include: { branch: { select: { id: true, name: true } } },
  });

  const known = mibos.getKnownIds();
  const toDeactivate = []; // serviste artık olmayan kayıtlar
  let updated = 0, unchanged = 0, missing = 0, conflicts = 0;
  const changes = []; // özet kaydı için

  for (const row of rows) {
    const rec = byId.get(row.externalId);
    if (!rec) {
      // Servis numarası servisin döndürdüğü hiçbir kayıtta yoksa araç servisten kalkmıştır.
      // (Numara listede olup yalnız plaka tekrarı yüzünden elendiyse kaldırılmış sayılmaz.)
      if (known && !known.has(row.externalId)) { missing++; toDeactivate.push(row); }
      continue;
    }

    const data = {};
    if (rec.plateNumber && rec.plateNumber !== row.plateNumber) data.plateNumber = rec.plateNumber;
    if (rec.driver && rec.driver !== row.name) data.name = rec.driver;
    if (rec.firm && rec.firm !== row.firm) data.firm = rec.firm;
    if (rec.department && rec.department !== row.department) data.department = rec.department;
    if (rec.vehicleInfo && rec.vehicleInfo !== row.vehicleInfo) data.vehicleInfo = rec.vehicleInfo;
    if (rec.vehicleKind !== null && rec.vehicleKind !== undefined && rec.vehicleKind !== row.vehicleKind) data.vehicleKind = rec.vehicleKind;

    if (!Object.keys(data).length) { unchanged++; continue; }

    // Plaka değiştiyse aynı şubede başka aktif kayıtla çakışmamalı
    if (data.plateNumber) {
      const dup = await prisma.freePlate.findFirst({
        where: { id: { not: row.id }, branchId: row.branchId, isActive: true, plateNumber: { equals: data.plateNumber, mode: 'insensitive' } },
        select: { id: true },
      });
      if (dup) { conflicts++; delete data.plateNumber; if (!Object.keys(data).length) continue; }
    }

    const after = await prisma.freePlate.update({
      where: { id: row.id }, data, include: { branch: { select: { id: true, name: true } } },
    });
    updated++;
    audit.syncUpdated(actor, row, after);
    changes.push(after.plateNumber);
    if (data.plateNumber || data.name) {
      updateWhitelist(row.branchId, row.plateNumber, after.plateNumber, after.name).catch(() => {});
    }
  }

  // Eski kayıtlar: servis numarası, Grup ve Referansı olmayan (Şahıs özelliği eklenmeden önceki) Protokol şubesi kayıtları plakadan eşleştirilir.
  // Plakası serviste bulunan kayıt Kurum'a çevrilir, servis numarasıyla bağlanır ve bilgileri doldurulur.
  // Serviste bulunmayanlar (gerçek şahıs kayıtları) olduğu gibi kalır.
  let linked = 0;
  const branch = await getServiceBranch();
  if (branch) {
    const byPlate = new Map(records.map((r) => [r.plateNumber, r]));
    const legacy = await prisma.freePlate.findMany({
      // Grup/Referans dolu kayıtlar bilerek girilmiş Şahıs kayıtlarıdır, asla Kurum'a çevrilmez.
      where: { branchId: branch.id, isActive: true, externalId: null, ownerType: 'SAHIS', personGroup: null, reference: null },
      include: { branch: { select: { id: true, name: true } } },
    });
    const taken = new Set(rows.map((r) => r.externalId)); // aynı servis kaydına iki kayıt bağlanmasın
    for (const row of legacy) {
      const rec = byPlate.get(String(row.plateNumber || '').toUpperCase().replace(/\s/g, ''));
      if (!rec || taken.has(rec.externalId)) continue;
      taken.add(rec.externalId);
      const data = { ownerType: 'KURUM', externalId: rec.externalId, personGroup: null };
      if (rec.driver) data.name = rec.driver;
      if (rec.firm) data.firm = rec.firm;
      if (rec.department) data.department = rec.department;
      if (rec.vehicleInfo) data.vehicleInfo = rec.vehicleInfo;
      if (rec.vehicleKind !== null && rec.vehicleKind !== undefined) data.vehicleKind = rec.vehicleKind;
      const after = await prisma.freePlate.update({ where: { id: row.id }, data, include: { branch: { select: { id: true, name: true } } } });
      linked++;
      audit.syncUpdated(actor, row, after);
      changes.push(after.plateNumber);
      if (data.name && data.name !== row.name) updateWhitelist(row.branchId, row.plateNumber, after.plateNumber, after.name).catch(() => {});
    }
  }

  // Servisten kalkan araçlar pasife alınır (kayıt silinmez; geçmiş ve denetim izi korunur).
  let deactivated = 0, deactivationSkipped = false;
  if (toDeactivate.length) {
    const limit = Math.max(MAX_DEACTIVATE_FLOOR, Math.ceil(rows.length * MAX_DEACTIVATE_RATIO));
    if (toDeactivate.length > limit) {
      deactivationSkipped = true;
      logger.warn(`[MİBOS Eşitleme] ${toDeactivate.length} araç birden serviste yok göründü (sınır ${limit}); servis yanıtı şüpheli, pasife alma yapılmadı`);
    } else {
      for (const row of toDeactivate) {
        const after = await prisma.freePlate.update({
          where: { id: row.id }, data: { isActive: false }, include: { branch: { select: { id: true, name: true } } },
        });
        deactivated++;
        audit.syncDeactivated(actor, row, after);
        removeFromWhitelist(row.branchId, row.plateNumber).catch(() => {});
      }
    }
  }

  const result = { updated, linked, deactivated, deactivationSkipped, unchanged, missing, conflicts, total: rows.length };
  if (updated || linked || deactivated || missing || conflicts) audit.syncSummary(actor, result, changes);
  logger.info(`[MİBOS Eşitleme] ${JSON.stringify(result)}`);
  return result;
}

module.exports = { syncFromService, getServiceBranch };
