/**
 * ParkNet — Push Notification Servisi (Expo Push API + Socket.IO fallback)
 */

const { Expo } = require('expo-server-sdk');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

const expo = new Expo();

// Socket.IO instance — server.js'den set edilir
let _io = null;

class PushService {
  static setIO(io) {
    _io = io;
  }

  /**
   * Tek bir kullanıcıya bildirim gönder
   */
  static async sendToUser(mobileUserId, title, body, data = {}) {
    try {
      const user = await prisma.mobileUser.findUnique({
        where: { id: mobileUserId },
        select: { pushToken: true },
      });
      if (!user?.pushToken || !Expo.isExpoPushToken(user.pushToken)) return;

      await PushService.send([user.pushToken], title, body, data);
    } catch (err) {
      logger.error(`[Push] sendToUser hatası: ${err.message}`);
    }
  }

  /**
   * Plakaya sahip tüm mobil kullanıcılara bildirim gönder
   * Expo Push token varsa push, yoksa socket.io ile gönderir
   */
  static async sendToPlate(plateNumber, title, body, data = {}) {
    try {
      const plate = plateNumber.toUpperCase().replace(/\s/g, '');
      const users = await prisma.mobileUser.findMany({
        where: {
          plates: { has: plate },
          isActive: true,
        },
        select: { id: true, pushToken: true },
      });

      if (users.length === 0) return;

      // Expo Push — token'ı olan kullanıcılar
      const tokens = users
        .map(u => u.pushToken)
        .filter(t => t && Expo.isExpoPushToken(t));

      if (tokens.length > 0) {
        await PushService.send(tokens, title, body, data);
        logger.info(`[Push] ${plate} → ${tokens.length} kullanıcıya push gönderildi: ${title}`);
      }

      // Socket.IO — tüm kullanıcılara (uygulama açıksa alır)
      if (_io) {
        for (const user of users) {
          _io.to(`mobile:${user.id}`).emit('mobile-notification', { title, body, data });
        }
        logger.info(`[Push] ${plate} → ${users.length} kullanıcıya socket bildirim gönderildi: ${title}`);
      }
    } catch (err) {
      logger.error(`[Push] sendToPlate hatası: ${err.message}`);
    }
  }

  /**
   * Token listesine bildirim gönder
   */
  static async send(tokens, title, body, data = {}) {
    const messages = tokens.map(token => ({
      to: token,
      sound: 'default',
      title,
      body,
      data,
      priority: 'high',
    }));

    const chunks = expo.chunkPushNotifications(messages);
    for (const chunk of chunks) {
      try {
        const tickets = await expo.sendPushNotificationsAsync(chunk);
        for (let i = 0; i < tickets.length; i++) {
          if (tickets[i].status === 'error' && tickets[i].details?.error === 'DeviceNotRegistered') {
            PushService.removeToken(chunk[i].to).catch(() => {});
          }
        }
      } catch (err) {
        logger.error(`[Push] Gönderim hatası: ${err.message}`);
      }
    }
  }

  /**
   * Geçersiz token'ı DB'den kaldır
   */
  static async removeToken(token) {
    await prisma.mobileUser.updateMany({
      where: { pushToken: token },
      data: { pushToken: null },
    });
  }

  // ========== HAZIR BİLDİRİM ŞABLONLARI ==========

  /** Araç girişi */
  static async notifyEntry(plateNumber, branchName) {
    await PushService.sendToPlate(
      plateNumber,
      'Araç Girişi',
      `${plateNumber} plakalı aracınız ${branchName} otoparkına giriş yaptı.`,
      { type: 'entry', plateNumber, branchName }
    );
  }

  /** Araç çıkışı */
  static async notifyExit(plateNumber, branchName, amount) {
    const msg = amount > 0
      ? `${plateNumber} plakalı aracınız ${branchName} otoparkından çıkış yaptı. Ücret: ₺${amount}`
      : `${plateNumber} plakalı aracınız ${branchName} otoparkından çıkış yaptı.`;
    await PushService.sendToPlate(
      plateNumber,
      'Araç Çıkışı',
      msg,
      { type: 'exit', plateNumber, branchName, amount }
    );
  }

  /** Ödeme başarısız */
  static async notifyPaymentFailed(plateNumber, branchName, amount) {
    await PushService.sendToPlate(
      plateNumber,
      'Ödeme Alınamadı',
      `${plateNumber} — ${branchName} otoparkında ₺${amount} tutarında ödemeniz alınamadı. Mobil uygulamadan ödeme yapabilirsiniz.`,
      { type: 'payment_failed', plateNumber, branchName, amount }
    );
  }

  /** Ödeme başarılı */
  static async notifyPaymentSuccess(plateNumber, branchName, amount) {
    await PushService.sendToPlate(
      plateNumber,
      'Ödeme Başarılı',
      `${plateNumber} — ₺${amount} ödemeniz alındı. ${branchName}`,
      { type: 'payment_success', plateNumber, branchName, amount }
    );
  }

  /** Abonelik onaylandı */
  static async notifySubscriptionApproved(plateNumber, branchName) {
    await PushService.sendToPlate(
      plateNumber,
      'Abonelik Onaylandı',
      `${plateNumber} — ${branchName} abonelik başvurunuz onaylandı. Ödeme yapabilirsiniz.`,
      { type: 'subscription_approved', plateNumber, branchName }
    );
  }

  /** Abonelik süresi dolacak */
  static async notifySubscriptionExpiring(plateNumber, branchName, daysLeft) {
    await PushService.sendToPlate(
      plateNumber,
      'Abonelik Süresi Dolacak',
      `${plateNumber} — ${branchName} aboneliğinizin süresinin dolmasına ${daysLeft} gün kaldı. Yenilemek için uygulamayı açın.`,
      { type: 'subscription_expiring', plateNumber, branchName, daysLeft }
    );
  }
}

module.exports = { PushService };
