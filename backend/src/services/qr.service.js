const QRCode = require('qrcode');
const jwt = require('jsonwebtoken');
const logger = require('../config/logger');

const QR_SECRET = process.env.JWT_SECRET; // Aynı secret kullanılıyor

class QRService {
  /**
   * Giriş QR kodu üret
   */
  static async generateEntryQR(mobileUserId, plateNumber, branchId) {
    const token = jwt.sign(
      { type: 'qr_entry', mobileUserId, plateNumber, branchId },
      QR_SECRET,
      { expiresIn: '5m' }
    );
    const qrData = `parknet:entry:${token}`;
    const qrImage = await QRCode.toDataURL(qrData, { width: 300, margin: 2 });
    return { token, qrImage, expiresIn: 300 };
  }

  /**
   * Çıkış QR kodu üret
   */
  static async generateExitQR(mobileUserId, plateNumber, vehicleLogId) {
    const token = jwt.sign(
      { type: 'qr_exit', mobileUserId, plateNumber, vehicleLogId },
      QR_SECRET,
      { expiresIn: '10m' }
    );
    const qrData = `parknet:exit:${token}`;
    const qrImage = await QRCode.toDataURL(qrData, { width: 300, margin: 2 });
    return { token, qrImage, expiresIn: 600 };
  }

  /**
   * QR kodu doğrula
   */
  static verifyQR(token) {
    try {
      return jwt.verify(token, QR_SECRET);
    } catch (err) {
      throw new Error('Geçersiz veya süresi dolmuş QR kod');
    }
  }
}

module.exports = { QRService };
