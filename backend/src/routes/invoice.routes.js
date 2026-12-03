/**
 * ParkNet - Fatura API Route'ları
 */

const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const { InvoiceService } = require('../services/invoice.service');
const { SettingsService } = require('../services/settings.service');
const logger = require('../config/logger');

// İZİBİZ entegrasyonu KAPALIYKEN manuel fatura/iziBiz uçlarını net mesajla durdur (500 değil — bilgilendirir).
async function ensureIzibizEnabled(req, res, next) {
  try {
    if (!(await SettingsService.izibizEnabled())) {
      return res.status(409).json({ error: 'İZİBİZ entegrasyonu kapalı. Fatura işlemleri için Faturalar ekranından entegrasyonu açın.' });
    }
  } catch { /* ayar okunamazsa engelleme — varsayılan açık */ }
  next();
}

// ========== AYARLAR (İZİBİZ entegrasyonu aç/kapa) ==========
// Okuma: fatura ekranını görebilen roller. Yazma: yalnız ADMIN. (/:id route'undan ÖNCE tanımlı — gölgelenmesin.)
router.get('/settings', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    res.json({ izibizEnabled: await SettingsService.izibizEnabled() });
  } catch (err) { next(err); }
});

router.put('/settings', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const { izibizEnabled } = req.body;
    if (typeof izibizEnabled !== 'boolean') {
      return res.status(400).json({ error: 'izibizEnabled boolean olmalı' });
    }
    await SettingsService.set('izibizEnabled', izibizEnabled, req.user?.id || null);
    logger.info(`[Ayar] İZİBİZ entegrasyonu ${izibizEnabled ? 'AÇILDI' : 'KAPATILDI'} (${req.user?.email || req.user?.id || '-'})`);
    res.json({ izibizEnabled });
  } catch (err) { next(err); }
});

// Faturası olmayan ödemeleri listele
router.get('/uninvoiced-payments', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { branchId, limit = 50, offset = 0, startDate, endDate } = req.query;
    const where = {
      status: 'COMPLETED',
      amount: { gt: 0 },
      paymentMethod: { not: 'FREE' },
      invoice: null,
      subscriberId: null,
    };
    if (branchId) where.branchId = branchId;
    // ISO date string → LOCAL gün başı/sonu (UTC parse TZ kayması yapar)
    const parseYmd = (s, endOfDay = false) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
    };
    if (startDate || endDate) {
      where.paidAt = {};
      if (startDate) where.paidAt.gte = parseYmd(startDate, false);
      if (endDate) where.paidAt.lte = parseYmd(endDate, true);
    }

    const [payments, total, sum] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: {
          branch: { select: { name: true, invoiceEnabled: true } },
          vehicleLog: { select: { plateNumber: true, entryTime: true, exitTime: true, duration: true } },
          subscriber: { select: { name: true, plateNumber: true } },
        },
        orderBy: { paidAt: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.payment.count({ where }),
      prisma.payment.aggregate({ where, _sum: { amount: true } }),
    ]);

    const totalAmount = parseFloat(sum?._sum?.amount || 0);

    // Geriye uyumluluk: eski istemciler düz dizi bekliyor. Query'de `paginated=1` varsa {payments, total, totalAmount} döner.
    if (req.query.paginated === '1') {
      return res.json({ payments, total, totalAmount });
    }
    res.json(payments);
  } catch (err) { next(err); }
});

// Ödeme üzerinden manuel fatura oluştur
router.post('/create-for-payment/:paymentId', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE', 'MUHASEBE'), ensureIzibizEnabled, async (req, res, next) => {
  try {
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.paymentId },
      include: { invoice: true },
    });
    if (!payment) return res.status(404).json({ error: 'Ödeme bulunamadı' });
    if (payment.invoice) return res.status(400).json({ error: 'Bu ödeme için fatura zaten mevcut', invoice: payment.invoice });

    // Manuel çağrı — şube `invoiceEnabled` kapalıysa dahi kes (otomatik fatura kapalı, elle açılmış)
    const invoice = await InvoiceService.createInvoiceForPayment(req.params.paymentId, { force: true });
    if (!invoice) return res.status(400).json({ error: 'Fatura oluşturulamadı (tutar 0 olabilir)' });

    // Kurumsal bilgi geldiyse münferidi iptal edip kurumsal kes
    const { corporate } = req.body || {};
    if (corporate?.companyName && corporate?.taxNo) {
      const corpInvoice = await InvoiceService.reissueAsCorporate(invoice.id, {
        companyName: corporate.companyName.trim(),
        taxNo: corporate.taxNo.trim(),
        taxOffice: corporate.taxOffice?.trim() || '',
        address: corporate.address?.trim() || '',
        email: corporate.email?.trim() || null,
        phone: corporate.phone?.trim() || null,
      });
      return res.json({ success: true, invoice: corpInvoice });
    }

    res.json({ success: true, invoice });
  } catch (err) { next(err); }
});

// Fatura listesi (paginated, filterable)
router.get('/', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { branchId, status, startDate, endDate, limit = 50, offset = 0, search, dateField } = req.query;
    const where = {};

    if (branchId) where.branchId = branchId;
    if (status) where.status = status;
    if (search) where.invoiceNumber = { contains: search, mode: 'insensitive' };
    // dateField: 'paidAt' (ödeme tarihi — varsayılan) | 'createdAt' (fatura kesim tarihi)
    // ISO date string → LOCAL gün başı/sonu (TZ kayması olmasın)
    const parseYmdList = (s, endOfDay = false) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
    };
    if (startDate || endDate) {
      const start = startDate ? parseYmdList(startDate, false) : null;
      const end = endDate ? parseYmdList(endDate, true) : null;
      if (dateField === 'createdAt') {
        where.createdAt = {};
        if (start) where.createdAt.gte = start;
        if (end) where.createdAt.lte = end;
      } else {
        where.payment = { paidAt: {} };
        if (start) where.payment.paidAt.gte = start;
        if (end) where.payment.paidAt.lte = end;
      }
    }

    const [invoices, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        include: {
          branch: { select: { name: true } },
          payment: {
            select: {
              paymentMethod: true,
              vehicleLog: { select: { plateNumber: true } },
              subscriber: { select: { plateNumber: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.invoice.count({ where }),
    ]);

    res.json({ invoices, total });
  } catch (err) { next(err); }
});

// Fatura listesi Excel export
router.get('/export', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { branchId, status, startDate, endDate, dateField } = req.query;
    const where = {};
    if (branchId) where.branchId = branchId;
    if (status) where.status = status;

    const parseYmd = (s, end = false) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
    };
    if (startDate || endDate) {
      const start = startDate ? parseYmd(startDate, false) : null;
      const end = endDate ? parseYmd(endDate, true) : null;
      if (dateField === 'createdAt') {
        where.createdAt = {};
        if (start) where.createdAt.gte = start;
        if (end) where.createdAt.lte = end;
      } else {
        where.payment = { paidAt: {} };
        if (start) where.payment.paidAt.gte = start;
        if (end) where.payment.paidAt.lte = end;
      }
    }

    const invoices = await prisma.invoice.findMany({
      where,
      include: {
        branch: { select: { name: true } },
        payment: {
          select: {
            paymentMethod: true, paidAt: true,
            vehicleLog: { select: { plateNumber: true, duration: true } },
            subscriber: { select: { plateNumber: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const STATUS_LABELS = {
      QUEUED: 'Kuyrukta', SENT: 'Gönderildi', PROCESSING: 'İşleniyor',
      SIGNED: 'İmzalandı', SUCCEEDED: 'Başarılı', FAILED: 'Başarısız', CANCELLED: 'İptal',
    };
    const METHOD_LABELS = {
      KENTKART: 'KentKart', TEMASSIZ_KART: 'Temassız', FREE: 'Ücretsiz',
      ONLINE_HALKBANK: 'Halkbank POS', ONLINE_IYZICO: 'iyzico',
    };

    const rows = invoices.map(i => ({
      invoiceNumber: i.invoiceNumber || '-',
      documentType: i.documentType === 'EFATURA' ? 'e-Fatura' : 'e-Arşiv',
      issueDate: i.createdAt ? new Date(i.createdAt).toLocaleString('tr-TR') : '-',
      paidAt: i.payment?.paidAt ? new Date(i.payment.paidAt).toLocaleString('tr-TR') : '-',
      plateNumber: i.plateNumber || i.payment?.vehicleLog?.plateNumber || i.payment?.subscriber?.plateNumber || '-',
      buyerName: i.buyerName || '-',
      buyerTcNo: i.buyerTcNo || '-',
      buyerTaxNo: i.buyerTaxNo || '-',
      buyerPhone: i.buyerPhone || '-',
      buyerEmail: i.buyerEmail || '-',
      branchName: i.branch?.name || '-',
      paymentMethod: METHOD_LABELS[i.payment?.paymentMethod] || i.payment?.paymentMethod || '-',
      netAmount: parseFloat(i.amount || 0),
      vatRate: i.vatRate || 0,
      vatAmount: parseFloat(i.vatAmount || 0),
      totalAmount: parseFloat(i.totalAmount || 0),
      status: STATUS_LABELS[i.status] || i.status,
      izibizStatus: i.izibizStatus || '-',
      description: i.description || '-',
      pdfUrl: i.pdfUrl || '-',
    }));

    // Toplam satırı
    const totals = rows.reduce((acc, r) => ({
      net: acc.net + r.netAmount, vat: acc.vat + r.vatAmount, total: acc.total + r.totalAmount,
    }), { net: 0, vat: 0, total: 0 });
    rows.push({});
    rows.push({
      invoiceNumber: 'TOPLAM', buyerName: `${rows.length - 2} fatura`,
      netAmount: totals.net, vatAmount: totals.vat, totalAmount: totals.total,
    });

    const columns = [
      { key: 'invoiceNumber', header: 'Fatura No', width: 22 },
      { key: 'documentType', header: 'Tip', width: 10 },
      { key: 'issueDate', header: 'Kesim Tarihi', width: 18 },
      { key: 'paidAt', header: 'Ödeme Tarihi', width: 18 },
      { key: 'plateNumber', header: 'Plaka', width: 12 },
      { key: 'buyerName', header: 'Alıcı', width: 28 },
      { key: 'buyerTcNo', header: 'TCKN', width: 14 },
      { key: 'buyerTaxNo', header: 'VKN', width: 14 },
      { key: 'buyerPhone', header: 'Telefon', width: 14 },
      { key: 'buyerEmail', header: 'E-posta', width: 22 },
      { key: 'branchName', header: 'Şube', width: 18 },
      { key: 'paymentMethod', header: 'Ödeme Yöntemi', width: 14 },
      { key: 'netAmount', header: 'Matrah (₺)', width: 12 },
      { key: 'vatRate', header: 'KDV %', width: 8 },
      { key: 'vatAmount', header: 'KDV (₺)', width: 12 },
      { key: 'totalAmount', header: 'Toplam (₺)', width: 14 },
      { key: 'status', header: 'Durum', width: 12 },
      { key: 'izibizStatus', header: 'İZİBİZ', width: 14 },
      { key: 'description', header: 'Açıklama', width: 30 },
      { key: 'pdfUrl', header: 'Portal Link', width: 40 },
    ];

    const { ExportService } = require('../services/export.service');
    const buffer = await ExportService.generateExcel(rows, columns, 'Faturalar');

    const period = (startDate && endDate) ? `_${startDate}_${endDate}` : '';
    const filename = `Faturalar${period}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) { next(err); }
});

// Fatura istatistikleri
router.get('/stats', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { branchId, startDate, endDate } = req.query;
    const stats = await InvoiceService.getStats(branchId, { startDate, endDate });
    res.json(stats);
  } catch (err) { next(err); }
});

// Tek fatura detayı
router.get('/:id', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      include: {
        branch: { select: { name: true } },
        payment: {
          select: {
            paymentMethod: true, amount: true, paidAt: true,
            vehicleLog: { select: { plateNumber: true, entryTime: true, exitTime: true, duration: true } },
            subscriber: { select: { plateNumber: true, name: true, phone: true } },
          },
        },
      },
    });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    res.json(invoice);
  } catch (err) { next(err); }
});

// UBL XML indir
router.get('/:id/xml', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE', 'MUHASEBE'), async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      select: { invoiceNumber: true, ublXml: true },
    });
    if (!invoice || !invoice.ublXml) return res.status(404).json({ error: 'XML bulunamadı' });

    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoiceNumber || 'fatura'}.xml"`);
    res.send(invoice.ublXml);
  } catch (err) { next(err); }
});

// Fatura HTML onizleme (UBL XML + XSLT render)
router.get('/:id/preview', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'VEZNE', 'MUHASEBE'), async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      select: { invoiceNumber: true, ublXml: true },
    });
    if (!invoice || !invoice.ublXml) return res.status(404).json({ error: 'Fatura bulunamadı' });

    // UBL XML icindeki gomulu XSLT'yi bul ve coz
    const xsltMatch = invoice.ublXml.match(/<cbc:EmbeddedDocumentBinaryObject[^>]*>([\s\S]*?)<\/cbc:EmbeddedDocumentBinaryObject>/);
    if (!xsltMatch) {
      return res.status(400).json({ error: 'XSLT sablon bulunamadi' });
    }

    let xsltContent = Buffer.from(xsltMatch[1].trim(), 'base64').toString('utf-8');

    // Tarayıcı XSLTProcessor XSLT 1.0 destekler — 2.0 öğelerini temizle
    xsltContent = xsltContent.replace(/<xsl:character-map[\s\S]*?<\/xsl:character-map>/g, '');
    xsltContent = xsltContent.replace(/\s*use-character-maps="[^"]*"/g, '');
    xsltContent = xsltContent.replace(/version="2\.0"/, 'version="1.0"');

    // XML ve XSLT'yi base64 olarak client'a gönder, tarayıcı XSLTProcessor ile render etsin
    const xmlB64 = Buffer.from(invoice.ublXml, 'utf-8').toString('base64');
    const xsltB64 = Buffer.from(xsltContent, 'utf-8').toString('base64');

    const fullHtml = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>e-Fatura — ${invoice.invoiceNumber}</title>
<style>
  #loading { text-align: center; padding: 40px; font-family: sans-serif; color: #666; }
  #error { text-align: center; padding: 40px; font-family: sans-serif; color: #dc2626; display: none; }
</style>
</head><body>
<div id="loading">Fatura yükleniyor...</div>
<div id="error"></div>
<div id="output"></div>
<script>
(function() {
  function decodeB64UTF8(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }
  try {
    var parser = new DOMParser();
    var xmlDoc = parser.parseFromString(decodeB64UTF8('${xmlB64}'), 'application/xml');
    var xsltDoc = parser.parseFromString(decodeB64UTF8('${xsltB64}'), 'application/xml');
    var processor = new XSLTProcessor();
    processor.importStylesheet(xsltDoc);
    var result = processor.transformToFragment(xmlDoc, document);
    document.getElementById('loading').style.display = 'none';
    document.getElementById('output').appendChild(result);
  } catch(e) {
    document.getElementById('loading').style.display = 'none';
    document.getElementById('error').style.display = 'block';
    document.getElementById('error').textContent = 'XSLT dönüşüm hatası: ' + e.message;
  }
})();
</script>
</body></html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(fullHtml);
  } catch (err) {
    logger.error(`[Fatura Preview] ${err.message}`);
    next(err);
  }
});

// Başarısız faturayı tekrar dene
router.post('/:id/retry', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), ensureIzibizEnabled, async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    if (invoice.status === 'SUCCEEDED') return res.status(400).json({ error: 'Bu fatura zaten başarılı' });

    // Durumu QUEUED'e geri al ve tekrar dene
    await prisma.invoice.update({
      where: { id: req.params.id },
      data: { status: 'QUEUED', errorMessage: null },
    });

    await InvoiceService.sendToIzibiz(req.params.id);

    const updated = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    res.json({ success: true, invoice: updated });
  } catch (err) { next(err); }
});

// Kurumsal fatura bilgilerini güncelle ve tekrar gönder
router.post('/:id/update-and-retry', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'MUHASEBE'), ensureIzibizEnabled, async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      include: { payment: { include: { branch: { select: { id: true, name: true, city: true, district: true } }, vehicleLog: { select: { plateNumber: true, duration: true } } } } },
    });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    if (invoice.status === 'SUCCEEDED') return res.status(400).json({ error: 'Bu fatura zaten başarılı' });

    const { companyName, taxNo, taxOffice, address, email, phone } = req.body;
    if (!companyName || !taxNo) return res.status(400).json({ error: 'Şirket unvanı ve VKN zorunludur' });

    const { buildEArchiveInvoiceXml } = require('../services/ubl-template.service');
    const { IzibizService } = require('../services/izibiz.service');
    const VAT_RATE = 10;

    const totalAmount = parseFloat(invoice.totalAmount);
    const netAmount = parseFloat(invoice.amount);
    const vatAmount = parseFloat(invoice.vatAmount);
    const plateNumber = invoice.plateNumber || invoice.payment?.vehicleLog?.plateNumber || '';
    const branchName = invoice.payment?.branch?.name || 'ParkNet';
    const lineName = `${branchName} — Otopark Kullanım Ücreti — ${plateNumber}`;

    // VKN GİB'e e-Fatura mükellefi olarak kayıtlıysa e-Fatura, değilse e-Arşiv gönder
    let docType = 'EARSIV';
    let receiverAlias = null;
    try {
      const check = await IzibizService.checkEFaturaRegistered(taxNo.trim());
      if (check.registered && check.aliases?.length > 0) {
        docType = 'EFATURA';
        receiverAlias = check.aliases[0];
        logger.info(`[Fatura] ${taxNo.trim()} e-Fatura mükellefi → ${receiverAlias} ile gönderim`);
      }
    } catch (e) {
      logger.warn(`[Fatura] e-Fatura check başarısız (${taxNo.trim()}): ${e.message} — e-Arşiv ile devam`);
    }

    // Yeni UUID oluştur (İZİBİZ aynı UUID'yi tekrar kabul etmez)
    const crypto = require('crypto');
    const newUuid = crypto.randomUUID();

    const ublXml = buildEArchiveInvoiceXml({
      invoiceNumber: invoice.invoiceNumber,
      invoiceUuid: newUuid,
      issueDate: new Date(),
      buyerName: companyName.trim(),
      buyerTaxNo: taxNo.trim(),
      buyerEmail: email?.trim() || null,
      buyerPhone: phone?.trim() || null,
      buyerAddress: address?.trim() || null,
      buyerCity: invoice.payment?.branch?.city || 'Erzurum',
      buyerDistrict: taxOffice?.trim() || invoice.payment?.branch?.district || 'Merkez',
      lines: [{ name: lineName, quantity: 1, unitPrice: netAmount, vatRate: VAT_RATE }],
      totalAmount, vatAmount, netAmount,
      notes: `${branchName} — ${plateNumber} — VD: ${taxOffice || ''}`,
      documentType: docType,
      receiverAlias,
    });

    await prisma.invoice.update({
      where: { id: req.params.id },
      data: {
        buyerName: companyName.trim(),
        buyerTaxNo: taxNo.trim(),
        buyerEmail: email?.trim() || null,
        buyerPhone: phone?.trim() || null,
        invoiceUuid: newUuid,
        ublXml,
        documentType: docType,
        status: 'QUEUED',
        errorMessage: null,
        description: `${lineName} [Kurumsal — ${companyName.trim()}${docType === 'EFATURA' ? ' — e-Fatura' : ''}]`,
      },
    });

    await InvoiceService.sendToIzibiz(req.params.id);
    const updated = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    res.json({ success: true, invoice: updated });
  } catch (err) { next(err); }
});

// Fatura iptal
router.post('/:id/cancel', authenticate, authorize('ADMIN'), async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    if (invoice.status === 'CANCELLED') return res.status(400).json({ error: 'Bu fatura zaten iptal edilmiş' });

    await prisma.invoice.update({
      where: { id: req.params.id },
      data: { status: 'CANCELLED', errorMessage: `Admin tarafından iptal edildi: ${req.user?.name}` },
    });

    res.json({ success: true });
  } catch (err) { next(err); }
});

// SMS ile müşteriye tekrar gönder
router.post('/:id/deliver', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    if (!invoice.buyerPhone) return res.status(400).json({ error: 'Alıcı telefon numarası yok' });

    await InvoiceService.onInvoiceSucceeded(req.params.id);
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Plaka ile fatura sorgulama (operatör — çağrı merkezi kullanımı)
router.get('/by-plate/:plateNumber', authenticate, async (req, res, next) => {
  try {
    const plate = req.params.plateNumber.toUpperCase().replace(/\s/g, '');

    const invoices = await prisma.invoice.findMany({
      where: {
        payment: {
          OR: [
            { vehicleLog: { plateNumber: { equals: plate, mode: 'insensitive' } } },
            { subscriber: { plateNumber: { equals: plate, mode: 'insensitive' } } },
          ],
        },
        status: { not: 'CANCELLED' },
      },
      include: {
        branch: { select: { name: true } },
        payment: {
          select: {
            paymentMethod: true, paidAt: true,
            vehicleLog: { select: { plateNumber: true, entryTime: true, exitTime: true, duration: true } },
            subscriber: { select: { plateNumber: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    res.json(invoices);
  } catch (err) { next(err); }
});

// Faturayı e-posta ile gönder
router.post('/:id/deliver-email', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'E-posta adresi zorunludur' });

    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      include: { branch: { select: { name: true } } },
    });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    if (invoice.status !== 'SUCCEEDED') return res.status(400).json({ error: 'Sadece başarılı faturalar gönderilebilir' });

    // Öncelik: İZİBİZ portal linki (pdfUrl = WEB_KEY). Yoksa iç fallback.
    const baseUrl = process.env.PUBLIC_URL || process.env.FRONTEND_URL || `${req.protocol}://${req.get('host')}`;
    const invoiceUrl = invoice.pdfUrl || `${baseUrl}/fatura/${invoice.id}`;

    const { sendInvoiceEmail } = require('../services/sms.service');
    const result = await sendInvoiceEmail(email, {
      invoiceNumber: invoice.invoiceNumber,
      totalAmount: Number(invoice.totalAmount).toFixed(2),
      branchName: invoice.branch?.name || 'ParkNet',
      buyerName: invoice.buyerName || '',
      invoiceUrl,
    });

    if (result.success) {
      await prisma.invoice.update({ where: { id: req.params.id }, data: { emailDelivered: true, buyerEmail: email } });
      res.json({ success: true });
    } else {
      res.status(500).json({ error: result.error || 'E-posta gönderilemedi' });
    }
  } catch (err) { next(err); }
});

// SMS ile fatura linki gönder (operatör kullanımı)
router.post('/:id/deliver-sms', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { phone } = req.body;
    const invoice = await prisma.invoice.findUnique({
      where: { id: req.params.id },
      include: { branch: { select: { name: true } } },
    });
    if (!invoice) return res.status(404).json({ error: 'Fatura bulunamadı' });
    if (invoice.status !== 'SUCCEEDED') return res.status(400).json({ error: 'Sadece başarılı faturalar gönderilebilir' });

    const targetPhone = phone || invoice.buyerPhone;
    if (!targetPhone) return res.status(400).json({ error: 'Telefon numarası zorunludur' });

    // Öncelik: İZİBİZ portal linki (pdfUrl = WEB_KEY). Yoksa iç fallback.
    const baseUrl = process.env.PUBLIC_URL || process.env.FRONTEND_URL || `${req.protocol}://${req.get('host')}`;
    const invoiceUrl = invoice.pdfUrl || `${baseUrl}/fatura/${invoice.id}`;

    const { sendSms } = require('../services/sms.service');
    const message = `ParkNet e-Fatura\nFatura No: ${invoice.invoiceNumber}\nTutar: ${Number(invoice.totalAmount).toFixed(2)} TL\n${invoice.branch?.name || 'ParkNet'}\nFaturanizi goruntulemek icin: ${invoiceUrl}`;
    const result = await sendSms(targetPhone, message);

    if (result.success) {
      await prisma.invoice.update({ where: { id: req.params.id }, data: { smsDelivered: true, buyerPhone: targetPhone } });
      res.json({ success: true });
    } else {
      res.status(500).json({ error: result.error || 'SMS gönderilemedi' });
    }
  } catch (err) { next(err); }
});

// Kurumsal fatura yeniden düzenleme (muhtelif → kurumsal e-Arşiv veya e-Fatura)
router.post('/:id/reissue-corporate', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'MUHASEBE'), ensureIzibizEnabled, async (req, res, next) => {
  try {
    const { companyName, taxNo, taxOffice, address, email, phone, documentType, receiverAlias } = req.body;

    if (!companyName || !taxNo) {
      return res.status(400).json({ error: 'Şirket unvanı ve vergi numarası zorunludur' });
    }
    if (taxNo.length !== 10 && taxNo.length !== 11) {
      return res.status(400).json({ error: 'Vergi numarası 10 (tüzel) veya 11 (şahıs) haneli olmalıdır' });
    }
    if (documentType === 'EFATURA' && !receiverAlias) {
      return res.status(400).json({ error: 'e-Fatura için alıcı PK alias zorunludur' });
    }

    const newInvoice = await InvoiceService.reissueAsCorporate(req.params.id, {
      companyName: companyName.trim(),
      taxNo: taxNo.trim(),
      taxOffice: taxOffice?.trim() || '',
      address: address?.trim() || '',
      email: email?.trim() || null,
      phone: phone?.trim() || null,
      documentType: documentType === 'EFATURA' ? 'EFATURA' : 'EARSIV',
      receiverAlias: receiverAlias?.trim() || null,
    });

    res.json({ success: true, invoice: newInvoice });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Şahıs fatura yeniden düzenleme (münferit → müşterinin TC'si ile e-Arşiv)
router.post('/:id/reissue-personal', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'MUHASEBE'), ensureIzibizEnabled, async (req, res, next) => {
  try {
    const { name, tcNo, address, city, district, email, phone } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Ad Soyad zorunlu' });
    if (!tcNo || !/^\d{11}$/.test(tcNo)) return res.status(400).json({ error: 'TC Kimlik No 11 haneli olmalı' });

    const newInvoice = await InvoiceService.reissuePersonal(req.params.id, {
      name: name.trim(),
      tcNo: tcNo.trim(),
      address: address?.trim() || '',
      city: city?.trim() || '',
      district: district?.trim() || '',
      email: email?.trim() || null,
      phone: phone?.trim() || null,
    });

    res.json({ success: true, invoice: newInvoice });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// VKN'nin GİB e-Fatura mükellefi olup olmadığını sorgula
router.post('/check-efatura-user', authenticate, authorize('ADMIN', 'MANAGER', 'OPERATOR', 'MUHASEBE'), ensureIzibizEnabled, async (req, res) => {
  try {
    const { vkn } = req.body;
    if (!vkn || (vkn.length !== 10 && vkn.length !== 11)) {
      return res.status(400).json({ error: 'Geçerli VKN (10 hane) veya TCKN (11 hane) gerekli' });
    }
    const { IzibizService } = require('../services/izibiz.service');
    const result = await IzibizService.checkEFaturaRegistered(vkn.trim());
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
