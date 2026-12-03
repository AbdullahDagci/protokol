const WebSocket = require('ws');
const logger = require('../config/logger');

// URL bazlı kuyruk — aynı validatöre aynı anda tek debit gider
const _queues = new Map();

class SerialBridgeClient {
  /**
   * Belirtilen serial bridge URL'ine bağlanıp debit komutu gönderir.
   * Aynı URL'e eşzamanlı istekler kuyruklanır (çakışma önlenir).
   * @param {string} bridgeUrl - ws://IP:PORT
   * @param {number} amount - TL cinsinden tutar
   * @param {number} timeout - ms cinsinden timeout (varsayılan 30sn)
   * @returns {Promise<{success: boolean, data: object}>}
   */
  static async debit(bridgeUrl, amount, timeout = 70000, opts = {}) {
    // Kuyruk: aynı validatöre sıralı erişim
    if (!_queues.has(bridgeUrl)) _queues.set(bridgeUrl, Promise.resolve());
    const prev = _queues.get(bridgeUrl);
    let resolve;
    _queues.set(bridgeUrl, new Promise(r => { resolve = r; }));
    try {
      await prev;
    } catch {}
    try {
      return await this._debitOnce(bridgeUrl, amount, timeout, opts);
    } finally {
      resolve();
    }
  }

  static async _debitOnce(bridgeUrl, amount, timeout = 70000, opts = {}) {
    const transactionId = opts.transactionId || null;
    return new Promise((resolve, reject) => {
      const requestId = `auto_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const GRACE_MS = 5000; // Timeout sonrası geç-gelen "success" yakalama penceresi (çift kesim engelleme)
      let ws;
      let settled = false;
      let inGrace = false;

      try {
        ws = new WebSocket(bridgeUrl, { handshakeTimeout: 15000 });
      } catch (err) {
        return reject(new Error(`Serial bridge URL geçersiz: ${err.message}`));
      }

      // Bağlantı 15sn içinde açılmazsa hata dön
      // (Bridge polling sırasında event loop kısa süreli bloklanabilir, 5sn yetmez)
      const connectTimer = setTimeout(() => {
        if (!settled && ws.readyState !== WebSocket.OPEN) {
          settled = true;
          try { ws.close(); } catch {}
          reject(new Error('Validatör bağlantı hatası: cihaz kapalı veya erişilemiyor'));
        }
      }, 15000);

      // Asıl timeout dolunca WS'i hemen kapatmıyoruz — GRACE_MS daha bekleyip
      // geç-gelen başarı yanıtını yakalıyoruz (çift kesim engelleme).
      let graceTimer = null;
      const timer = setTimeout(() => {
        if (settled) return;
        inGrace = true;
        logger.warn(`[SerialBridgeClient] ${requestId} timeout — grace+verify polling başladı`);
        // GARANTİ ÇÖZÜM (verify polling): grace boyunca her 1sn'de bir bridge cache'ini sorgula.
        // Bridge'in DLL polling'i async, success cache'e ne zaman yazılırsa yakala.
        const VERIFY_INTERVAL = 1000;
        const VERIFY_DEADLINE = Date.now() + GRACE_MS;
        const pollVerify = async () => {
          if (settled) return;
          try {
            const verifyResult = await SerialBridgeClient.verifyDebit(bridgeUrl, requestId, 3000, transactionId);
            if (settled) return;
            if (verifyResult.found) {
              settled = true;
              try { ws.close(); } catch {}
              if (verifyResult.success) {
                logger.warn(`[SerialBridgeClient] ${requestId} VERIFY → cache'de SUCCESS — çift kesim engellendi`);
                resolve({ success: true, data: verifyResult.data, recoveredFromCache: true });
              } else {
                logger.info(`[SerialBridgeClient] ${requestId} VERIFY → cache'de FAIL (${verifyResult.error})`);
                const err = new Error(verifyResult.error || 'Debit başarısız (verify)');
                err.rawResponse = verifyResult.rawResponse;
                err.cardNumber = verifyResult.cardNumber;
                reject(err);
              }
              return;
            }
          } catch (vErr) {
            logger.warn(`[SerialBridgeClient] ${requestId} verify hatası: ${vErr.message}`);
          }
          if (settled) return;
          if (Date.now() < VERIFY_DEADLINE) {
            graceTimer = setTimeout(pollVerify, VERIFY_INTERVAL);
          } else {
            // Grace doldu, hâlâ cache'de yok → gerçek timeout
            logger.info(`[SerialBridgeClient] ${requestId} VERIFY polling bitti — gerçek timeout`);
            settled = true;
            try { ws.close(); } catch {}
            reject(new Error('Serial bridge timeout (kart okunmadı)'));
          }
        };
        graceTimer = setTimeout(pollVerify, VERIFY_INTERVAL);
      }, timeout);

      ws.on('open', () => {
        clearTimeout(connectTimer);
        logger.info(`[SerialBridgeClient] Bağlandı: ${bridgeUrl}, debit: ₺${amount}`);
        // Abort hook — autoCharge cancel ettiğinde mevcut WS üzerinden cancel-command gönder,
        // sonra WS'i kapat. Yeni handshake gerektirmediği için bridge meşgulken bile çalışır.
        if (opts.chargeState) {
          opts.chargeState.abortDebit = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (graceTimer) clearTimeout(graceTimer);
            // Mevcut WS üzerinden cancel-command yolla — bridge DLL'i interrupt eder
            try {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'cancel-command', requestId: `abort_${requestId}` }));
              }
            } catch {}
            // Bridge'in cancel'i işleyebilmesi için kısa bekleme, sonra kapat
            setTimeout(() => { try { ws.close(); } catch {} }, 200);
            logger.info(`[SerialBridgeClient] ${requestId} ABORT — cancel-command yollandı + WS kapatılıyor`);
            reject(new Error('Aborted by new payment'));
          };
        }
        ws.send(JSON.stringify({ type: 'debit', amount, requestId, transactionId }));
      });

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }

        // İlk mesaj status olabilir — yoksay
        if (msg.type === 'status') return;

        if (msg.type === 'debit-result' && msg.requestId === requestId) {
          if (settled) return;

          if (msg.success) {
            // Success — hemen settle et, grace varsa iptal
            settled = true;
            clearTimeout(timer);
            if (graceTimer) clearTimeout(graceTimer);
            if (inGrace) {
              logger.info(`[SerialBridgeClient] ${requestId} GEÇ-SUCCESS yakalandı (grace içinde) — çift kesim engellendi`);
            }
            // Validatör ekranının temizlenmesi için bağlantıyı kısa süre açık tut
            setTimeout(() => { try { ws.close(); } catch {} }, 2000);
            resolve({ success: true, data: msg.data, lateArrival: inGrace });
          } else {
            // FAIL — bridge polling pattern'ı kesin sonuç döndüğü için hemen reject.
            // (Eski "fail-grace" gerek değil: bridge polling fail = 5/5 deneme bitmiş, kesin fail.)
            settled = true;
            clearTimeout(timer);
            if (graceTimer) clearTimeout(graceTimer);
            try { ws.close(); } catch {}
            const err = new Error(msg.error || 'Debit başarısız');
            err.rawResponse = msg.rawResponse;
            err.cardNumber = msg.cardNumber;
            err.transactionNumber = msg.transactionNumber;
            err.statusCode = msg.statusCode;
            logger.info(`[SerialBridgeClient] ${requestId} FAIL geldi (${err.message}) — anında reject`);
            reject(err);
          }
        }
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          clearTimeout(timer);
          if (graceTimer) clearTimeout(graceTimer);
          reject(new Error(`Validatör bağlantı hatası: ${err.message}`));
        }
      });

      ws.on('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          clearTimeout(timer);
          if (graceTimer) clearTimeout(graceTimer);
          reject(new Error('Validatör bağlantısı kapandı'));
        }
      });
    });
  }

  /**
   * Mevcut açık WS üzerinden verify-debit gönder, cached sonucu sorgular.
   * Timeout sonrası DLL'in gerçekten çekim yapıp yapmadığını öğrenmek için kullanılır.
   */
  static _verifyOverWs(ws, targetRequestId, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const verifyReqId = `verify_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      let settled = false;
      const onMsg = (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'verify-debit-result' && msg.requestId === verifyReqId) {
            if (settled) return;
            settled = true;
            ws.off('message', onMsg);
            clearTimeout(t);
            resolve({
              found: !!msg.found,
              success: msg.success === true,
              data: msg.data || null,
              error: msg.error,
              rawResponse: msg.rawResponse,
              cardNumber: msg.cardNumber,
              transactionNumber: msg.transactionNumber,
              statusCode: msg.statusCode,
            });
          }
        } catch {}
      };
      const t = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.off('message', onMsg);
        reject(new Error('verify-debit timeout'));
      }, timeoutMs);
      ws.on('message', onMsg);
      try {
        ws.send(JSON.stringify({ type: 'verify-debit', requestId: verifyReqId, targetRequestId }));
      } catch (e) {
        if (settled) return;
        settled = true;
        ws.off('message', onMsg);
        clearTimeout(t);
        reject(e);
      }
    });
  }

  /**
   * Bağımsız verify-debit (yeni WS açar). autoCharge dışında manuel kontrol için.
   * @param {string} bridgeUrl
   * @param {string} targetRequestId
   * @param {number} timeoutMs
   * @param {string|null} targetTransactionId - upstream key (vehicleLogId), öncelikli arama
   */
  static async verifyDebit(bridgeUrl, targetRequestId, timeoutMs = 5000, targetTransactionId = null) {
    return new Promise((resolve, reject) => {
      const verifyReqId = `verify_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      let settled = false;
      const ws = new WebSocket(bridgeUrl, { handshakeTimeout: 5000 });
      const finish = (val, isError) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        isError ? reject(val) : resolve(val);
      };
      const t = setTimeout(() => finish(new Error('verify timeout'), true), timeoutMs);
      ws.on('open', () => {
        ws.send(JSON.stringify({
          type: 'verify-debit',
          requestId: verifyReqId,
          targetRequestId,
          targetTransactionId,
        }));
      });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'verify-debit-result' && msg.requestId === verifyReqId) {
            clearTimeout(t);
            finish({
              found: !!msg.found,
              success: msg.success === true,
              data: msg.data || null,
              error: msg.error,
              rawResponse: msg.rawResponse,
              cardNumber: msg.cardNumber,
              dedupedByTx: !!msg.dedupedByTx,
            });
          }
        } catch {}
      });
      ws.on('error', (e) => { clearTimeout(t); finish(e, true); });
      ws.on('close', () => { clearTimeout(t); if (!settled) finish(new Error('verify connection closed'), true); });
    });
  }

  /**
   * Devam eden DLL komutunu iptal eder (kart tap öncesinde).
   * Best-effort: hata fırlatmaz, sadece log'lar.
   */
  static async cancelCommand(bridgeUrl, timeout = 5000) {
    return new Promise((resolve) => {
      const requestId = `cc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let ws;
      let settled = false;

      const finish = (ok, reason) => {
        if (settled) return;
        settled = true;
        try { ws && ws.close(); } catch {}
        if (ok) logger.info(`[SerialBridgeClient] cancel-command OK (${bridgeUrl})`);
        else logger.warn(`[SerialBridgeClient] cancel-command başarısız (${bridgeUrl}): ${reason}`);
        resolve(ok);
      };

      try {
        ws = new WebSocket(bridgeUrl, { handshakeTimeout: 3000 });
      } catch (err) {
        return finish(false, err.message);
      }

      const timer = setTimeout(() => finish(false, 'timeout'), timeout);

      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'cancel-command', requestId }));
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'status') return;
          if (msg.type === 'cancel-command-result' && msg.requestId === requestId) {
            clearTimeout(timer);
            finish(!!msg.success);
          }
        } catch {}
      });

      ws.on('error', (err) => { clearTimeout(timer); finish(false, err.message); });
      ws.on('close', () => { clearTimeout(timer); finish(settled ? true : false, 'close'); });
    });
  }

  /**
   * Validatör zombie state temizlik — aktif kart bekleme oturumunu iptal eder.
   * DLL'in DisconnectCard komutunu tetikler. Ekran temizlenir, yeni debit taze başlar.
   * Best-effort: hata fırlatmaz, sadece log'lar.
   */
  static async disconnectCard(bridgeUrl, timeout = 5000) {
    return new Promise((resolve) => {
      const requestId = `disc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let ws;
      let settled = false;

      const finish = (ok, reason) => {
        if (settled) return;
        settled = true;
        try { ws && ws.close(); } catch {}
        if (ok) logger.info(`[SerialBridgeClient] disconnect-card OK (${bridgeUrl})`);
        else logger.warn(`[SerialBridgeClient] disconnect-card başarısız (${bridgeUrl}): ${reason}`);
        resolve(ok);
      };

      try {
        ws = new WebSocket(bridgeUrl, { handshakeTimeout: 3000 });
      } catch (err) {
        return finish(false, err.message);
      }

      const timer = setTimeout(() => finish(false, 'timeout'), timeout);

      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'disconnect-card', requestId }));
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'status') return;
          if (msg.type === 'disconnect-card-result' && msg.requestId === requestId) {
            clearTimeout(timer);
            finish(!!msg.success);
          }
        } catch {}
      });

      ws.on('error', (err) => { clearTimeout(timer); finish(false, err.message); });
      ws.on('close', () => { clearTimeout(timer); finish(settled ? true : false, 'close'); });
    });
  }

  /**
   * SendFile (DLL cmd 0x26) — her debit oturumundan ÖNCE çağrılır (saf algoritma).
   * Validatöre transaction file yükler / oturum açar.
   */
  static async sendFile(bridgeUrl, timeout = 60000) {
    return new Promise((resolve, reject) => {
      const requestId = `sf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let ws;
      let settled = false;

      try {
        ws = new WebSocket(bridgeUrl, { handshakeTimeout: 5000 });
      } catch (err) {
        return reject(new Error(`Serial bridge URL geçersiz: ${err.message}`));
      }

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch {}
          reject(new Error('SendFile timeout'));
        }
      }, timeout);

      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'send-file', requestId }));
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'status') return;
          if (msg.type === 'send-file-result' && msg.requestId === requestId) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { ws.close(); } catch {}
            if (msg.success) {
              logger.info(`[SerialBridgeClient] send-file OK (${bridgeUrl})`);
              resolve(true);
            } else {
              reject(new Error(msg.error || 'Send File Error!'));
            }
          }
        } catch {}
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`SendFile bağlantı hatası: ${err.message}`));
        }
      });

      ws.on('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('SendFile bağlantısı kapandı'));
        }
      });
    });
  }
}

module.exports = SerialBridgeClient;
