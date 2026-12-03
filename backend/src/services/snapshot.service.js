const { HikvisionISAPI } = require('./hikvision.service');
const { prisma } = require('../config/database');
const logger = require('../config/logger');
const fs = require('fs');
const path = require('path');

// ANPR plaka fotograf kaydi VARSAYILAN OLARAK KAPALI.
// Geri acmak icin .env'e SNAPSHOT_ENABLED=true ekleyin ve UPLOAD_DIR'i
// yazilabilir bir yerel diske ayarlayin (D: bir CD surucusu, oraya yazilamaz).
const SNAPSHOT_ENABLED = process.env.SNAPSHOT_ENABLED === 'true';
const UPLOAD_DIR = process.env.UPLOAD_DIR || 'uploads';
const ANPR_DIR = path.join(UPLOAD_DIR, 'anpr');

if (SNAPSHOT_ENABLED) {
  try {
    if (!fs.existsSync(ANPR_DIR)) {
      fs.mkdirSync(ANPR_DIR, { recursive: true });
    }
  } catch (err) {
    logger.warn(`[Snapshot] Klasor olusturulamadi (${ANPR_DIR}), snapshot devre disi: ${err.message}`);
  }
}

async function captureAndSave(camera, plateNumber, direction) {
  if (!SNAPSHOT_ENABLED) return null;
  try {
    const isapi = new HikvisionISAPI(camera);
    const snapshot = await isapi.getSnapshot();
    if (!snapshot?.data) return null;

    const ts = Date.now();
    const safePlate = plateNumber.replace(/[^a-zA-Z0-9]/g, '');
    const filename = `${safePlate}_${direction}_${ts}.jpg`;
    const filePath = path.join(ANPR_DIR, filename);

    fs.writeFileSync(filePath, snapshot.data);
    return `/uploads/anpr/${filename}`;
  } catch (err) {
    logger.warn(`[Snapshot] Görüntü kaydedilemedi (${plateNumber}): ${err.message}`);
    return null;
  }
}

async function captureEntry(vehicleLogId, camera, plateNumber) {
  const url = await captureAndSave(camera, plateNumber, 'entry');
  if (url) {
    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { entryImageUrl: url },
    }).catch(() => {});
  }
  return url;
}

async function captureExit(vehicleLogId, camera, plateNumber) {
  const url = await captureAndSave(camera, plateNumber, 'exit');
  if (url) {
    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { exitImageUrl: url },
    }).catch(() => {});
  }
  return url;
}

// ANPR push'unda gömülü JPEG'i diske yaz + vehicleLog'a bağla
async function saveEmbeddedJpeg(vehicleLogId, jpegBuffer, plateNumber, direction) {
  if (!SNAPSHOT_ENABLED) return null;
  try {
    if (!jpegBuffer || !Buffer.isBuffer(jpegBuffer) || jpegBuffer.length < 100) return null;
    const ts = Date.now();
    const safePlate = (plateNumber || 'UNKNOWN').replace(/[^a-zA-Z0-9]/g, '');
    const filename = `${safePlate}_${direction}_${ts}.jpg`;
    const filePath = path.join(ANPR_DIR, filename);
    fs.writeFileSync(filePath, jpegBuffer);
    const url = `/uploads/anpr/${filename}`;
    if (vehicleLogId) {
      const field = direction === 'exit' ? 'exitImageUrl' : 'entryImageUrl';
      await prisma.vehicleLog.update({
        where: { id: vehicleLogId },
        data: { [field]: url },
      }).catch(() => {});
    }
    return url;
  } catch (err) {
    logger.warn(`[Snapshot] Gömülü JPEG kaydedilemedi: ${err.message}`);
    return null;
  }
}

module.exports = { captureEntry, captureExit, saveEmbeddedJpeg };
