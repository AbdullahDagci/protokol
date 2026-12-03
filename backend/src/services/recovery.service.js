const { prisma } = require('../config/database');
const logger = require('../config/logger');
const { SystemLogService } = require('./systemLog.service');

class RecoveryService {
  static async recoverStuckVehicles() {
    const now = new Date();
    let totalRecovered = 0;

    // 1. EXITING > 30dk → ödeme varsa EXITED, yoksa PAYMENT_PENDING
    // Prisma 1:1 ilişkisi: payment null ya da object — array değil
    const stuckExiting = await prisma.vehicleLog.findMany({
      where: { status: 'EXITING', updatedAt: { lt: new Date(now - 30 * 60 * 1000) } },
      include: { payment: true },
    });
    for (const v of stuckExiting) {
      const hasCompletedPayment = v.payment && v.payment.status === 'COMPLETED';
      const newStatus = hasCompletedPayment ? 'EXITED' : 'PAYMENT_PENDING';
      await prisma.vehicleLog.update({ where: { id: v.id }, data: { status: newStatus } });
      logger.info(`[Recovery] ${v.plateNumber} EXITING → ${newStatus}`);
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

    // 3. PAYMENT_PENDING + COMPLETED ödeme > 2 saat → EXITED
    const stuckPayment = await prisma.vehicleLog.findMany({
      where: {
        status: 'PAYMENT_PENDING',
        updatedAt: { lt: new Date(now - 2 * 60 * 60 * 1000) },
      },
      include: { payment: true },
    });
    for (const v of stuckPayment) {
      if (v.payment && v.payment.status === 'COMPLETED') {
        await prisma.vehicleLog.update({ where: { id: v.id }, data: { status: 'EXITED' } });
        logger.info(`[Recovery] ${v.plateNumber} PAYMENT_PENDING (ödemeli) → EXITED`);
        totalRecovered++;
      }
    }

    if (totalRecovered > 0) {
      SystemLogService.info('SYSTEM', `Sunucu başlangıç kurtarma: ${totalRecovered} takılı araç düzeltildi`, { totalRecovered });
    }
    return totalRecovered;
  }
}

module.exports = { RecoveryService };
