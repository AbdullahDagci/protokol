// ============================================================
// freePlateAudit.service.js — İzinli plaka denetim kaydı (kim, ne zaman, neyi, eski → yeni)
// Kayıtlar system_logs tablosuna category='AUDIT' ile yazılır; Loglar sayfasında "Denetim" olarak görünür.
// Yazma hatası ana işlemi bozmaz (SystemLogService hatayı yutar).
// ============================================================
const { SystemLogService } = require('./systemLog.service');

const KIND = { 0: 'Kurum Aracı', 1: 'Kiralık Araç', 2: 'Şirket Aracı' };
const OWNER = { KURUM: 'Kurum', SAHIS: 'Şahıs' };

// [alan, görünen ad, değer okuyucu]
const FIELDS = [
  ['plateNumber', 'Plaka', (r) => r.plateNumber],
  ['name', 'Sürücü', (r) => r.name],
  ['ownerType', 'Tür', (r) => OWNER[r.ownerType] || r.ownerType],
  ['firm', 'Firma', (r) => r.firm],
  ['department', 'Daire Başkanlığı / Müdürlük', (r) => r.department],
  ['vehicleKind', 'Araç Türü', (r) => (r.vehicleKind === null || r.vehicleKind === undefined ? '' : KIND[r.vehicleKind])],
  ['vehicleInfo', 'Araç Bilgisi', (r) => r.vehicleInfo],
  ['personGroup', 'Grup', (r) => r.personGroup],
  ['reference', 'Referans', (r) => r.reference],
  ['description', 'Açıklama', (r) => r.description],
  ['branch', 'Şube', (r) => r.branch?.name],
  ['isActive', 'Durum', (r) => (r.isActive ? 'Aktif' : 'Pasif')],
];

const norm = (v) => (v === null || v === undefined ? '' : String(v));

/** Kaydın okunur görüntüsü (boş alanlar atlanır). */
function snapshot(row) {
  const out = {};
  for (const [, label, get] of FIELDS) {
    const v = norm(get(row));
    if (v !== '') out[label] = v;
  }
  return out;
}

/** Yalnız değişen alanlar: { "Sürücü": { eski, yeni } } */
function diff(before, after) {
  const out = {};
  for (const [, label, get] of FIELDS) {
    const o = norm(get(before));
    const n = norm(get(after));
    if (o !== n) out[label] = { eski: o || '(boş)', yeni: n || '(boş)' };
  }
  return out;
}

function write(req, { action, message, details, branchId = null, entityId = null }) {
  return SystemLogService.info('AUDIT', message, details, {
    userId: req.user?.id, branchId, action, entityType: 'FreePlate', entityId, ipAddress: req.ip,
  });
}

/** Otomatik servis eşitlemesi: kullanıcı yok (cron) ya da eşitlemeyi başlatan kullanıcı. */
function writeSync(actor, { message, details, branchId = null, entityId = null, action }) {
  return SystemLogService.info('AUDIT', message, details, {
    userId: actor?.userId || undefined, branchId, action, entityType: 'FreePlate', entityId, ipAddress: actor?.ip,
  });
}

module.exports = {
  syncUpdated: (actor, before, after) => {
    const changes = diff(before, after);
    const fields = Object.keys(changes);
    if (!fields.length) return null;
    return writeSync(actor, {
      action: 'SYNC', message: `Servis eşitlemesi: ${after.plateNumber} güncellendi (${fields.join(', ')})`,
      details: { kaynak: 'MİBOS servis eşitlemesi', plaka: after.plateNumber, degisiklikler: changes }, branchId: after.branchId, entityId: after.id,
    });
  },

  syncDeactivated: (actor, before, after) => writeSync(actor, {
    action: 'SYNC', message: `Servis eşitlemesi: ${after.plateNumber} servisten kalktığı için pasife alındı`,
    details: { kaynak: 'MİBOS servis eşitlemesi', plaka: after.plateNumber, degisiklikler: { Durum: { eski: 'Aktif', yeni: 'Pasif' } }, sebep: 'Araç serviste artık yok' },
    branchId: after.branchId, entityId: after.id,
  }),

  syncSummary: (actor, r, plates) => writeSync(actor, {
    action: 'SYNC',
    message: `Servis eşitlemesi: ${r.updated} güncellendi, ${r.linked || 0} eski kayıt servisle eşleştirildi, ${r.deactivated || 0} serviste olmadığı için pasife alındı${r.deactivationSkipped ? " (servis yanıtı şüpheli, pasife alma atlandı)" : ""}, ${r.conflicts} plaka çakışması`,
    details: { kaynak: 'MİBOS servis eşitlemesi', ...r, guncellenenPlakalar: plates.slice(0, 200) },
  }),

  created: (req, row) => write(req, {
    action: 'CREATE', message: `İzinli plaka eklendi: ${row.plateNumber}`,
    details: { kayit: snapshot(row) }, branchId: row.branchId, entityId: row.id,
  }),

  updated: (req, before, after) => {
    const changes = diff(before, after);
    const fields = Object.keys(changes);
    if (!fields.length) return null; // değişiklik yok → kayıt yok
    return write(req, {
      action: 'UPDATE', message: `İzinli plaka güncellendi: ${after.plateNumber} (${fields.join(', ')})`,
      details: { plaka: after.plateNumber, degisiklikler: changes }, branchId: after.branchId, entityId: after.id,
    });
  },

  deleted: (req, row) => write(req, {
    action: 'DELETE', message: `İzinli plaka silindi: ${row.plateNumber}`,
    details: { silinenKayit: snapshot(row) }, branchId: row.branchId, entityId: row.id,
  }),

  /** Toplu işlem (servisten ekleme / toplu import): tek özet kaydı + eklenen plakalar */
  bulk: (req, { source, branchId, branchName, plates, skipped }) => write(req, {
    action: 'CREATE', message: `${source}: ${plates.length} izinli plaka eklendi${branchName ? ` (${branchName})` : ''}`,
    details: { kaynak: source, eklenen: plates.length, atlanan: skipped || 0, plakalar: plates }, branchId,
  }),
};
