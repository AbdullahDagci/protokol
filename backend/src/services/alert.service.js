/**
 * ParkNet - Operatör Uyarı Servisi (Kontrol Merkezi)
 *
 * Bariyer hatası, ödeme hatası, okunamayan plaka gibi sorunları
 * OperatorAlert tablosuna kaydeder ve Socket.IO ile kontrol merkezine bildirir.
 */

const { prisma } = require('../config/database');
const logger = require('../config/logger');

class AlertService {
  /**
   * Yeni uyarı oluştur ve kontrol merkezine bildir
   */
  static async createAlert({ branchId, type, severity = 'WARNING', title, details, plateNumber, cameraId, gateId }, io) {
    try {
      // Şube adını çek (TTS ve UI için)
      const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
      const branchName = branch?.name || '';

      // Aynı plaka + tip + şube için açık alert varsa tekrar oluşturma
      if (plateNumber) {
        const existing = await prisma.operatorAlert.findFirst({
          where: {
            plateNumber,
            type,
            branchId,
            status: { in: ['OPEN', 'CLAIMED'] },
          },
        });
        if (existing) {
          // Mevcut alert'i güncelle (son detayları yaz, zamanı tazele)
          const updated = await prisma.operatorAlert.update({
            where: { id: existing.id },
            data: { title, details, severity, cameraId, gateId, updatedAt: new Date() },
          });
          // Frontende bildir (ses + güncelleme için)
          io?.to('control-center').emit('operator-alert', {
            id: existing.id,
            branchId,
            branchName,
            type,
            severity,
            title,
            details,
            plateNumber,
            cameraId,
            gateId,
            status: existing.status,
            createdAt: existing.createdAt,
          });
          logger.info(`[Alert] Mevcut alert güncellendi: ${plateNumber} - ${type}`);
          return { ...updated, branchName };
        }
      }

      const alert = await prisma.operatorAlert.create({
        data: { branchId, type, severity, title, details, plateNumber, cameraId, gateId },
      });

      // Kontrol merkezindeki operatörlere bildir
      io?.to('control-center').emit('operator-alert', {
        id: alert.id,
        branchId,
        branchName,
        type,
        severity,
        title,
        details,
        plateNumber,
        cameraId,
        gateId,
        status: 'OPEN',
        createdAt: alert.createdAt,
      });

      logger.info(`[Alert] ${severity} - ${type}: ${title} (branch: ${branchId})`);
      return { ...alert, branchName };
    } catch (err) {
      // Alert oluşturma başarısız olursa mevcut akışı etkilemez
      logger.error(`[Alert] Oluşturma hatası: ${err.message}`);
      return null;
    }
  }

  /**
   * Uyarıyı sahiplen
   */
  static async claimAlert(alertId, userId, io) {
    const alert = await prisma.operatorAlert.update({
      where: { id: alertId },
      data: { status: 'CLAIMED', claimedBy: userId, claimedAt: new Date() },
    });

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });

    io?.to('control-center').emit('alert-claimed', {
      alertId,
      claimedBy: userId,
      claimedByName: user?.name || 'Bilinmeyen',
    });

    return alert;
  }

  /**
   * Uyarıyı çöz
   */
  static async resolveAlert(alertId, userId, resolution, io) {
    const alert = await prisma.operatorAlert.update({
      where: { id: alertId },
      data: { status: 'RESOLVED', resolvedBy: userId, resolvedAt: new Date(), resolution },
    });

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });

    io?.to('control-center').emit('alert-resolved', {
      alertId,
      plateNumber: alert.plateNumber,
      resolvedBy: userId,
      resolvedByName: user?.name || 'Bilinmeyen',
      resolution,
    });

    return alert;
  }

  /**
   * Açık ve sahiplenilmiş uyarıları getir
   */
  static async getOpenAlerts() {
    const alerts = await prisma.operatorAlert.findMany({
      where: { status: { in: ['OPEN', 'CLAIMED'] } },
      orderBy: [{ severity: 'asc' }, { createdAt: 'desc' }],
      take: 100,
    });
    // branchName ekle
    const branchIds = [...new Set(alerts.map(a => a.branchId))];
    const branches = await prisma.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } });
    const branchMap = Object.fromEntries(branches.map(b => [b.id, b.name]));
    return alerts.map(a => ({ ...a, branchName: branchMap[a.branchId] || '' }));
  }

  /**
   * Plaka veya vehicleLogId ile ilişkili açık uyarıları otomatik çöz
   * Ödeme başarılı olduğunda veya araç çıkış yaptığında çağrılır
   */
  static async autoResolveByPlate(plateNumber, resolution, io) {
    try {
      const openAlerts = await prisma.operatorAlert.findMany({
        where: {
          plateNumber,
          status: { in: ['OPEN', 'CLAIMED'] },
          type: { in: ['PAYMENT_FAILED', 'BARRIER_ERROR', 'FORCE_EXIT', 'ENTRY_DENIED'] },
        },
      });

      for (const alert of openAlerts) {
        await prisma.operatorAlert.update({
          where: { id: alert.id },
          data: { status: 'RESOLVED', resolvedAt: new Date(), resolution },
        });

        io?.to('control-center').emit('alert-resolved', {
          alertId: alert.id,
          plateNumber: alert.plateNumber,
          resolvedBy: 'SYSTEM',
          resolvedByName: 'Sistem',
          resolution,
        });
      }

      if (openAlerts.length > 0) {
        logger.info(`[Alert] ${openAlerts.length} uyarı otomatik çözüldü: ${plateNumber} - ${resolution}`);
      }
    } catch (err) {
      logger.error(`[Alert] autoResolveByPlate hatası: ${err.message}`);
    }
  }

  /**
   * 30 dakikadan eski çözülmemiş uyarıları otomatik kapat
   */
  static async expireOldAlerts() {
    const threshold = new Date(Date.now() - 30 * 60 * 1000);
    const result = await prisma.operatorAlert.updateMany({
      where: { status: 'OPEN', createdAt: { lt: threshold } },
      data: { status: 'RESOLVED', resolution: 'Otomatik süre aşımı (30dk)' },
    });
    if (result.count > 0) {
      logger.info(`[Alert] ${result.count} uyarı otomatik kapatıldı (süre aşımı)`);
    }
    return result;
  }

}

module.exports = { AlertService };
