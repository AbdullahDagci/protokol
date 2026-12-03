const net = require('net');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

class LedDisplayService {
  /**
   * Kapının LED tabelasına mesaj gönder
   */
  static async sendMessage(gateId, message) {
    const gate = await prisma.gate.findUnique({
      where: { id: gateId },
      select: { ledDisplayIp: true, ledDisplayPort: true, ledDisplayType: true, name: true },
    });
    if (!gate?.ledDisplayIp) return;

    return this._sendTcp(gate.ledDisplayIp, gate.ledDisplayPort || 5005, message, gate.name);
  }

  /**
   * Şubenin tüm kapılarındaki LED tabelaları güncelle
   */
  static async updateBranchDisplays(branchId) {
    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { name: true, capacity: true, gates: { where: { isActive: true, ledDisplayIp: { not: null } }, select: { id: true, ledDisplayIp: true, ledDisplayPort: true, name: true } } },
    });
    if (!branch || !branch.gates.length) return;

    const occupied = await prisma.vehicleLog.count({
      where: { branchId, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
    });
    const available = Math.max(0, (branch.capacity || 0) - occupied);
    const message = available > 0 ? `BOS: ${available}` : 'DOLU';

    for (const gate of branch.gates) {
      this._sendTcp(gate.ledDisplayIp, gate.ledDisplayPort || 5005, message, gate.name).catch(() => {});
    }
  }

  static _sendTcp(ip, port, message, label) {
    return new Promise((resolve, reject) => {
      const client = new net.Socket();
      client.setTimeout(3000);
      client.connect(port, ip, () => {
        client.write(message + '\r\n');
        client.end();
        logger.debug(`[LED] ${label || ip}: "${message}"`);
        resolve();
      });
      client.on('error', (err) => {
        logger.warn(`[LED] ${label || ip} bağlantı hatası: ${err.message}`);
        reject(err);
      });
      client.on('timeout', () => { client.destroy(); reject(new Error('timeout')); });
    });
  }
}

module.exports = { LedDisplayService };
