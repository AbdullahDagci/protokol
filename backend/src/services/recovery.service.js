const { prisma } = require('../config/database');
const logger = require('../config/logger');
const { SystemLogService } = require('./systemLog.service');

/**
 * Takılı kalmış araç kayıtlarını düzeltir (sunucu açılışı + her gece 04:00).
 * Ödeme akışı olmadığından EXITING yalnız yarım kalmış çıkışlardır → EXITED.
 */
class RecoveryService {
  static async recoverStuckVehicles() {
    const now = new Date();
    let totalRecovered = 0;

    // 1. EXITING > 30dk → EXITED (çıkış işlemi yarıda kalmış)
    const stuckExiting = await prisma.vehicleLog.findMany({
      where: { status: 'EXITING', updatedAt: { lt: new Date(now - 30 * 60 * 1000) } },
      select: { id: true, plateNumber: true, entryTime: true, exitTime: true },
    });
    for (const v of stuckExiting) {
      const exitTime = v.exitTime || now;
      await prisma.vehicleLog.update({
        where: { id: v.id },
        data: { status: 'EXITED', exitTime, duration: Math.ceil((exitTime - v.entryTime) / 60000) },
      });
      logger.info(`[Recovery] ${v.plateNumber} EXITING → EXITED`);
      totalRecovered++;
    }

    // 2. ENTRY_PENDING > 10dk → CANCELLED
    const stuckEntry = await prisma.vehicleLog.updateMany({
      where: { status: 'ENTRY_PENDING', updatedAt: { lt: new Date(now - 10 * 60 * 1000) } },
      data: { status: 'CANCELLED' },
    });
    if (stuckEntry.count > 0) {
      logger.info(`[Recovery] ${stuckEntry.count} ENTRY_PENDING → CANCELLED`);
      totalRecovered += stuckEntry.count;
    }

    if (totalRecovered > 0) {
      SystemLogService.info('SYSTEM', `Takılı araç kurtarma: ${totalRecovered} kayıt düzeltildi`, { totalRecovered });
    }
    return totalRecovered;
  }
}

module.exports = { RecoveryService };
