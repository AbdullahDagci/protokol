/**
 * ParkNet - Ödeme Servisi
 *
 * Ödeme yöntemi: Validatör cihaz (otopark çıkışı)
 * 1. Kentkart (NFC kart ile ödeme)
 * 2. Temassız Kart (Banka/kredi kartı ile temassız ödeme)
 */

const crypto = require('crypto');
const { prisma } = require('../config/database');
const logger = require('../config/logger');
const { KentkartService } = require('./kentkart.service');
const SerialBridgeClient = require('./serial-bridge-client.service');
const { SystemLogService } = require('./systemLog.service');

// vehicleLogId → { cancelled: boolean, amount: number }
const _activeCharges = new Map();

class PaymentService {
  /**
   * Aktif autoCharge'ı iptal et — hem retry loop'unu durdurur hem validatöre
   * disconnect-card gönderip ekranını temizler (zombie state önleme).
   */
  static cancelAutoCharge(vehicleLogId) {
    const entry = _activeCharges.get(vehicleLogId);
    if (entry) {
      entry.cancelled = true;
      logger.info(`[autoCharge] ${vehicleLogId} iptal edildi`);
      // Açık WS'i forcibly kapat — kuyruğu serbest bırakır (sonraki ödeme beklemeden başlar)
      if (typeof entry.abortDebit === 'function') {
        try { entry.abortDebit(); } catch {}
      }
      // Validatörü de temizle (best-effort)
      if (entry.bridgeUrl) {
        SerialBridgeClient.cancelCommand(entry.bridgeUrl).catch(() => {});
        SerialBridgeClient.disconnectCard(entry.bridgeUrl).catch(() => {});
      }
      return true;
    }
    return false;
  }

  /**
   * Bu vehicleLogId için aktif (iptal edilmemiş) autoCharge var mı?
   */
  static isAutoChargeActive(vehicleLogId) {
    const entry = _activeCharges.get(vehicleLogId);
    return !!(entry && !entry.cancelled);
  }

  /**
   * Belirtilen validatörde (bridgeUrl) aktif autoCharge var mı? — duplicate ANPR tespiti için.
   * Araç çıkışa yanaşırken kamera 2-3 kere farklı plaka okuyabiliyor; autoCharge zaten başladıysa
   * sonraki okumalar gürültü kabul edilebilir.
   * @returns {string|null} aktif vehicleLogId veya null
   */
  static findActiveChargeOnValidator(bridgeUrl) {
    if (!bridgeUrl) return null;
    for (const [vid, entry] of _activeCharges) {
      if (!entry.cancelled && entry.bridgeUrl === bridgeUrl) return vid;
    }
    return null;
  }

  /**
   * Aynı validatör URL'inde aktif olan diğer autoCharge'ları iptal et
   * (exceptVehicleLogId hariç tut). Yeni retry başlatılmadan önce çağrılır.
   * Amaç: yeni "Ödeme Al" tıklaması önceki bekleyenleri iptal etsin,
   * validatörde karışıklık oluşmasın.
   * @returns {number} İptal edilen autoCharge sayısı
   */
  /**
   * TEST: Tüm aktif autoCharge'ları iptal et
   * @returns {string[]} İptal edilen vehicleLogId'ler
   */
  static cancelAllAutoCharges() {
    const cancelledIds = [];
    const bridgeUrls = new Set();
    for (const [vid, entry] of _activeCharges) {
      if (!entry.cancelled) {
        entry.cancelled = true;
        cancelledIds.push(vid);
        if (entry.bridgeUrl) bridgeUrls.add(entry.bridgeUrl);
        logger.info(`[autoCharge] ${vid} iptal edildi (TEST — tüm aktifler temizlendi)`);
      }
    }
    // İlgili validatörleri temizle — önce CancelCommand (devam eden komutu iptal et), ardından DisconnectCard
    for (const url of bridgeUrls) {
      SerialBridgeClient.cancelCommand(url).catch(() => {});
      SerialBridgeClient.disconnectCard(url).catch(() => {});
    }
    return cancelledIds;
  }

  static cancelOthersOnSameValidator(bridgeUrl, exceptVehicleLogId) {
    if (!bridgeUrl) return [];
    const cancelledIds = [];
    for (const [vid, entry] of _activeCharges) {
      if (vid === exceptVehicleLogId) continue;
      if (entry.bridgeUrl === bridgeUrl && !entry.cancelled) {
        entry.cancelled = true;
        cancelledIds.push(vid);
        // Açık WS'i forcibly kapat — kuyruk derhal serbest kalır
        if (typeof entry.abortDebit === 'function') {
          try { entry.abortDebit(); } catch {}
        }
        logger.info(`[autoCharge] ${vid} iptal edildi (aynı validatörde yeni ödeme başlatıldı: ${bridgeUrl})`);
      }
    }
    // Validatörü temizle — eski komut kalıntısı varsa yeni debit öncesi silinsin
    if (cancelledIds.length > 0) {
      SerialBridgeClient.cancelCommand(bridgeUrl).catch(() => {});
      SerialBridgeClient.disconnectCard(bridgeUrl).catch(() => {});
    }
    return cancelledIds;
  }

  /**
   * Aktif autoCharge'ın tutarını güncelle (istisna uygulandığında)
   */
  static updateAutoChargeAmount(vehicleLogId, newAmount) {
    const entry = _activeCharges.get(vehicleLogId);
    if (entry) {
      entry.amount = newAmount;
      logger.info(`[autoCharge] ${vehicleLogId} tutar güncellendi: ₺${newAmount}`);
      return true;
    }
    return false;
  }

  /**
   * Kentkart ile ödeme (validatör cihaz üzerinden - DLL)
   *
   * Akış:
   * 1. vehicleLog'dan tutarı al
   * 2. KentkartService.debitCard(tutar) çağır → DLL → validatör → kart okut
   * 3. DLL'den gelen cevabı parse et (uid, cardNumber, transactionNumber)
   * 4. Payment kaydı oluştur
   */
  static async chargeWithKentkart({ vehicleLogId }) {
    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true },
    });

    if (!vehicleLog) throw new Error('Araç kaydı bulunamadı');

    const existingPayment = await prisma.payment.findFirst({ where: { vehicleLogId, status: 'COMPLETED' } });
    if (existingPayment) throw new Error('Bu araç için ödeme zaten alınmış');

    const amount = parseFloat(vehicleLog.amount || 0);
    if (amount <= 0) throw new Error('Ödenecek tutar yok');

    // Kentkart DLL ile bakiye düş
    const debitResult = await KentkartService.debitCard(amount);

    const payment = await prisma.payment.create({
      data: {
        branchId: vehicleLog.branchId,
        vehicleLogId: vehicleLog.id,
        amount,
        paymentMethod: 'KENTKART',
        status: 'COMPLETED',
        transactionId: null, // şimdilik devre dışı
        providerData: {
          method: 'kentkart_dll',
          uid: debitResult.uid,
          cardNumber: debitResult.cardNumber,
          totalMoney: debitResult.totalMoney,
          transactionNumber: debitResult.transactionNumber,
          rawResponse: debitResult.rawResponse,
          simulate: debitResult.simulate || false,
        },
        paidAt: new Date(),
        description: `Kentkart ödeme - ${vehicleLog.plateNumber}`,
      },
    });

    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { status: 'EXITED' },
    });

    logger.info(`Kentkart ödeme: ₺${amount} - ${vehicleLog.plateNumber} (Kart: ${debitResult.cardNumber}, TX: ${debitResult.transactionNumber})`);
    SystemLogService.info('PAYMENT', `Kentkart ödeme: ₺${amount} - ${vehicleLog.plateNumber}`, { amount, plateNumber: vehicleLog.plateNumber, cardNumber: debitResult.cardNumber, transactionNumber: debitResult.transactionNumber }, { branchId: vehicleLog.branchId });

    // Abone değilse e-Fatura oluştur (abonelerin faturası abonelik yenilemede kesilir)
    if (!vehicleLog.isSubscriber) {
      const { InvoiceService } = require('./invoice.service');
      InvoiceService.createInvoiceForPayment(payment.id).catch(e => logger.error(`[Fatura] ${e.message}`));
    }

    return payment;
  }

  /**
   * Otomatik ödeme akışı - araç çıkışında operatörsüz çalışır
   *
   * Akış:
   * 1. Socket ile frontend'e "payment-waiting" event gönder (ekranda "Kartınızı okutun")
   * 2. KentkartService.debitCard() çağır (5sn kart bekleme)
   * 3. Başarılıysa → payment oluştur, vehicleLog EXITED yap, bariyer aç, "payment-completed" event
   * 4. Başarısızsa → "payment-failed" event (operatör retry yapabilir)
   *
   * @param {string} vehicleLogId
   * @param {number} amount - TL cinsinden tutar
   * @param {string} branchId
   * @param {object} io - Socket.IO instance
   * @param {object} [camera] - Çıkış kamerası (bariyer açmak için)
   * @returns {object} { success, payment?, error? }
   */
  static async autoCharge({ vehicleLogId, amount, branchId, io, camera }) {
    const existing = _activeCharges.get(vehicleLogId);
    if (existing && !existing.cancelled) {
      logger.info(`[autoCharge] ${vehicleLogId} zaten işleniyor — atlanıyor`);
      return { success: false, error: 'Already charging' };
    }
    // Varsa eski (cancelled) entry'nin tamamen temizlenmesini bekle
    if (existing) {
      await new Promise(r => setTimeout(r, 200));
      _activeCharges.delete(vehicleLogId);
    }
    const chargeState = { cancelled: false, amount: parseFloat(amount) };
    _activeCharges.set(vehicleLogId, chargeState);

    let plateNumber;
    try {
    plateNumber = (await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId }, select: { plateNumber: true } }))?.plateNumber;

    // 1. Frontend'e "kart bekleniyor" bildirimi
    io?.to(`branch:${branchId}`).emit('payment-waiting', {
      vehicleLogId,
      plateNumber,
      amount: parseFloat(amount),
      message: 'Lütfen kartınızı validatöre okutun',
    });

    logger.info(`Otomatik ödeme başlatıldı: ₺${amount} - ${plateNumber}`);
      // Çift ödeme kontrolü: bu araç için zaten COMPLETED ödeme varsa tekrar çekme, sadece bariyer aç
      const existingCompletedPayment = await prisma.payment.findFirst({
        where: { vehicleLogId, status: 'COMPLETED' },
      });
      if (existingCompletedPayment) {
        logger.info(`[autoCharge] ${plateNumber} için ödeme zaten alınmış (₺${existingCompletedPayment.amount}) — sadece bariyer açılacak`);

        // Sadece bariyer aç
        let barrierOpened = false;
        if (camera) {
          try {
            const { HikvisionISAPI } = require('./hikvision.service');
            const isapi = new HikvisionISAPI(camera);
            barrierOpened = await isapi.triggerAlarmOutput();
          } catch (barrierErr) {
            logger.error(`[autoCharge] Bariyer hatası (tekrar deneme): ${plateNumber} — ${barrierErr.message}`);
          }
        } else {
          barrierOpened = true;
        }

        if (barrierOpened) {
          await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'EXITED' } });
          io?.emit('occupancy-update', { branchId });
        } else {
          await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'PAYMENT_PENDING' } });
          try {
            const { AlertService } = require('./alert.service');
            AlertService.createAlert({
              branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL',
              title: `ÖDEME ALINDI AMA BARİYER AÇILAMADI (tekrar): ${plateNumber}`,
              details: { vehicleLogId, plateNumber, paymentId: existingCompletedPayment.id },
              plateNumber, cameraId: camera?.id, gateId: camera?.gateId,
            }, io);
          } catch (_) {}
          io?.to('control-center').emit('barrier-payment-stuck', {
            vehicleLogId, plateNumber, amount: parseFloat(existingCompletedPayment.amount),
            branchId, cameraId: camera?.id, cameraName: camera?.name,
            message: `${plateNumber} için ödeme zaten alınmış ama bariyer açılamadı! Lütfen bariyeri manuel açın.`,
          });
        }

        { const pcData = {
          vehicleLogId, plateNumber, amount: parseFloat(existingCompletedPayment.amount),
          paymentId: existingCompletedPayment.id, barrierOpened, alreadyPaid: true,
        }; io?.to(`branch:${branchId}`).emit('payment-completed', pcData); }

        return { success: true, payment: existingCompletedPayment, barrierOpened, alreadyPaid: true };
      }

      // 2. Kapının serial bridge URL'ini al (her kapının kendi validatörü var)
      const gateId = camera?.gateId;
      let serialBridgeUrl;
      if (gateId) {
        const gate = await prisma.gate.findUnique({ where: { id: gateId }, select: { serialBridgeUrl: true } });
        serialBridgeUrl = gate?.serialBridgeUrl;
      }
      if (!serialBridgeUrl) {
        // Fallback: branch'in ilk gate'inin URL'ini dene
        const firstGate = await prisma.gate.findFirst({ where: { branchId, serialBridgeUrl: { not: null } }, select: { serialBridgeUrl: true } });
        serialBridgeUrl = firstGate?.serialBridgeUrl;
      }
      if (!serialBridgeUrl) {
        throw new Error(`Bu kapı/şube için serial bridge URL tanımlanmamış (gateId: ${gateId || 'yok'}, branchId: ${branchId})`);
      }

      // bridgeUrl chargeState'e yaz — aynı validatörde yeni ödeme başlatılırsa diğerlerini iptal edecek
      chargeState.bridgeUrl = serialBridgeUrl;

      // Aynı validatörde aktif olan DİĞER autoCharge'ları iptal et (bu yeni olanın öncelikli)
      const cancelledIds = PaymentService.cancelOthersOnSameValidator(serialBridgeUrl, vehicleLogId);
      if (cancelledIds.length > 0) {
        logger.info(`[autoCharge] ${plateNumber} için ${cancelledIds.length} eski ödeme iptal edildi (aynı validatör)`);
        // Frontend'e iptal edilenleri bildir (activePayments state'i temizlensin) + ilgili alert'leri çöz
        const { AlertService } = require('./alert.service');
        for (const cid of cancelledIds) {
          try {
            const vl = await prisma.vehicleLog.findUnique({ where: { id: cid }, select: { branchId: true, plateNumber: true } });
            if (vl) {
              io?.to(`branch:${vl.branchId}`).emit('payment-failed', {
                vehicleLogId: cid, plateNumber: vl.plateNumber,
                error: 'Başka ödeme başlatıldı — iptal edildi', paused: true,
              });
              // Eski PAYMENT_FAILED alert'leri çöz (ses tekrar çalmasın)
              AlertService.autoResolveByPlate(vl.plateNumber, 'Başka ödeme başlatıldı — iptal edildi', io).catch(() => {});
            }
          } catch (_) {}
        }
      }

      logger.info(`[autoCharge] ${plateNumber} serial bridge URL bulundu: ${serialBridgeUrl} — saf algoritma başlatılıyor`);

      // ═══════════════════════════════════════════════════════════
      // TEK-SHOT (polling bridge'e taşındı):
      //   - Bridge SendFile + 5 attempt × 1sn polling yapıyor (kentkart.js)
      //   - autoCharge tek-shot: 1 SerialBridgeClient.debit çağrısı, 35sn timeout
      //   - transactionId = vehicleLogId (idempotency anchor — bridge cache anahtarı)
      //   - Fail durumunda operatör manuel "Tekrar Dene" → yeni autoCharge → bridge cache'inde
      //     success varsa anında dönecek (yeniden charge yok)
      // ═══════════════════════════════════════════════════════════
      const DEBIT_TIMEOUT = parseInt(process.env.DEBIT_TIMEOUT || '70000');

      // BAŞLANGIÇ GUARD RAIL — iptal kontrolü
      if (chargeState.cancelled) {
        logger.info(`[autoCharge] ${plateNumber} iptal edildi — debit atlandı`);
        _activeCharges.delete(vehicleLogId);
        return { success: false, error: 'Cancelled', cancelled: true };
      }

      const currentAmount = chargeState.amount;

      // BAŞLANGIÇ GUARD RAIL — tutar 0
      if (currentAmount <= 0) {
        logger.info(`[autoCharge] ${plateNumber} tutar ₺0 — ücretsiz çıkış`);
        await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'EXITED', amount: 0 } });
        if (camera) {
          try { const { HikvisionISAPI } = require('./hikvision.service'); const isapi = new HikvisionISAPI(camera); await isapi.triggerAlarmOutput(); } catch (_) {}
        }
        io?.to(`branch:${branchId}`).emit('payment-completed', { vehicleLogId, plateNumber, amount: 0, barrierOpened: true, exemption: true });
        io?.emit('occupancy-update', { branchId });
        return { success: true, amount: 0, exemption: true };
      }

      // BAŞLANGIÇ GUARD RAIL — zaten ödenmiş mi (applyExemption sonrası double-charge önler)
      const alreadyPaidCheck = await prisma.payment.findFirst({ where: { vehicleLogId, status: 'COMPLETED' } });
      if (alreadyPaidCheck) {
        logger.info(`[autoCharge] ${plateNumber} ödeme zaten alınmış — sadece bariyer aç`);
        if (camera) {
          try { const { HikvisionISAPI } = require('./hikvision.service'); const isapi = new HikvisionISAPI(camera); await isapi.triggerAlarmOutput(); } catch (_) {}
        }
        await prisma.vehicleLog.update({ where: { id: vehicleLogId }, data: { status: 'EXITED' } });
        return { success: true, payment: alreadyPaidCheck, alreadyPaid: true };
      }

      // SendFile bridge tarafında (kentkart.js debitCard içinde) çağrılıyor — burada gerek yok.

      // 2. Tek-shot debit (bridge polling yapıyor)
      let bridgeResult = null;
      let lastErr = null;

      if (chargeState.cancelled) {
        logger.info(`[autoCharge] ${plateNumber} iptal edildi (debit öncesi) — döngüden çıkılıyor`);
        _activeCharges.delete(vehicleLogId);
        return { success: false, error: 'Cancelled', cancelled: true };
      }

      // Frontend'e progress event (polling bridge'de — burada tek event)
      const attemptData = { vehicleLogId, plateNumber, branchId, amount: currentAmount, current: 1, total: 1 };
      io?.to(`branch:${branchId}`).emit('payment-attempt', attemptData);

      try {
        // transactionId = vehicleLogId → bridge cache anahtarı (retry'lar arası stabil)
        bridgeResult = await SerialBridgeClient.debit(serialBridgeUrl, currentAmount, DEBIT_TIMEOUT, {
          transactionId: vehicleLogId,
          chargeState, // abort hook için debit içinde abortDebit set edilecek
        });
        amount = currentAmount;
      } catch (debitErr) {
        lastErr = debitErr;
        const meta = debitErr.rawResponse
          ? ` | raw="${debitErr.rawResponse}" | kart=${debitErr.cardNumber || '-'} | tx=${debitErr.transactionNumber || '-'}`
          : '';
        logger.info(`[autoCharge] ${plateNumber} debit başarısız (${debitErr.message})${meta}`);

        // ÇİFT KESİM ÖNLEME: bridge bağlantı hatası / timeout durumunda validatörün
        // arka planda kart çekmiş olabilme ihtimali var. verifyDebit ile bridge cache'inde
        // bu vehicleLogId için success var mı kontrol et — varsa retry'ı engelle.
        // Bridge'a 2sn arayla 5 kez sor (toplam ~15sn) — bridge polling bitmiş olabilir.
        logger.info(`[autoCharge] ${plateNumber} verifyDebit poll başlıyor (çift kesim önleme)`);
        for (let attempt = 1; attempt <= 5; attempt++) {
          if (chargeState.cancelled) break;
          await new Promise(r => setTimeout(r, 2000));
          try {
            const verify = await SerialBridgeClient.verifyDebit(serialBridgeUrl, null, 3000, vehicleLogId);
            if (verify.found && verify.success) {
              logger.warn(`[autoCharge] ${plateNumber} VERIFY → cache'de SUCCESS bulundu (attempt ${attempt}/5) — debit DLL tarafında geçmişti, çift kesim engellendi`);
              bridgeResult = { success: true, data: verify.data, recoveredFromCache: true };
              amount = currentAmount;
              lastErr = null;
              break;
            }
            if (verify.found && !verify.success) {
              logger.info(`[autoCharge] ${plateNumber} VERIFY → cache'de FAIL (${verify.error}) — gerçekten başarısız`);
              break;
            }
            // not found yet — keep polling
          } catch (vErr) {
            logger.warn(`[autoCharge] ${plateNumber} verify ${attempt}/5 hata: ${vErr.message}`);
          }
        }
        if (!bridgeResult) {
          logger.info(`[autoCharge] ${plateNumber} verifyDebit poll bitti — fiziksel çekim doğrulanmadı`);
        }
      }

      // 3. Bridge polling başarısız → "Tekrar Dene" butonu için emit
      if (!bridgeResult) {
        const errMsg = lastErr?.message || 'Timeout (kart okutulmadı)';
        logger.info(`[autoCharge] ${plateNumber} debit başarısız — operatör "Tekrar Dene" ile yeniden başlatabilir`);

        await prisma.vehicleLog.updateMany({
          where: { id: vehicleLogId, status: { in: ['EXITING'] } },
          data: { status: 'PAYMENT_PENDING' },
        }).catch(() => {});

        const retryData = {
          vehicleLogId, plateNumber, branchId,
          amount: currentAmount,
          error: errMsg,
          canRetry: true,
          rawResponse: lastErr?.rawResponse,
          cardNumber: lastErr?.cardNumber,
        };
        io?.to(`branch:${branchId}`).emit('payment-debit-failed', retryData);

        const failData = { vehicleLogId, plateNumber, branchId, amount: currentAmount, error: errMsg, canRetry: true };
        io?.to([`branch:${branchId}`, 'control-center']).emit('payment-failed', failData);

        try {
          const { AlertService } = require('./alert.service');
          await AlertService.createAlert({
            branchId, type: 'PAYMENT_FAILED', severity: 'WARNING',
            title: `Ödeme başarısız: ${plateNumber} (₺${currentAmount}) — bridge polling tamamlandı, tekrar deneme bekleniyor`,
            details: { error: errMsg, vehicleLogId, canRetry: true },
            plateNumber, cameraId: camera?.id, gateId: camera?.gateId,
          }, io);
        } catch (_) {}

        SystemLogService.warn('PAYMENT', `Debit başarısız: ${plateNumber}`, { amount: currentAmount, plateNumber, error: errMsg }, { branchId });

        _activeCharges.delete(vehicleLogId);
        return { success: false, canRetry: true, error: errMsg };
      }

      const debitResult = bridgeResult.data;

      // 4. Başarılı → ödeme kaydı oluştur
      const payment = await prisma.payment.create({
        data: {
          branchId,
          vehicleLogId,
          amount: parseFloat(amount),
          paymentMethod: 'KENTKART',
          status: 'COMPLETED',
          transactionId: null, // şimdilik devre dışı
          providerData: {
            method: 'kentkart_serial_bridge_auto',
            uid: debitResult.uid,
            cardNumber: debitResult.cardNumber,
            totalMoney: debitResult.totalMoney,
            transactionNumber: debitResult.transactionNumber, // providerData içinde referans için kalıyor
            rawResponse: debitResult.rawResponse,
            simulate: debitResult.simulate || false,
          },
          paidAt: new Date(),
          description: `Otomatik Kentkart ödeme - ${plateNumber}`,
        },
      });

      // Bariyer aç (ödeme alındı — bariyer açılmazsa müşteri mağdur olur!)
      let barrierOpened = false;
      if (camera) {
        try {
          const { HikvisionISAPI } = require('./hikvision.service');
          const isapi = new HikvisionISAPI(camera);
          barrierOpened = await isapi.triggerAlarmOutput();
          if (!barrierOpened) {
            logger.error(`[ÖDEME KRİTİK] Ödeme alındı ama bariyer açılamadı: ${plateNumber} ₺${amount}`);
          }
        } catch (barrierErr) {
          logger.error(`[ÖDEME KRİTİK] Ödeme alındı ama bariyer hatası: ${plateNumber} ₺${amount} — ${barrierErr.message}`);
        }
      } else {
        // Kamera/bariyer bilgisi yok — EXITED yapılabilir (kontrol merkezi retry'da bariyer bilgisi olmayabilir)
        barrierOpened = true;
      }

      if (barrierOpened) {
        // Bariyer açıldı — normal çıkış
        await prisma.vehicleLog.update({
          where: { id: vehicleLogId },
          data: { status: 'EXITED' },
        });
      } else {
        // Bariyer açılamadı — PAYMENT_PENDING yap (PARKED yapma! yoksa kamera tekrar okuyunca yeni debit gönderilir)
        // Ödeme kaydı COMPLETED kalır (para çekildi), ama araç hâlâ içeride
        await prisma.vehicleLog.update({
          where: { id: vehicleLogId },
          data: { status: 'PAYMENT_PENDING' },
        });

        try {
          const { AlertService } = require('./alert.service');
          AlertService.createAlert({
            branchId,
            type: 'BARRIER_ERROR',
            severity: 'CRITICAL',
            title: `ÖDEME ALINDI AMA BARİYER AÇILAMADI: ${plateNumber} (₺${amount})`,
            details: { vehicleLogId, plateNumber, amount: parseFloat(amount), paymentId: payment.id },
            plateNumber,
            cameraId: camera?.id,
            gateId: camera?.gateId,
          }, io);
        } catch (_) {}

        // Operatöre bariyer aç bildirimi — kontrol merkezinden müdahale gerekli
        io?.to('control-center').emit('barrier-payment-stuck', {
          vehicleLogId,
          plateNumber,
          amount: parseFloat(amount),
          branchId,
          cameraId: camera?.id,
          cameraName: camera?.name,
          message: `${plateNumber} için ₺${amount} ödeme alındı ama bariyer açılamadı! Lütfen bariyeri manuel açın.`,
        });
      }

      // Frontend'e başarı bildirimi (ödeme alındı)
      { const pcData = {
        vehicleLogId,
        plateNumber,
        branchId,
        amount: parseFloat(amount),
        cardNumber: debitResult.cardNumber,
        transactionNumber: debitResult.transactionNumber,
        paymentId: payment.id,
        barrierOpened,
      }; io?.to(`branch:${branchId}`).emit('payment-completed', pcData); }

      if (barrierOpened) {
        io?.emit('occupancy-update', { branchId });
      }

      logger.info(`Otomatik ödeme başarılı: ₺${amount} - ${plateNumber} (Kart: ${debitResult.cardNumber}, Bariyer: ${barrierOpened ? 'AÇILDI' : 'AÇILAMADI'})`);

      // Başarı sonrası validatör temizlik — zombie state oluşumunu engeller,
      // bir sonraki araç için taze başlangıç garantilenir.
      // 2sn bekle ki müşteri "İşlem Başarılı" yazısını görsün, sonra ekranı sil.
      if (chargeState.bridgeUrl) {
        setTimeout(() => {
          SerialBridgeClient.disconnectCard(chargeState.bridgeUrl).catch(() => {});
        }, 2000);
      }

      // Push bildirim
      try { const { PushService } = require('./push.service'); PushService.notifyPaymentSuccess(plateNumber, camera?.branch?.name || '', parseFloat(amount)); } catch {}
      SystemLogService.info('PAYMENT', `Otomatik ödeme: ₺${amount} - ${plateNumber} (Bariyer: ${barrierOpened ? 'OK' : 'HATA'})`, { amount: parseFloat(amount), plateNumber, cardNumber: debitResult.cardNumber, transactionNumber: debitResult.transactionNumber, barrierOpened }, { branchId });

      // Ödeme başarılı → ilgili PAYMENT_FAILED uyarılarını otomatik çöz
      try {
        const { AlertService } = require('./alert.service');
        AlertService.autoResolveByPlate(plateNumber, `Ödeme başarılı (₺${amount})`, io);
      } catch (_) {}

      // Abone değilse e-Fatura oluştur (abonelerin faturası abonelik yenilemede kesilir)
      if (plateNumber) {
        const vl = await prisma.vehicleLog.findUnique({ where: { id: vehicleLogId }, select: { isSubscriber: true } });
        if (!vl?.isSubscriber) {
          const { InvoiceService } = require('./invoice.service');
          InvoiceService.createInvoiceForPayment(payment.id).catch(e => logger.error(`[Fatura] ${e.message}`));
        }
      }

      return { success: true, payment, barrierOpened };

    } catch (err) {
      // Ödeme başarısız — ama bridge/operatör arada ödeme almış olabilir, önce kontrol et
      try {
        const alreadyPaid = await prisma.payment.findFirst({ where: { vehicleLogId, status: 'COMPLETED' } });
        if (alreadyPaid) {
          // Bridge/operatör zaten ödeme almış, status'e dokunma
          logger.info(`[autoCharge] ${plateNumber} ödeme zaten bridge üzerinden alınmış — status korunuyor`);
        } else {
          await prisma.vehicleLog.updateMany({
            where: { id: vehicleLogId, status: { in: ['EXITING'] } },
            data: { status: 'PAYMENT_PENDING' },
          });
        }
      } catch (_) {}

      // Frontend'e hata bildirimi (branch + control center)
      let branchName = '';
      try { branchName = (await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } }))?.name || ''; } catch (_) {}
      const failData = { vehicleLogId, plateNumber, branchId, branchName, amount: parseFloat(amount), error: err.message };
      io?.to([`branch:${branchId}`, 'control-center']).emit('payment-failed', failData);

      // Kontrol merkezi uyarısı
      try {
        const { AlertService } = require('./alert.service');
        await AlertService.createAlert({ branchId, type: 'PAYMENT_FAILED', severity: 'CRITICAL', title: `Ödeme başarısız: ${plateNumber} (₺${amount})`, details: { error: err.message, vehicleLogId }, plateNumber, cameraId: camera?.id, gateId: camera?.gateId }, io);
      } catch (alertErr) {
        logger.error(`[Alert] PAYMENT_FAILED alert oluşturulamadı: ${alertErr.message}`);
      }

      logger.warn(`Otomatik ödeme başarısız: ${plateNumber} - ${err.message}`);
      SystemLogService.error('PAYMENT', `Otomatik ödeme başarısız: ${plateNumber}`, { amount: parseFloat(amount), plateNumber, error: err.message }, { branchId });

      // Push bildirim — ödeme başarısız
      try { const { PushService } = require('./push.service'); PushService.notifyPaymentFailed(plateNumber, camera?.branch?.name || '', parseFloat(amount)); } catch {}

      return { success: false, error: err.message };
    } finally {
      _activeCharges.delete(vehicleLogId);
    }
  }

  /**
   * Temassız banka/kredi kartı ile ödeme (validatör cihaz üzerinden)
   */
  static async chargeWithContactless({ vehicleLogId, maskedPan, providerTransactionId, branchId }) {
    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true },
    });

    if (!vehicleLog) throw new Error('Araç kaydı bulunamadı');

    const existingPayment = await prisma.payment.findFirst({ where: { vehicleLogId, status: 'COMPLETED' } });
    if (existingPayment) throw new Error('Bu araç için ödeme zaten alınmış');

    const amount = parseFloat(vehicleLog.amount || 0);
    if (amount <= 0) throw new Error('Ödenecek tutar yok');

    const transactionId = providerTransactionId || `TK-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

    const payment = await prisma.payment.create({
      data: {
        branchId: vehicleLog.branchId,
        vehicleLogId: vehicleLog.id,
        amount,
        paymentMethod: 'TEMASSIZ_KART',
        status: 'COMPLETED',
        transactionId,
        providerData: { maskedPan, method: 'contactless' },
        paidAt: new Date(),
        description: `Temassız kart ödeme - ${vehicleLog.plateNumber}`,
      },
    });

    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { status: 'EXITED' },
    });

    logger.info(`Temassız kart ödeme: ₺${amount} - ${vehicleLog.plateNumber} (Kart: ${maskedPan})`);
    SystemLogService.info('PAYMENT', `Temassız kart ödeme: ₺${amount} - ${vehicleLog.plateNumber}`, { amount, plateNumber: vehicleLog.plateNumber, maskedPan }, { branchId: vehicleLog.branchId });

    // Abone değilse e-Fatura oluştur
    if (!vehicleLog.isSubscriber) {
      const { InvoiceService } = require('./invoice.service');
      InvoiceService.createInvoiceForPayment(payment.id).catch(e => logger.error(`[Fatura] ${e.message}`));
    }

    return payment;
  }

  /**
   * Abonelik ödemesi (otomatik yenileme)
   */
  static async chargeSubscription(subscriberId) {
    const subscriber = await prisma.subscriber.findUnique({
      where: { id: subscriberId },
      include: { tariff: true, branch: true },
    });

    if (!subscriber) throw new Error('Abone bulunamadı');

    const amount = parseFloat(subscriber.tariff.price);

    const payment = await prisma.payment.create({
      data: {
        branchId: subscriber.branchId,
        subscriberId: subscriber.id,
        amount,
        paymentMethod: subscriber.paymentMethod,
        status: 'COMPLETED',
        paidAt: new Date(),
        description: `Abonelik yenileme - ${subscriber.name} (${subscriber.tariff.name})`,
      },
    });

    const newEndDate = new Date(subscriber.endDate);
    if (subscriber.tariff.type === 'YEARLY') {
      newEndDate.setFullYear(newEndDate.getFullYear() + 1);
    } else {
      newEndDate.setMonth(newEndDate.getMonth() + 1);
    }

    await prisma.subscriber.update({
      where: { id: subscriberId },
      data: { endDate: newEndDate, status: 'ACTIVE' },
    });

    SystemLogService.info('SUBSCRIBER', `Abonelik yenilendi: ${subscriber.name} (${subscriber.tariff.name})`, { amount, subscriberName: subscriber.name, tariffName: subscriber.tariff.name, newEndDate }, { branchId: subscriber.branchId });

    // E-Fatura oluştur (fire-and-forget)
    const { InvoiceService } = require('./invoice.service');
    InvoiceService.createInvoiceForPayment(payment.id).then(async (invoice) => {
      // Kurumsal abone ise münferidi iptal edip kurumsal kes
      if (invoice && subscriber.invoiceType === 'KURUMSAL' && subscriber.companyName && subscriber.taxNo) {
        try {
          await InvoiceService.reissueAsCorporate(invoice.id, {
            companyName: subscriber.companyName,
            taxNo: subscriber.taxNo,
            taxOffice: subscriber.taxOffice || '',
            address: subscriber.companyAddress || '',
            email: subscriber.email || null,
            phone: subscriber.phone || null,
          });
        } catch (e) { logger.error(`[Fatura] Kurumsal abone fatura hatası: ${e.message}`); }
      }
    }).catch(e => logger.error(`[Fatura] ${e.message}`));

    return payment;
  }

  /**
   * Serial-bridge üzerinden yapılan ödemeyi kaydet
   *
   * Frontend serial-bridge ile DLL'den ödeme aldıktan sonra
   * bu endpoint'e sonucu bildirir. Backend sadece kaydeder + bariyer açar.
   */
  static async recordExternalPayment({ vehicleLogId, amount, paymentMethod, providerData, branchId }) {
    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      include: { branch: true },
    });

    if (!vehicleLog) throw new Error('Araç kaydı bulunamadı');

    const existingPayment = await prisma.payment.findFirst({ where: { vehicleLogId } });
    if (existingPayment?.status === 'COMPLETED') throw new Error('Bu araç için ödeme zaten alınmış');

    const finalAmount = parseFloat(amount || vehicleLog.amount || 0);
    if (finalAmount <= 0) throw new Error('Ödenecek tutar yok');

    // Mevcut PENDING/FAILED payment varsa güncelle, yoksa oluştur
    const paymentData = {
      branchId: branchId || vehicleLog.branchId,
      vehicleLogId: vehicleLog.id,
      amount: finalAmount,
      paymentMethod: paymentMethod || 'KENTKART',
      status: 'COMPLETED',
      transactionId: null, // şimdilik devre dışı
      providerData: {
        method: 'serial_bridge',
        transactionNumber: providerData?.transactionNumber, // referans için providerData'da tutulur
        ...providerData,
      },
      paidAt: new Date(),
      description: `${paymentMethod === 'TEMASSIZ_KART' ? 'Temassız kart' : 'Kentkart'} ödeme (bridge) - ${vehicleLog.plateNumber}`,
    };

    let payment;
    if (existingPayment) {
      payment = await prisma.payment.update({
        where: { id: existingPayment.id },
        data: paymentData,
      });
    } else {
      payment = await prisma.payment.create({ data: paymentData });
    }

    await prisma.vehicleLog.update({
      where: { id: vehicleLogId },
      data: { status: 'EXITED' },
    });

    // Bariyer açma payment.routes.js'te fire-and-forget olarak yapılıyor
    // Burada tekrar açma — çifte tetikleme önlenir
    try { /* bariyer açma kaldırıldı */ } catch (barrierErr) {
      logger.error(`[Bridge Ödeme] Bariyer açma hatası: ${barrierErr.message}`);
    }

    logger.info(`Bridge ödeme kaydı: ₺${finalAmount} - ${vehicleLog.plateNumber}`);
    SystemLogService.info('PAYMENT', `Bridge ödeme: ₺${finalAmount} - ${vehicleLog.plateNumber}`, { amount: finalAmount, plateNumber: vehicleLog.plateNumber, ...providerData }, { branchId: branchId || vehicleLog.branchId });

    // Abone değilse e-Fatura oluştur
    if (!vehicleLog.isSubscriber) {
      const { InvoiceService } = require('./invoice.service');
      InvoiceService.createInvoiceForPayment(payment.id).catch(e => logger.error(`[Fatura] ${e.message}`));
    }

    return payment;
  }

  /**
   * Ödeme iadesi — KentKart veya manuel
   */
  static async refundPayment(paymentId, reason, userId) {
    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: { vehicleLog: true },
    });
    if (!payment) throw new Error('Ödeme bulunamadı');
    if (payment.status === 'REFUNDED') throw new Error('Bu ödeme zaten iade edilmiş');
    if (payment.status !== 'COMPLETED') throw new Error('Sadece tamamlanmış ödemeler iade edilebilir');

    await prisma.payment.update({
      where: { id: paymentId },
      data: {
        status: 'REFUNDED',
        description: `${payment.description || ''} | İADE: ${reason || 'Operatör iadesi'}`,
      },
    });

    logger.info(`Ödeme iade edildi: ₺${payment.amount} - ${payment.vehicleLog?.plateNumber || paymentId} (${reason || 'Sebep belirtilmedi'})`);
    SystemLogService.info('PAYMENT', `Ödeme iadesi: ₺${payment.amount}`, {
      paymentId, amount: parseFloat(payment.amount), reason,
      plateNumber: payment.vehicleLog?.plateNumber,
    }, { branchId: payment.branchId });

    return payment;
  }

  /**
   * Günlük rapor
   */
  static async getDailyReport(branchId, date, type = 'transit') {
    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    const where = {
      paidAt: { gte: startOfDay, lte: endOfDay },
      status: 'COMPLETED',
      ...(branchId && { branchId }),
    };
    // Tür filtresi: 'transit' = sadece araç geçiş ödemeleri, 'subscription' = sadece abonelik, 'all' = ikisi
    if (type === 'transit') where.vehicleLogId = { not: null };
    else if (type === 'subscription') where.subscriberId = { not: null };

    const payments = await prisma.payment.findMany({
      where,
      include: {
        vehicleLog: true,
        subscriber: { select: { name: true, plateNumber: true } },
        branch: { select: { id: true, name: true } },
      },
    });

    const summary = {
      totalRevenue: payments.reduce((sum, p) => sum + parseFloat(p.amount), 0),
      kentkartRevenue: payments.filter((p) => p.paymentMethod === 'KENTKART').reduce((sum, p) => sum + parseFloat(p.amount), 0),
      temassizKartRevenue: payments.filter((p) => p.paymentMethod === 'TEMASSIZ_KART').reduce((sum, p) => sum + parseFloat(p.amount), 0),
      totalTransactions: payments.length,
      kentkartCount: payments.filter((p) => p.paymentMethod === 'KENTKART').length,
      temassizKartCount: payments.filter((p) => p.paymentMethod === 'TEMASSIZ_KART').length,
    };

    return { summary, payments };
  }
}

module.exports = { PaymentService };
