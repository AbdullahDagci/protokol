const { prisma } = require('../config/database');
const logger = require('../config/logger');

class CarWashService {
  static async createDiscount({ plateNumber, branchId, freeMinutes = 120, createdBy, notes }) {
    const plate = plateNumber.replace(/\s/g, '').toUpperCase();

    // Aynı plaka+şube için aktif kayıt var mı?
    const existing = await prisma.carWashDiscount.findFirst({
      where: {
        plateNumber: { equals: plate, mode: 'insensitive' },
        branchId,
        status: 'ACTIVE',
        expiresAt: { gt: new Date() },
      },
    });
    if (existing) {
      throw new Error('Bu plaka için zaten aktif bir araç yıkama indirimi mevcut');
    }

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 saat

    const discount = await prisma.carWashDiscount.create({
      data: {
        plateNumber: plate,
        branchId,
        freeMinutes,
        createdBy,
        expiresAt,
        notes,
      },
      include: { branch: { select: { name: true } } },
    });

    logger.info(`Araç yıkama indirimi oluşturuldu: ${plate} (${discount.branch.name}, ${freeMinutes} dk)`);
    return discount;
  }

  static async findActiveDiscount(plateNumber, branchId) {
    const plate = plateNumber.replace(/\s/g, '');
    return prisma.carWashDiscount.findFirst({
      where: {
        plateNumber: { equals: plate, mode: 'insensitive' },
        branchId,
        status: 'ACTIVE',
        expiresAt: { gt: new Date() },
      },
    });
  }

  static async applyDiscount(discountId, vehicleLogId) {
    return prisma.carWashDiscount.update({
      where: { id: discountId },
      data: {
        status: 'USED',
        usedAt: new Date(),
        vehicleLogId,
      },
    });
  }

  static async cancelDiscount(discountId) {
    return prisma.carWashDiscount.update({
      where: { id: discountId },
      data: { status: 'CANCELLED' },
    });
  }

  static async listDiscounts({ branchId, status, startDate, endDate, page = 1, limit = 50 }) {
    const where = {};
    if (branchId) where.branchId = branchId;
    if (status) where.status = status;
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    const [data, total] = await Promise.all([
      prisma.carWashDiscount.findMany({
        where,
        include: { branch: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.carWashDiscount.count({ where }),
    ]);

    return { data, total, page, limit };
  }

  static async expireOldDiscounts() {
    const result = await prisma.carWashDiscount.updateMany({
      where: {
        status: 'ACTIVE',
        expiresAt: { lt: new Date() },
      },
      data: { status: 'EXPIRED' },
    });
    if (result.count > 0) {
      logger.info(`${result.count} araç yıkama indirimi süresi doldu`);
    }
    return result.count;
  }
}

module.exports = { CarWashService };
