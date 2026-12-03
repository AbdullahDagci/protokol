// ============================================================
// exemption.service.js
// ExemptionType tablosundan dinamik freeMinutes çözümleme yardımcıları
// ============================================================
const { prisma } = require('../config/database');

// FreePlate whitelist: exemptionTypeId bağlıysa onun freeMinutes'ını uygula,
// bağlı değilse tam muafiyet (isFree=true).
async function getFreePlateDiscount(freePlateRecord) {
  if (!freePlateRecord) return { isFree: false, freeMinutes: 0 };
  // exemptionType ilişkisi include edilmişse direkt kullan
  const et = freePlateRecord.exemptionType;
  if (et && et.freeMinutes > 0) {
    return { isFree: false, freeMinutes: et.freeMinutes };
  }
  // exemptionTypeId var ama include edilmemişse DB'den çek
  if (freePlateRecord.exemptionTypeId && !et) {
    const etFromDb = await prisma.exemptionType.findUnique({ where: { id: freePlateRecord.exemptionTypeId } });
    if (etFromDb && etFromDb.freeMinutes > 0) {
      return { isFree: false, freeMinutes: etFromDb.freeMinutes };
    }
  }
  return { isFree: true, freeMinutes: 0 };
}

// Operatör beyanı için: code veya id ile aktif ExemptionType'ı döner
async function resolveExemption(input) {
  if (!input) return null;
  const where = typeof input === 'string' && /^[0-9a-f-]{36}$/i.test(input)
    ? { id: input }
    : { code: String(input).toUpperCase().replace(/\s+/g, '_').trim() };
  return prisma.exemptionType.findFirst({ where: { ...where, isActive: true } });
}

module.exports = { getFreePlateDiscount, resolveExemption };
