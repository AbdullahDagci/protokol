const { prisma } = require('../config/database');

class SystemLogService {
  /**
   * Veritabanına log yaz
   * @param {string} category - VEHICLE, BLACKLIST, SYSTEM
   * @param {string} level - INFO, WARN, ERROR
   * @param {string} message - Log mesajı
   * @param {object} [details] - Ek veri (plaka, şube vb.)
   * @param {object} [opts] - { userId, branchId }
   */
  static async log(category, level, message, details = null, opts = {}) {
    try {
      await prisma.systemLog.create({
        data: {
          category,
          level,
          message,
          details,
          userId: opts.userId || null,
          branchId: opts.branchId || null,
          action: opts.action || null,
          entityType: opts.entityType || null,
          entityId: opts.entityId || null,
          ipAddress: opts.ipAddress || null,
        },
      });
    } catch (err) {
      // Log yazma hatası ana işlemi bloke etmemeli
      console.error('SystemLog yazma hatası:', err.message);
    }
  }

  static async info(category, message, details, opts) {
    return SystemLogService.log(category, 'INFO', message, details, opts);
  }

  static async warn(category, message, details, opts) {
    return SystemLogService.log(category, 'WARN', message, details, opts);
  }

  static async error(category, message, details, opts) {
    return SystemLogService.log(category, 'ERROR', message, details, opts);
  }

  /**
   * Logları sorgula (filtreleme + sayfalama)
   */
  static async query({ category, level, startDate, endDate, action, entityType, entityId, limit = 50, offset = 0 }) {
    const where = {};
    if (category) where.category = category;
    if (level) where.level = level;
    if (action) where.action = action;
    if (entityType) where.entityType = entityType;
    if (entityId) where.entityId = entityId;
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    const [logs, total] = await Promise.all([
      prisma.systemLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.systemLog.count({ where }),
    ]);

    return { logs, total };
  }
}

module.exports = { SystemLogService };
