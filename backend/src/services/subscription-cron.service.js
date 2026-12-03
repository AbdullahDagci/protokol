const { prisma } = require('../config/database');
const { sendSms } = require('./sms.service');
const logger = require('../config/logger');

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

class SubscriptionCronService {
  /**
   * Süresi dolan abonelikleri kontrol et ve durumlarını güncelle
   */
  static async checkExpiringSubscriptions() {
    const now = new Date();

    // Süresi dolmuş aktif abonelikleri expire yap
    const expired = await prisma.subscriber.updateMany({
      where: {
        status: 'ACTIVE',
        endDate: { lt: now },
        autoRenew: false,
      },
      data: { status: 'EXPIRED' },
    });

    if (expired.count > 0) {
      logger.info(`${expired.count} aboneliğin süresi doldu`);
    }

    // SMS hatırlatmaları gönder
    await this.sendExpiryReminders();

    // Otomatik yenileme aktif olanları yenile
    const autoRenew = await prisma.subscriber.findMany({
      where: {
        status: 'ACTIVE',
        endDate: { lt: now },
        autoRenew: true,
      },
      include: { tariff: true },
    });

    for (const sub of autoRenew) {
      try {
        const { PaymentService } = require('./payment.service');
        await PaymentService.chargeSubscription(sub.id);
        logger.info(`Otomatik yenileme: ${sub.name} (${sub.plateNumber})`);
      } catch (err) {
        logger.error(`Otomatik yenileme başarısız: ${sub.name} - ${err.message}`);
        await prisma.subscriber.update({
          where: { id: sub.id },
          data: { status: 'EXPIRED' },
        });
      }
    }
  }

  /**
   * Abonelik bitiş hatırlatma SMS'leri gönder
   * - 7 gün kala: 1. hatırlatma (reminderCount 0 → 1)
   * - 2 gün kala: 2. hatırlatma (reminderCount 1 → 2)
   */
  static async sendExpiryReminders() {
    const now = new Date();

    // 1. hatırlatma: 7 gün kala (henüz hatırlatma gönderilmemiş)
    const sevenDaysFromNow = new Date();
    sevenDaysFromNow.setDate(sevenDaysFromNow.getDate() + 7);

    const firstReminder = await prisma.subscriber.findMany({
      where: {
        status: 'ACTIVE',
        endDate: { gte: now, lte: sevenDaysFromNow },
        reminderCount: 0,
        phone: { not: null },
      },
      include: { branch: { select: { name: true } }, tariff: { select: { name: true, price: true } } },
    });

    // SMS'leri 5'erli batch halinde paralel gönder (sıralı N+1 yerine)
    const BATCH = 5;
    for (let i = 0; i < firstReminder.length; i += BATCH) {
      const batch = firstReminder.slice(i, i + BATCH);
      await Promise.allSettled(batch.map(async (sub) => {
        const daysLeft = Math.ceil((new Date(sub.endDate) - now) / (1000 * 60 * 60 * 24));
        const renewLink = `${FRONTEND_URL}/abone-kayit`;
        const price = sub.isStaff ? (Number(sub.tariff.price) * 0.75).toFixed(0) : Number(sub.tariff.price).toFixed(0);
        const message = `Sayin ${sub.name}, ${sub.branch.name} aboneliginizin bitmesine ${daysLeft} gun kaldi. Aboneliginizi yenilemek icin: ${renewLink} Tarife: ${sub.tariff.name} - ${price} TL`;

        const result = await sendSms(sub.phone, message);
        if (result.success) {
          await prisma.subscriber.update({
            where: { id: sub.id },
            data: { reminderCount: 1, lastReminderAt: new Date() },
          });
          logger.info(`[Hatırlatma] 1. SMS gönderildi: ${sub.plateNumber} (${daysLeft} gün kaldı)`);
        }
      }));
    }

    // 2. hatırlatma: 2 gün kala (sadece 1 hatırlatma gönderilmiş)
    const twoDaysFromNow = new Date();
    twoDaysFromNow.setDate(twoDaysFromNow.getDate() + 2);

    const secondReminder = await prisma.subscriber.findMany({
      where: {
        status: 'ACTIVE',
        endDate: { gte: now, lte: twoDaysFromNow },
        reminderCount: 1,
        phone: { not: null },
      },
      include: { branch: { select: { name: true } }, tariff: { select: { name: true, price: true } } },
    });

    for (let i = 0; i < secondReminder.length; i += BATCH) {
      const batch = secondReminder.slice(i, i + BATCH);
      await Promise.allSettled(batch.map(async (sub) => {
        const daysLeft = Math.ceil((new Date(sub.endDate) - now) / (1000 * 60 * 60 * 24));
        const renewLink = `${FRONTEND_URL}/abone-kayit`;
        const price = sub.isStaff ? (Number(sub.tariff.price) * 0.75).toFixed(0) : Number(sub.tariff.price).toFixed(0);
        const message = `Sayin ${sub.name}, ${sub.branch.name} aboneliginiz ${daysLeft} gun icinde sona erecektir. Yenilemezseniz aboneliginiz iptal olacaktir. Yenilemek icin: ${renewLink}`;

        const result = await sendSms(sub.phone, message);
        if (result.success) {
          await prisma.subscriber.update({
            where: { id: sub.id },
            data: { reminderCount: 2, lastReminderAt: new Date() },
          });
          logger.info(`[Hatırlatma] 2. SMS gönderildi: ${sub.plateNumber} (${daysLeft} gün kaldı)`);
        }
      }));
    }

    const totalSent = firstReminder.length + secondReminder.length;
    if (totalSent > 0) {
      logger.info(`[Hatırlatma] Toplam ${totalSent} hatırlatma SMS'i gönderildi`);
    }
  }

  /**
   * Doluluk istatistiklerini Redis'e cache'le
   */
  static async cacheOccupancyStats() {
    try {
      const { getRedis } = require('../config/redis');
      const redis = getRedis();

      // Tek groupBy sorgusu — N+1 yerine 2 sorgu (branches + groupBy)
      const [branches, occupancyCounts] = await Promise.all([
        prisma.branch.findMany({ where: { isActive: true } }),
        prisma.vehicleLog.groupBy({
          by: ['branchId'],
          where: { status: 'PARKED' },
          _count: { id: true },
        }),
      ]);

      const countMap = new Map(occupancyCounts.map(c => [c.branchId, c._count.id]));
      const pipeline = redis.pipeline();
      for (const branch of branches) {
        const occupied = countMap.get(branch.id) || 0;
        pipeline.set(
          `occupancy:${branch.id}`,
          JSON.stringify({
            branchId: branch.id,
            capacity: branch.capacity,
            occupied,
            available: branch.capacity - occupied,
            percentage: branch.capacity > 0 ? Math.round((occupied / branch.capacity) * 100) : 0,
            updatedAt: new Date().toISOString(),
          }),
          'EX',
          3600
        );
      }
      await pipeline.exec();

      logger.debug('Doluluk istatistikleri cache\'lendi');
    } catch (err) {
      logger.error('Cache hatası:', err.message);
    }
  }
}

module.exports = { SubscriptionCronService };
