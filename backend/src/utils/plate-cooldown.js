/**
 * Çapraz kamera tekrar engeli
 *
 * Giriş ve çıkış kamerasının AYNI bariyere (Gate) bağlı olduğu şubelerde,
 * araç geçerken her iki kamera da plakayı okur. Bu modül, bir yönde işlem
 * yapıldıktan sonra aynı plakanın karşı kameradan 2 dakika içinde tekrar
 * işlenmesini engeller.
 *
 * Önemli: Kameranın gateId'si yoksa (kapıya atanmamış) cooldown DEVREDİŞI —
 * ayrı bariyerleri olan şubelerde yanlış engelleme olmaz.
 *
 * Örnek (tek bariyerli şube):
 *  - Araç giriş yapar → giriş kamerası (gateId: X) 'in' işler
 *  - Çıkış kamerası (gateId: X) aynı plakayı okur → cooldown → yoksayılır
 *
 * Örnek (iki bariyerli şube):
 *  - Kameralar farklı gateId'lere sahip → cooldown uygulanmaz
 */

// key: `gateId:plateNumber` → { direction: 'in'|'out', timestamp: ms }
const cooldownMap = new Map();

// Çapraz kamera için bekleme süresi (ms). 2 dakika.
const CROSS_CAMERA_COOLDOWN_MS = 120000;

// Eski kayıtları her 30sn'de temizle
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of cooldownMap) {
    if (now - val.timestamp > CROSS_CAMERA_COOLDOWN_MS) cooldownMap.delete(key);
  }
}, 30000);

/**
 * Bu plaka + kapı + yön kombinasyonu çapraz kamera tekrarı mı?
 * Sadece kameranın bir gateId'si varsa kontrol edilir.
 * Karşı yön son CROSS_CAMERA_COOLDOWN_MS ms içinde işlendiyse true döner.
 *
 * @param {string|null} gateId
 * @param {string} plateNumber  (normalize edilmiş)
 * @param {'in'|'out'} direction
 * @returns {boolean}
 */
function isCrossCameraDuplicate(gateId, plateNumber, direction) {
  if (!gateId) return false; // Kapıya atanmamış kamera → kontrol etme
  const key = `${gateId}:${plateNumber.toUpperCase()}`;
  const last = cooldownMap.get(key);
  if (!last) return false;
  if (Date.now() - last.timestamp > CROSS_CAMERA_COOLDOWN_MS) return false;
  // Karşı yönde işlem yapılmışsa bu bir çapraz kamera tekrarıdır
  return last.direction !== direction;
}

/**
 * Plaka + kapı + yön başarıyla işlendi olarak işaretle.
 * Sadece kameranın bir gateId'si varsa işaretlenir.
 *
 * @param {string|null} gateId
 * @param {string} plateNumber  (normalize edilmiş)
 * @param {'in'|'out'} direction
 */
function markProcessed(gateId, plateNumber, direction) {
  if (!gateId) return; // Kapıya atanmamış kamera → işaretleme
  const key = `${gateId}:${plateNumber.toUpperCase()}`;
  cooldownMap.set(key, { direction, timestamp: Date.now() });
}

module.exports = { isCrossCameraDuplicate, markProcessed };
