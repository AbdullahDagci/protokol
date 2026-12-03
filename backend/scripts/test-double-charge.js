/**
 * Çift kesim önleme testi (idempotency).
 *
 * Senaryo:
 *   Aynı transactionId ile 3 paralel debit çağrısı yapılır.
 *   Bridge tarafında SADECE 1 gerçek DLL çağrısı olmalı, diğer 2'si cache'ten dönmeli.
 *   Logda "DEDUPED by transactionId=X" görmek beklenir.
 *
 * Kullanım:
 *   1) Bridge'i SİMÜLE modunda başlat (ayrı terminalde):
 *        cd serial-bridge && KENTKART_SIMULATE=true BRIDGE_PORT=4001 node index.js
 *   2) Bu scripti çalıştır:
 *        node backend/scripts/test-double-charge.js
 *
 * Gerçek validatör için:
 *   - BRIDGE_URL env'ini gerçek validatöre çevir (ws://172.x.x.x:4000)
 *   - Test öncesi/sonrası bakiyesi bilinen bir kart kullan
 */

const SerialBridgeClient = require('../src/services/serial-bridge-client.service');

const BRIDGE_URL = process.env.BRIDGE_URL || 'ws://localhost:4001';
const AMOUNT = parseFloat(process.env.AMOUNT || '5');
const TX_ID = process.env.TX_ID || `test_${Date.now()}`;
const PARALLEL = parseInt(process.env.PARALLEL || '3', 10);

async function run() {
  console.log(`╔══════════════════════════════════════════╗`);
  console.log(`║     ÇİFT KESİM TESTİ                     ║`);
  console.log(`║     Bridge: ${BRIDGE_URL.padEnd(28)}║`);
  console.log(`║     Tutar:  ₺${String(AMOUNT).padEnd(28)}║`);
  console.log(`║     TxID:   ${TX_ID.padEnd(28)}║`);
  console.log(`║     Paralel: ${String(PARALLEL).padEnd(27)}║`);
  console.log(`╚══════════════════════════════════════════╝\n`);

  console.log(`[Test] ${PARALLEL} paralel debit gönderiliyor...`);
  const startTime = Date.now();

  const tasks = Array.from({ length: PARALLEL }, (_, i) =>
    SerialBridgeClient.debit(BRIDGE_URL, AMOUNT, 35000, { transactionId: TX_ID })
      .then(result => ({ index: i + 1, success: true, result }))
      .catch(err => ({ index: i + 1, success: false, error: err.message, raw: err.rawResponse }))
  );

  const results = await Promise.all(tasks);
  const elapsed = Date.now() - startTime;

  console.log(`\n[Test] Tamamlandı (${elapsed}ms)\n`);

  let successCount = 0;
  let failCount = 0;
  let dedupedCount = 0;
  for (const r of results) {
    if (r.success) {
      successCount++;
      const dedupMark = r.result?.recoveredFromCache ? ' [VERIFY-CACHE]' : (r.result?.cached ? ' [CACHED]' : '');
      const txMark = r.result?.dedupedByTx ? ' [TX-DEDUPED]' : '';
      if (r.result?.cached || r.result?.recoveredFromCache || r.result?.dedupedByTx) dedupedCount++;
      const data = r.result?.data || r.result;
      console.log(`  #${r.index} ✓ SUCCESS${dedupMark}${txMark} | uid=${data?.uid || '-'} | tx=${data?.transactionNumber || '-'}`);
    } else {
      failCount++;
      console.log(`  #${r.index} ✗ FAIL: ${r.error}${r.raw ? ` | raw="${r.raw}"` : ''}`);
    }
  }

  console.log(`\n[Test] Özet: ${successCount} success, ${failCount} fail, ${dedupedCount} cached/deduped`);

  // Beklenti: 1 gerçek DLL çağrısı + (PARALLEL-1) cache hit
  const expectedDeduped = PARALLEL - 1;
  if (successCount === PARALLEL && dedupedCount === expectedDeduped) {
    console.log(`\n[Test] ✓ BAŞARILI — idempotency doğru çalışıyor (1 gerçek + ${expectedDeduped} cache)`);
    process.exit(0);
  }
  if (successCount === PARALLEL && dedupedCount < expectedDeduped) {
    console.log(`\n[Test] ⚠ ${PARALLEL} success var ama beklenen ${expectedDeduped} cache hit yok (${dedupedCount} bulundu)`);
    console.log(`[Test] Bu ÇİFT KESİM olabilir — bridge cache'ini ve TX_ID kullanımını kontrol et`);
    process.exit(1);
  }
  console.log(`\n[Test] ✗ BAŞARISIZ — beklenen tüm istekler success dönmedi`);
  process.exit(1);
}

run().catch(err => {
  console.error(`[Test] HATA: ${err.message}`);
  process.exit(2);
});
