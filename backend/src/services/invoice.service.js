/**
 * ParkNet - Fatura Servisi
 *
 * Ödeme tamamlandığında otomatik e-Arşiv fatura oluşturur.
 * İZİBİZ SOAP API ile GİB'e gönderir.
 * Başarısız faturalar cron ile tekrar denenir.
 */

const crypto = require('crypto');
const { prisma } = require('../config/database');
const logger = require('../config/logger');
const { IzibizService } = require('./izibiz.service');
const { SettingsService } = require('./settings.service');
const { buildEArchiveInvoiceXml } = require('./ubl-template.service');

const DEFAULT_VAT_RATE = 20;
const MAX_RETRY = 5;
const PREFIX = () => process.env.IZIBIZ_INVOICE_PREFIX || 'OTO';

class InvoiceService {
  /**
   * Ödeme için fatura oluştur ve gönder
   * Fire-and-forget — hata fırlatmaz, loglar.
   *
   * @param {string} paymentId
   * @param {object} [opts]
   * @param {boolean} [opts.force] - true ise şube `invoiceEnabled` kontrolünü atla (manuel operatör işlemi için)
   */
  static async createInvoiceForPayment(paymentId, opts = {}) {
    try {
      // İZİBİZ entegrasyonu arayüzden KAPATILDIYSA hiç fatura üretme/gönderme (kill-switch — force dahil bypass edilemez).
      // Sessizce çık: ödeme akışını kırmaz, hata vermez.
      if (!(await SettingsService.izibizEnabled())) {
        logger.debug(`[Fatura] İZİBİZ kapalı — fatura üretilmedi (payment=${paymentId})`);
        return null;
      }

      // Aynı payment için zaten fatura var mı?
      const existing = await prisma.invoice.findUnique({ where: { paymentId } });
      if (existing) {
        logger.debug(`[Fatura] Zaten mevcut: payment=${paymentId}, invoice=${existing.invoiceNumber}`);
        return existing;
      }

      const payment = await prisma.payment.findUnique({
        where: { id: paymentId },
        include: {
          branch: { select: { id: true, name: true, paymentEnabled: true, invoiceEnabled: true, city: true, district: true, vatRate: true } },
          vehicleLog: { select: { plateNumber: true, duration: true, entryTime: true, exitTime: true } },
          subscriber: { select: { name: true, phone: true, email: true, tcNo: true, plateNumber: true, invoiceType: true, companyName: true, taxNo: true, taxOffice: true, companyAddress: true, billingAddress: true, billingCity: true, billingDistrict: true } },
        },
      });

      if (!payment) {
        logger.error(`[Fatura] Payment bulunamadı: ${paymentId}`);
        return null;
      }

      // ÖDEME ALINMADAN FATURA KESME: yalnız tamamlanmış (tahsil edilmiş) ödemeye fatura.
      // PENDING/FAILED ödemede (ör. online ödeme başlatıldı ama tamamlanmadı) fatura oluşmaz.
      if (payment.status !== 'COMPLETED') {
        logger.debug(`[Fatura] Ödeme tamamlanmamış (status=${payment.status}) — fatura kesilmedi (payment=${paymentId})`);
        return null;
      }

      // Tutar 0 veya FREE ise fatura kesme (HARD — bypass yok)
      const amount = parseFloat(payment.amount);
      if (amount <= 0 || payment.paymentMethod === 'FREE') {
        return null;
      }

      // ŞUBE BAYRAKLARI: otomatik fatura için şubede HEM ödeme HEM e-fatura açık olmalı.
      // (paymentEnabled kapalı = şube ücret almıyor → fatura olmamalı; invoiceEnabled kapalı = otomatik fatura istenmiyor.)
      // `force` (manuel operatör "fatura kes") şube bayraklarını bypass edebilir — ama global İZİBİZ kill-switch'i,
      // ödeme COMPLETED ve tutar>0 koşulları force ile DAHİ bypass edilemez (yukarıda).
      if ((!payment.branch?.paymentEnabled || !payment.branch?.invoiceEnabled) && !opts.force) {
        logger.debug(`[Fatura] Şube bayrağı kapalı: ${payment.branch?.name} (ödeme=${payment.branch?.paymentEnabled}, fatura=${payment.branch?.invoiceEnabled}, payment=${paymentId})`);
        return null;
      }

      // Fatura numarası oluştur
      const invoiceNumber = await this.generateInvoiceNumber();
      const invoiceUuid = crypto.randomUUID();

      // KDV hesapla (tutar KDV dahil gelir, KDV'yi ayır)
      const VAT_RATE = payment.branch?.vatRate ?? DEFAULT_VAT_RATE;
      const totalAmount = amount;
      const netAmount = totalAmount / (1 + VAT_RATE / 100);
      const vatAmount = totalAmount - netAmount;

      // Alıcı bilgileri — bireysel/kurumsal ayrımı
      const isSubscription = !!payment.subscriberId;
      const sub = payment.subscriber;
      const isKurumsal = sub?.invoiceType === 'KURUMSAL' && sub?.taxNo;

      const plateNumber = payment.vehicleLog?.plateNumber || sub?.plateNumber || '';
      const buyerName = isKurumsal ? (sub.companyName || sub.name) : (sub?.name || plateNumber || 'NİHAİ TÜKETİCİ');
      const buyerTcNo = isKurumsal ? null : (sub?.tcNo || '11111111111');
      const buyerTaxNo = isKurumsal ? sub.taxNo : null;
      const buyerEmail = sub?.email || null;
      const buyerPhone = sub?.phone || null;
      const buyerAddress = isKurumsal ? (sub.companyAddress || sub.billingAddress) : (sub?.billingAddress || null);
      const buyerCity = sub?.billingCity || payment.branch?.city || 'Erzurum';
      const buyerDistrict = sub?.billingDistrict || payment.branch?.district || 'Merkez';

      // Fatura satırı
      const branchName = payment.branch?.name || 'ParkNet';
      let lineName;
      if (isSubscription) {
        lineName = `${branchName} — Otopark Abonelik Ücreti — ${plateNumber}`;
      } else {
        const duration = payment.vehicleLog?.duration || 0;
        lineName = `${branchName} — Otopark Kullanım Ücreti — ${plateNumber} (${duration} dk)`;
      }

      // Kurumsal & VKN varsa: GİB e-Fatura mükellefi olup olmadığını kontrol et
      let docType = 'EARSIV';
      let receiverAlias = null;
      if (isKurumsal && buyerTaxNo) {
        try {
          const check = await IzibizService.checkEFaturaRegistered(buyerTaxNo);
          if (check.registered && check.aliases?.length > 0) {
            docType = 'EFATURA';
            receiverAlias = check.aliases[0];
            logger.info(`[Fatura] ${buyerTaxNo} e-Fatura mükellefi → ${receiverAlias}`);
          }
        } catch (e) {
          logger.warn(`[Fatura] e-Fatura check başarısız (${buyerTaxNo}): ${e.message} — e-Arşiv ile devam`);
        }
      }

      // UBL XML oluştur
      const ublXml = buildEArchiveInvoiceXml({
        invoiceNumber,
        invoiceUuid,
        issueDate: payment.paidAt || new Date(),
        buyerName,
        buyerTcNo,
        buyerTaxNo,
        buyerEmail,
        buyerPhone,
        buyerAddress,
        buyerCity,
        buyerDistrict,
        buyerTaxOffice: isKurumsal ? sub.taxOffice : null,
        lines: [{
          name: lineName,
          quantity: 1,
          unitPrice: netAmount,
          vatRate: VAT_RATE,
        }],
        totalAmount,
        vatAmount,
        netAmount,
        notes: `${payment.branch?.name || 'ParkNet'} — ${plateNumber}${isKurumsal ? ` — VD: ${sub.taxOffice || ''}` : ''}`,
        documentType: docType,
        receiverAlias,
      });

      // Veritabanına kaydet
      const invoice = await prisma.invoice.create({
        data: {
          branchId: payment.branchId,
          paymentId: payment.id,
          invoiceNumber,
          invoiceUuid,
          prefix: PREFIX(),
          buyerName,
          buyerTcNo: buyerTcNo || null,
          buyerTaxNo: buyerTaxNo || null,
          buyerEmail,
          buyerPhone,
          plateNumber,
          amount: netAmount,
          vatRate: VAT_RATE,
          vatAmount,
          totalAmount,
          ublXml,
          documentType: docType,
          description: lineName,
          status: 'QUEUED',
        },
      });

      logger.info(`[Fatura] Oluşturuldu: ${invoiceNumber} — ₺${totalAmount.toFixed(2)} (${plateNumber})`);

      // Geçiş kaydına fatura numarasını yaz
      if (payment.vehicleLogId) {
        await prisma.vehicleLog.update({
          where: { id: payment.vehicleLogId },
          data: { invoiceNumber },
        }).catch(() => {});
      }

      // İZİBİZ'e gönder
      await this.sendToIzibiz(invoice.id);

      return invoice;
    } catch (err) {
      logger.error(`[Fatura] Oluşturma hatası (payment=${paymentId}): ${err.message}`);
      return null;
    }
  }

  /**
   * Faturayı İZİBİZ'e gönder (documentType'a göre e-Arşiv veya e-Fatura kanalı)
   */
  static async sendToIzibiz(invoiceId) {
    try {
      const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
      if (!invoice || !invoice.ublXml) return;

      const isEFatura = invoice.documentType === 'EFATURA';
      const result = isEFatura
        ? await IzibizService.sendEFatura(invoice.ublXml, invoice.invoiceUuid)
        : await IzibizService.sendInvoice(invoice.ublXml, invoice.invoiceUuid);

      if (result.success) {
        // İZİBİZ portal linkini kaydet (webKey = WEB_KEY = PDF URL'i)
        const webKey = result.webKey || result.response?.WEB_KEY || result.response?.REQUEST_RETURN?.WEB_KEY || null;
        await prisma.invoice.update({
          where: { id: invoiceId },
          data: {
            status: result.status === 'SUCCEEDED' ? 'SUCCEEDED' : 'SENT',
            izibizStatus: result.status,
            izibizResponse: result.response || result.rawResponse || null,
            ...(webKey ? { pdfUrl: webKey } : {}),
          },
        });
        logger.info(`[Fatura] Gönderildi: ${invoice.invoiceNumber} → ${result.status}`);

        // Test modunda direkt SUCCEEDED olur
        if (result.status === 'SUCCEEDED') {
          await this.onInvoiceSucceeded(invoiceId);
        }
      } else {
        await prisma.invoice.update({
          where: { id: invoiceId },
          data: {
            status: 'FAILED',
            izibizStatus: result.status,
            errorMessage: result.error,
            izibizResponse: result.response || null,
            retryCount: { increment: 1 },
            lastRetryAt: new Date(),
          },
        });
        logger.error(`[Fatura] Gönderilemedi: ${invoice.invoiceNumber} — ${result.error}`);
      }
    } catch (err) {
      logger.error(`[Fatura] sendToIzibiz hatası (id=${invoiceId}): ${err.message}`);
      await prisma.invoice.update({
        where: { id: invoiceId },
        data: {
          status: 'FAILED',
          errorMessage: err.message,
          retryCount: { increment: 1 },
          lastRetryAt: new Date(),
        },
      }).catch(() => {});
    }
  }

  /**
   * Fatura başarılı olduktan sonra müşteriye SMS gönder
   */
  static async onInvoiceSucceeded(invoiceId) {
    try {
      const invoice = await prisma.invoice.findUnique({
        where: { id: invoiceId },
        include: { branch: { select: { name: true } } },
      });
      if (!invoice || invoice.smsDelivered) return;

      // Güvenlik: 1 saatten eski faturalara otomatik SMS atma (geç transition olan birikmiş kayıtlar spam yapmasın)
      const ageMs = Date.now() - new Date(invoice.createdAt).getTime();
      if (ageMs > 60 * 60 * 1000) {
        logger.info(`[Fatura] Otomatik SMS atlandı (eski fatura, ${Math.round(ageMs / 60000)}dk): ${invoice.invoiceNumber}`);
        await prisma.invoice.update({ where: { id: invoiceId }, data: { smsDelivered: true } });
        return;
      }

      if (invoice.buyerPhone) {
        const { sendSms } = require('./sms.service');
        // Öncelik: İZİBİZ portal linki (pdfUrl = WEB_KEY). Yoksa iç fallback.
        const baseUrl = process.env.PUBLIC_URL || process.env.FRONTEND_URL || '';
        const invoiceUrl = invoice.pdfUrl || `${baseUrl}/fatura/${invoice.id}`;
        const message = `ParkNet e-Fatura\nTutar: ${Number(invoice.totalAmount).toFixed(2)} TL\n${invoice.branch?.name || 'ParkNet'}\nFaturanizi goruntulemek icin: ${invoiceUrl}`;
        const result = await sendSms(invoice.buyerPhone, message);
        if (result.success) {
          await prisma.invoice.update({ where: { id: invoiceId }, data: { smsDelivered: true } });
        }
      }
    } catch (err) {
      logger.error(`[Fatura] SMS gönderim hatası: ${err.message}`);
    }
  }

  /**
   * Atomik fatura numarası üretimi (race-safe, DB seviyesinde increment)
   * Format: OTO2026000000001 (3 prefix + 4 yıl + 9 sıra = 16 karakter)
   */
  static async generateInvoiceNumber() {
    const year = new Date().getFullYear();
    const prefix = PREFIX();

    const result = await prisma.$transaction(async (tx) => {
      const seq = await tx.invoiceSequence.upsert({
        where: { prefix_year: { prefix, year } },
        update: { lastSeq: { increment: 1 } },
        create: { id: `${prefix}-${year}`, prefix, year, lastSeq: 1 },
      });
      return seq.lastSeq;
    });

    return `${prefix}${year}${String(result).padStart(9, '0')}`;
  }

  /**
   * Başarısız faturaları tekrar dene (cron tarafından çağrılır)
   */
  static async retryFailed() {
    // İZİBİZ kapalıysa hiç deneme yapma (sessiz no-op).
    if (!(await SettingsService.izibizEnabled())) return;
    const failedInvoices = await prisma.invoice.findMany({
      where: {
        status: 'FAILED',
        retryCount: { lt: MAX_RETRY },
      },
      orderBy: { lastRetryAt: 'asc' },
      take: 10,
    });

    for (const invoice of failedInvoices) {
      // Exponential backoff: 2^retryCount dakika bekle
      const backoffMs = Math.pow(2, invoice.retryCount) * 60 * 1000;
      const lastRetry = invoice.lastRetryAt ? new Date(invoice.lastRetryAt).getTime() : 0;
      if (Date.now() - lastRetry < backoffMs) continue;

      logger.info(`[Fatura] Tekrar deneniyor (${invoice.retryCount + 1}/${MAX_RETRY}): ${invoice.invoiceNumber}`);
      await this.sendToIzibiz(invoice.id);
    }
  }

  /**
   * Bekleyen faturaların durumunu sorgula (SENT/PROCESSING)
   */
  static async pollPendingStatuses() {
    // İZİBİZ kapalıysa durum sorgulama yapma (sessiz no-op).
    if (!(await SettingsService.izibizEnabled())) return;
    const pendingInvoices = await prisma.invoice.findMany({
      where: { status: { in: ['SENT', 'PROCESSING'] } },
      take: 20,
    });

    for (const invoice of pendingInvoices) {
      try {
        const result = await IzibizService.getInvoiceStatus(invoice.invoiceUuid);

        if (result.status === 'SUCCEEDED' || result.status === 'SIGNED') {
          await prisma.invoice.update({
            where: { id: invoice.id },
            data: {
              status: 'SUCCEEDED',
              izibizStatus: result.description || result.status,
              ...(result.pdfUrl ? { pdfUrl: result.pdfUrl } : {}),
            },
          });
          logger.info(`[Fatura] Onaylandı: ${invoice.invoiceNumber}`);
          await this.onInvoiceSucceeded(invoice.id);
        } else if (result.status === 'FAILED') {
          await prisma.invoice.update({
            where: { id: invoice.id },
            data: { status: 'FAILED', izibizStatus: result.description || result.status, errorMessage: result.description || result.error },
          });
        } else if (result.status === 'PROCESSING') {
          await prisma.invoice.update({
            where: { id: invoice.id },
            data: { status: 'PROCESSING', izibizStatus: result.description || result.status },
          });
        }
      } catch (err) {
        logger.error(`[Fatura] Durum sorgulama hatası: ${invoice.invoiceNumber} — ${err.message}`);
      }
    }
  }

  /**
   * Kurumsal fatura yeniden düzenleme
   * Mevcut münferit e-Arşivi iptal eder, yeni fatura kurumsal bilgilerle kesilir.
   *
   * @param {string} invoiceId
   * @param {object} corporate
   * @param {string} corporate.companyName
   * @param {string} corporate.taxNo - VKN (10 hane tüzel / 11 hane şahıs)
   * @param {string} corporate.taxOffice
   * @param {string} [corporate.address]
   * @param {string} [corporate.email]
   * @param {string} [corporate.phone]
   * @param {string} [corporate.documentType] - 'EARSIV' (default) | 'EFATURA'
   * @param {string} [corporate.receiverAlias] - EFATURA için PK alias (ör: urn:mail:defaultpk@firma.com.tr)
   * @returns {object} Yeni fatura
   */
  static async reissueAsCorporate(invoiceId, corporate) {
    const documentType = corporate.documentType === 'EFATURA' ? 'EFATURA' : 'EARSIV';
    const receiverAlias = corporate.receiverAlias || null;
    if (documentType === 'EFATURA' && !receiverAlias) {
      throw new Error('e-Fatura için alıcı PK alias zorunludur (GİB kullanıcı listesinden alınmalı)');
    }
    const oldInvoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        payment: {
          include: {
            branch: { select: { id: true, name: true, city: true, district: true, vatRate: true } },
            vehicleLog: { select: { plateNumber: true, duration: true } },
            subscriber: { select: { name: true, plateNumber: true } },
          },
        },
      },
    });

    if (!oldInvoice) throw new Error('Fatura bulunamadı');
    if (oldInvoice.status === 'CANCELLED') throw new Error('Bu fatura zaten iptal edilmiş');
    if (oldInvoice.buyerTaxNo) throw new Error('Bu fatura zaten kurumsal olarak kesilmiş');

    // 1. İZİBİZ'den eski faturayı iptal et
    if (oldInvoice.invoiceUuid) {
      const cancelResult = await IzibizService.cancelInvoice(oldInvoice.invoiceUuid);
      if (!cancelResult.success) {
        logger.warn(`[Fatura] İZİBİZ iptal başarısız (devam ediliyor): ${oldInvoice.invoiceNumber} — ${cancelResult.error}`);
      } else {
        logger.info(`[Fatura] İZİBİZ'den iptal edildi: ${oldInvoice.invoiceNumber}`);
      }
    }

    // 2. DB'de eski faturayı iptal et
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        status: 'CANCELLED',
        errorMessage: `Kurumsal fatura ile değiştirildi. Yeni alıcı: ${corporate.companyName} (VKN: ${corporate.taxNo})`,
      },
    });

    logger.info(`[Fatura] Muhtelif fatura iptal edildi: ${oldInvoice.invoiceNumber} → Kurumsal: ${corporate.companyName}`);

    // 2. Yeni kurumsal fatura oluştur
    const invoiceNumber = await this.generateInvoiceNumber();
    const invoiceUuid = crypto.randomUUID();

    const CORP_VAT_RATE = oldInvoice.vatRate || oldInvoice.payment?.branch?.vatRate || DEFAULT_VAT_RATE;
    const totalAmount = parseFloat(oldInvoice.totalAmount);
    const netAmount = parseFloat(oldInvoice.amount);
    const vatAmount = parseFloat(oldInvoice.vatAmount);
    const plateNumber = oldInvoice.payment?.vehicleLog?.plateNumber
      || oldInvoice.payment?.subscriber?.plateNumber || '';

    const branchName = oldInvoice.payment?.branch?.name || 'ParkNet';
    const lineName = oldInvoice.description || `${branchName} — Otopark Kullanım Ücreti — ${plateNumber}`;

    const ublXml = buildEArchiveInvoiceXml({
      invoiceNumber,
      invoiceUuid,
      issueDate: new Date(),
      buyerName: corporate.companyName,
      buyerTaxNo: corporate.taxNo,
      buyerEmail: corporate.email || null,
      buyerPhone: corporate.phone || null,
      buyerAddress: corporate.address || null,
      buyerCity: oldInvoice.payment?.branch?.city || 'Erzurum',
      buyerDistrict: corporate.taxOffice || oldInvoice.payment?.branch?.district || 'Merkez',
      lines: [{
        name: lineName,
        quantity: 1,
        unitPrice: netAmount,
        vatRate: CORP_VAT_RATE,
      }],
      totalAmount,
      vatAmount,
      netAmount,
      notes: `${oldInvoice.payment?.branch?.name || 'ParkNet'} — ${plateNumber} — VD: ${corporate.taxOffice || ''}`,
      documentType,
      receiverAlias,
    });

    const paymentId = oldInvoice.paymentId;

    // payment ilişkisini eski faturadan kaldır (unique constraint)
    if (paymentId) {
      await prisma.invoice.update({ where: { id: invoiceId }, data: { paymentId: null } });
    }

    const newInvoice = await prisma.invoice.create({
      data: {
        branchId: oldInvoice.branchId,
        paymentId: paymentId || null,
        invoiceNumber,
        invoiceUuid,
        prefix: PREFIX(),
        documentType,
        buyerName: corporate.companyName,
        buyerTaxNo: corporate.taxNo,
        buyerTcNo: null,
        buyerEmail: corporate.email || null,
        buyerPhone: corporate.phone || null,
        plateNumber,
        amount: netAmount,
        vatRate: CORP_VAT_RATE,
        vatAmount,
        totalAmount,
        ublXml,
        description: `${lineName} [${documentType === 'EFATURA' ? 'e-Fatura' : 'Kurumsal e-Arşiv'} — ${corporate.companyName}]`,
        replacedInvoiceId: invoiceId,
        status: 'QUEUED',
      },
    });

    logger.info(`[Fatura] ${documentType} fatura oluşturuldu: ${invoiceNumber} — ${corporate.companyName} (VKN: ${corporate.taxNo})`);

    // Geçiş kaydına yeni fatura numarasını yaz
    if (paymentId) {
      const pmt = await prisma.payment.findUnique({ where: { id: paymentId }, select: { vehicleLogId: true } });
      if (pmt?.vehicleLogId) {
        await prisma.vehicleLog.update({ where: { id: pmt.vehicleLogId }, data: { invoiceNumber } }).catch(() => {});
      }
    }

    // İZİBİZ'e gönder
    await this.sendToIzibiz(newInvoice.id);

    return newInvoice;
  }

  /**
   * Şahıs fatura yeniden düzenleme — münferit e-Arşivi iptal eder, müşterinin TC bilgileriyle e-Arşiv keser.
   *
   * @param {string} invoiceId
   * @param {object} personal
   * @param {string} personal.name - Ad Soyad
   * @param {string} personal.tcNo - 11 haneli TCKN
   * @param {string} [personal.address]
   * @param {string} [personal.city]
   * @param {string} [personal.district]
   * @param {string} [personal.email]
   * @param {string} [personal.phone]
   * @returns {object} Yeni fatura
   */
  static async reissuePersonal(invoiceId, personal) {
    if (!personal?.tcNo || !/^\d{11}$/.test(personal.tcNo)) {
      throw new Error('TC Kimlik No 11 haneli olmalı');
    }
    if (!personal?.name || !personal.name.trim()) {
      throw new Error('Ad Soyad zorunlu');
    }

    const oldInvoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        payment: {
          include: {
            branch: { select: { id: true, name: true, city: true, district: true, vatRate: true } },
            vehicleLog: { select: { plateNumber: true, duration: true } },
            subscriber: { select: { name: true, plateNumber: true } },
          },
        },
      },
    });

    if (!oldInvoice) throw new Error('Fatura bulunamadı');
    if (oldInvoice.status === 'CANCELLED') throw new Error('Bu fatura zaten iptal edilmiş');
    if (oldInvoice.buyerTaxNo) throw new Error('Bu fatura kurumsal olarak kesilmiş — şahıs olarak değiştirilemez');
    // Zaten TC girilmişse, münferit anonim olmayabilir — ama replace her hâlükârda destekli
    if (oldInvoice.buyerTcNo && oldInvoice.buyerTcNo !== '11111111111') {
      logger.info(`[Fatura] ${oldInvoice.invoiceNumber} için şahıs bilgileri güncelleniyor`);
    }

    // 1. İZİBİZ'den eski faturayı iptal et
    if (oldInvoice.invoiceUuid) {
      const cancelResult = await IzibizService.cancelInvoice(oldInvoice.invoiceUuid);
      if (!cancelResult.success) {
        logger.warn(`[Fatura] İZİBİZ iptal başarısız (devam ediliyor): ${oldInvoice.invoiceNumber} — ${cancelResult.error}`);
      } else {
        logger.info(`[Fatura] İZİBİZ'den iptal edildi: ${oldInvoice.invoiceNumber}`);
      }
    }

    // 2. DB'de eski faturayı iptal et
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        status: 'CANCELLED',
        errorMessage: `Şahıs fatura ile değiştirildi. Yeni alıcı: ${personal.name.trim()} (TCKN: ${personal.tcNo})`,
      },
    });

    logger.info(`[Fatura] Münferit fatura iptal edildi: ${oldInvoice.invoiceNumber} → Şahıs: ${personal.name}`);

    // 3. Yeni şahıs faturası
    const invoiceNumber = await this.generateInvoiceNumber();
    const invoiceUuid = crypto.randomUUID();

    const VAT_RATE = oldInvoice.vatRate || oldInvoice.payment?.branch?.vatRate || DEFAULT_VAT_RATE;
    const totalAmount = parseFloat(oldInvoice.totalAmount);
    const netAmount = parseFloat(oldInvoice.amount);
    const vatAmount = parseFloat(oldInvoice.vatAmount);
    const plateNumber = oldInvoice.payment?.vehicleLog?.plateNumber
      || oldInvoice.payment?.subscriber?.plateNumber || '';

    const branchName = oldInvoice.payment?.branch?.name || 'ParkNet';
    const lineName = oldInvoice.description || `${branchName} — Otopark Kullanım Ücreti — ${plateNumber}`;

    const ublXml = buildEArchiveInvoiceXml({
      invoiceNumber,
      invoiceUuid,
      issueDate: new Date(),
      buyerName: personal.name.trim(),
      buyerTcNo: personal.tcNo,
      buyerEmail: personal.email || null,
      buyerPhone: personal.phone || null,
      buyerAddress: personal.address || null,
      buyerCity: personal.city || oldInvoice.payment?.branch?.city || 'Erzurum',
      buyerDistrict: personal.district || oldInvoice.payment?.branch?.district || 'Merkez',
      lines: [{
        name: lineName,
        quantity: 1,
        unitPrice: netAmount,
        vatRate: VAT_RATE,
      }],
      totalAmount,
      vatAmount,
      netAmount,
      notes: `${branchName} — ${plateNumber}`,
      documentType: 'EARSIV',
    });

    const paymentId = oldInvoice.paymentId;
    if (paymentId) {
      await prisma.invoice.update({ where: { id: invoiceId }, data: { paymentId: null } });
    }

    const newInvoice = await prisma.invoice.create({
      data: {
        branchId: oldInvoice.branchId,
        paymentId: paymentId || null,
        invoiceNumber,
        invoiceUuid,
        prefix: PREFIX(),
        documentType: 'EARSIV',
        buyerName: personal.name.trim(),
        buyerTcNo: personal.tcNo,
        buyerTaxNo: null,
        buyerEmail: personal.email || null,
        buyerPhone: personal.phone || null,
        plateNumber,
        amount: netAmount,
        vatRate: VAT_RATE,
        vatAmount,
        totalAmount,
        ublXml,
        description: `${lineName} [Şahıs — ${personal.name.trim()}]`,
        replacedInvoiceId: invoiceId,
        status: 'QUEUED',
      },
    });

    logger.info(`[Fatura] Şahıs faturası oluşturuldu: ${invoiceNumber} — ${personal.name} (TCKN: ${personal.tcNo})`);

    if (paymentId) {
      const pmt = await prisma.payment.findUnique({ where: { id: paymentId }, select: { vehicleLogId: true } });
      if (pmt?.vehicleLogId) {
        await prisma.vehicleLog.update({ where: { id: pmt.vehicleLogId }, data: { invoiceNumber } }).catch(() => {});
      }
    }

    await this.sendToIzibiz(newInvoice.id);
    return newInvoice;
  }

  /**
   * İstatistikler (admin panel için)
   */
  static async getStats(branchId, opts = {}) {
    const where = branchId ? { branchId } : {};
    // Tarih filtresi (paidAt — ödeme tarihi). InvoicesPage filtresi geçilirse bunu da uygula.
    const { startDate, endDate } = opts;
    if (startDate || endDate) {
      const parseYmd = (s, end = false) => {
        const [y, m, d] = String(s).split('-').map(Number);
        return new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
      };
      where.payment = { paidAt: {} };
      if (startDate) where.payment.paidAt.gte = parseYmd(startDate, false);
      if (endDate) where.payment.paidAt.lte = parseYmd(endDate, true);
    }

    const [total, succeeded, failed, queued] = await Promise.all([
      prisma.invoice.count({ where }),
      prisma.invoice.count({ where: { ...where, status: 'SUCCEEDED' } }),
      prisma.invoice.count({ where: { ...where, status: 'FAILED' } }),
      prisma.invoice.count({ where: { ...where, status: { in: ['QUEUED', 'SENT', 'PROCESSING'] } } }),
    ]);

    const totalAmountResult = await prisma.invoice.aggregate({
      where: { ...where, status: 'SUCCEEDED' },
      _sum: { totalAmount: true },
    });

    return {
      total,
      succeeded,
      failed,
      pending: queued,
      totalInvoicedAmount: parseFloat(totalAmountResult._sum.totalAmount || 0),
    };
  }
}

module.exports = { InvoiceService };
