const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize, enforceBranch } = require('../middleware/auth');
const { PaymentService } = require('../services/payment.service');
const { HikvisionISAPI } = require('../services/hikvision.service');
const logger = require('../config/logger');

// Ödeme geçmişi
router.get('/', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, method, limit = 50, offset = 0 } = req.query;
    const where = { status: 'COMPLETED' };
    if (branchId) where.branchId = branchId;
    if (method) where.paymentMethod = method;

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: {
          branch: { select: { name: true } },
          vehicleLog: { select: { plateNumber: true, entryTime: true, exitTime: true, duration: true } },
          subscriber: { select: { name: true, plateNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: parseInt(limit),
        skip: parseInt(offset),
      }),
      prisma.payment.count({ where }),
    ]);

    res.json({ payments, total });
  } catch (err) { next(err); }
});

// Serial-bridge üzerinden yapılan ödemeyi kaydet
router.post('/record', authenticate, async (req, res) => {
  try {
    const { vehicleLogId, amount, paymentMethod, providerData } = req.body;
    if (!vehicleLogId) return res.status(400).json({ error: 'vehicleLogId gerekli' });

    const payment = await PaymentService.recordExternalPayment({
      vehicleLogId,
      amount,
      paymentMethod: paymentMethod || 'KENTKART',
      providerData: providerData || {},
      branchId: req.body.branchId,
    });

    // Önce response'u dön — bariyer açma arka planda
    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      select: { plateNumber: true, branchId: true },
    });

    req.io?.to(`branch:${payment.branchId}`).emit('payment-completed', {
      vehicleLogId,
      plateNumber: vehicleLog?.plateNumber,
      amount: parseFloat(payment.amount),
      paymentId: payment.id,
    });
    req.io?.emit('occupancy-update', { branchId: payment.branchId });

    res.json(payment);

    // Bariyer açma (fire-and-forget — response'u bloklamaz)
    (async () => {
      try {
        const exitCamera = await prisma.camera.findFirst({
          where: { branchId: payment.branchId, type: { in: ['EXIT', 'BOTH'] }, isActive: true },
        });
        if (exitCamera) {
          const isapi = new HikvisionISAPI(exitCamera);
          await isapi.triggerAlarmOutput();
          logger.info(`[Bridge Ödeme] Bariyer açıldı: ${vehicleLog?.plateNumber}`);
        }
      } catch (barrierErr) {
        logger.warn(`[Bridge Ödeme] Bariyer açma hatası: ${barrierErr.message}`);
      }
    })();
  } catch (err) {
    logger.error('Bridge ödeme kayıt hatası:', err.message);
    res.status(400).json({ error: err.message });
  }
});

// Ödeme durumu kontrol (frontend bridge retry'da kullanılır)
router.get('/check/:vehicleLogId', authenticate, async (req, res) => {
  try {
    const { vehicleLogId } = req.params;
    const vehicleLog = await prisma.vehicleLog.findUnique({
      where: { id: vehicleLogId },
      select: { status: true, plateNumber: true },
    });
    if (!vehicleLog) return res.status(404).json({ error: 'Kayıt bulunamadı' });

    const payment = await prisma.payment.findFirst({
      where: { vehicleLogId, status: 'COMPLETED' },
      select: { id: true, amount: true, paidAt: true },
    });

    res.json({
      vehicleLogStatus: vehicleLog.status,
      paid: !!payment,
      payment: payment || null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Günlük rapor
router.get('/daily-report', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, date, type } = req.query;
    const report = await PaymentService.getDailyReport(branchId, date || new Date(), type);
    res.json(report);
  } catch (err) { next(err); }
});

// Aylık rapor (tarih aralığı destekli)
router.get('/monthly-report', authenticate, enforceBranch, async (req, res, next) => {
  try {
    const { branchId, year, month, startDate, endDate, type } = req.query;

    let start, end, periodLabel;
    if (startDate && endDate) {
      start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
      end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      periodLabel = `${startDate} — ${endDate}`;
    } else {
      const y = parseInt(year) || new Date().getFullYear();
      const m = parseInt(month) || new Date().getMonth() + 1;
      start = new Date(y, m - 1, 1);
      end = new Date(y, m, 0, 23, 59, 59, 999);
      periodLabel = `${y}-${String(m).padStart(2, '0')}`;
    }

    const where = {
      paidAt: { gte: start, lte: end },
      status: 'COMPLETED',
    };
    if ((type || 'transit') === 'transit') where.vehicleLogId = { not: null };
    else if (type === 'subscription') where.subscriberId = { not: null };
    if (branchId) where.branchId = branchId;

    const payments = await prisma.payment.findMany({ where });

    const dailyBreakdown = {};
    payments.forEach((p) => {
      const day = p.paidAt.toISOString().split('T')[0];
      if (!dailyBreakdown[day]) dailyBreakdown[day] = { total: 0, kentkart: 0, temassizKart: 0, count: 0 };
      dailyBreakdown[day].total += parseFloat(p.amount);
      dailyBreakdown[day].count++;
      if (p.paymentMethod === 'KENTKART') dailyBreakdown[day].kentkart += parseFloat(p.amount);
      if (p.paymentMethod === 'TEMASSIZ_KART') dailyBreakdown[day].temassizKart += parseFloat(p.amount);
    });

    res.json({
      period: periodLabel,
      totalRevenue: payments.reduce((s, p) => s + parseFloat(p.amount), 0),
      totalTransactions: payments.length,
      dailyBreakdown,
    });
  } catch (err) { next(err); }
});

// İade
router.post('/refund/:paymentId', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { reason } = req.body;
    const result = await PaymentService.refundPayment(req.params.paymentId, reason, req.user.id);
    res.json({ success: true, message: `₺${result.amount} iade edildi` });
  } catch (err) { next(err); }
});

// İzibiz fatura listesi (tarih bazlı) — mutabakat için anlık çekim
router.get('/izibiz-invoices', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) return res.status(400).json({ error: 'startDate ve endDate gerekli' });

    const parseYmd = (s, end = false) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
    };
    const start = parseYmd(startDate, false);
    const end = parseYmd(endDate, true);

    // Geceyarısı kesim sınırı sorunu: ParkNet'te 03.05 00:30 ödenen fatura
    // İZİBİZ'de 02.05 olarak kayıtlı olabilir. Pencereyi ±1 gün genişlet.
    const startBuf = new Date(start.getTime() - 24 * 60 * 60 * 1000);
    const endBuf = new Date(end.getTime() + 24 * 60 * 60 * 1000);

    const { IzibizService } = require('../services/izibiz.service');
    const result = await IzibizService.getEArchiveInvoiceList(startBuf, endBuf, { limit: 5000, headerOnly: true });
    if (!result.success) return res.status(502).json({ error: result.error || 'İzibiz hatası' });

    // Sadece OTO ile başlayan fatura numaralarını filtrele
    const filtered = (result.invoices || []).filter(inv => inv.invoiceId && /^OTO/i.test(inv.invoiceId));

    // Özet
    const totals = filtered.reduce((acc, inv) => {
      acc.count++;
      acc.totalAmount += inv.payableAmount || 0;
      return acc;
    }, { count: 0, totalAmount: 0 });
    totals.totalAmount = Math.round(totals.totalAmount * 100) / 100;

    res.json({ invoices: filtered, totals, period: { startDate, endDate } });
  } catch (err) { next(err); }
});

// KentKart günlük mutabakat — fatura toplamı vs KentKart tahsilat toplamı (gün başına)
router.get('/kentkart-daily-reconciliation', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { startDate, endDate, branchId } = req.query;
    if (!startDate || !endDate) return res.status(400).json({ error: 'startDate ve endDate gerekli' });

    // YYYY-MM-DD → LOCAL gün başı/sonu (TR saatiyle 00:00 → 23:59:59.999)
    const parseYmd = (s, end = false) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
    };
    const start = parseYmd(startDate, false);
    const end = parseYmd(endDate, true);

    // Tüm tahsilatlar (Payment.paidAt bazlı — KentKart + Halkbank + her yöntem)
    const wherePay = {
      status: 'COMPLETED',
      amount: { gt: 0 },
      paidAt: { gte: start, lte: end },
    };
    if (branchId) wherePay.branchId = branchId;

    const payments = await prisma.payment.findMany({
      where: wherePay,
      select: { id: true, amount: true, paidAt: true, branchId: true, paymentMethod: true, invoice: { select: { id: true, status: true, totalAmount: true } } },
    });

    // Tüm SUCCEEDED faturalar (her ödeme yöntemine bağlı)
    const whereInv = {
      payment: { paidAt: { gte: start, lte: end }, ...(branchId ? { branchId } : {}) },
      status: 'SUCCEEDED',
    };
    const invoices = await prisma.invoice.findMany({
      where: whereInv,
      select: { id: true, totalAmount: true, payment: { select: { paidAt: true, branchId: true, paymentMethod: true } } },
    });

    // Günlük breakdown — LOCAL tarih anahtarı (TR günü)
    const ymdLocal = (d) => {
      const dt = new Date(d);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    const byDay = {};
    const ensure = (key) => {
      if (!byDay[key]) byDay[key] = { date: key, kentkartCount: 0, kentkartAmount: 0, invoiceCount: 0, invoiceAmount: 0 };
      return byDay[key];
    };

    for (const p of payments) {
      const k = ymdLocal(p.paidAt);
      const row = ensure(k);
      row.kentkartCount++;
      row.kentkartAmount += parseFloat(p.amount);
    }
    for (const inv of invoices) {
      const k = ymdLocal(inv.payment?.paidAt);
      const row = ensure(k);
      row.invoiceCount++;
      row.invoiceAmount += parseFloat(inv.totalAmount);
    }

    // Sırala + fark hesapla
    const days = Object.values(byDay)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(d => ({
        ...d,
        kentkartAmount: Math.round(d.kentkartAmount * 100) / 100,
        invoiceAmount: Math.round(d.invoiceAmount * 100) / 100,
        difference: Math.round((d.invoiceAmount - d.kentkartAmount) * 100) / 100,
      }));

    const totals = days.reduce((acc, d) => ({
      kentkartCount: acc.kentkartCount + d.kentkartCount,
      kentkartAmount: acc.kentkartAmount + d.kentkartAmount,
      invoiceCount: acc.invoiceCount + d.invoiceCount,
      invoiceAmount: acc.invoiceAmount + d.invoiceAmount,
    }), { kentkartCount: 0, kentkartAmount: 0, invoiceCount: 0, invoiceAmount: 0 });
    totals.kentkartAmount = Math.round(totals.kentkartAmount * 100) / 100;
    totals.invoiceAmount = Math.round(totals.invoiceAmount * 100) / 100;
    totals.difference = Math.round((totals.invoiceAmount - totals.kentkartAmount) * 100) / 100;

    res.json({ days, totals, period: { startDate, endDate } });
  } catch (err) { next(err); }
});

// KentKart mutabakat raporu
router.get('/reconciliation', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { startDate, endDate, branchId } = req.query;
    if (!startDate || !endDate) return res.status(400).json({ error: 'startDate ve endDate gerekli' });

    const where = {
      paymentMethod: 'KENTKART',
      status: { in: ['COMPLETED', 'REFUNDED'] },
      paidAt: { gte: new Date(startDate), lte: new Date(endDate) },
    };
    if (branchId) where.branchId = branchId;

    const payments = await prisma.payment.findMany({
      where,
      include: { vehicleLog: { select: { plateNumber: true } }, branch: { select: { name: true } } },
      orderBy: { paidAt: 'asc' },
    });

    const summary = {
      totalAmount: payments.reduce((s, p) => s + parseFloat(p.amount), 0),
      totalCount: payments.length,
      refundedAmount: payments.filter(p => p.status === 'REFUNDED').reduce((s, p) => s + parseFloat(p.amount), 0),
      refundedCount: payments.filter(p => p.status === 'REFUNDED').length,
      netAmount: payments.filter(p => p.status === 'COMPLETED').reduce((s, p) => s + parseFloat(p.amount), 0),
    };

    const transactions = payments.map(p => ({
      id: p.id,
      date: p.paidAt,
      plateNumber: p.vehicleLog?.plateNumber || '-',
      branchName: p.branch?.name || '-',
      amount: parseFloat(p.amount),
      status: p.status,
      transactionId: p.transactionId,
      cardNumber: p.providerData?.cardNumber || '-',
    }));

    res.json({ summary, transactions });
  } catch (err) { next(err); }
});

// Muhasebe dashboard — tüm metrikleri tek sorguda döner
router.get('/dashboard-summary', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { startDate, endDate, branchId } = req.query;
    if (!startDate || !endDate) return res.status(400).json({ error: 'startDate ve endDate gerekli' });

    // ISO tarih stringi (YYYY-MM-DD) → LOCAL timezone'da gün başı/sonu.
    // `new Date("2026-04-18")` UTC olarak parse edildiği için TR'de -3 saat kayar.
    // Explicit T00:00:00 olmadan local alınması için parseYmd kullanıyoruz.
    const parseYmd = (s, endOfDay = false) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
    };
    const start = parseYmd(startDate, false);
    const end = parseYmd(endDate, true);
    const dayMs = 24 * 60 * 60 * 1000;
    const periodLen = Math.max(1, Math.round((end.getTime() - start.getTime()) / dayMs));

    // Önceki eşit uzunluktaki dönem (karşılaştırma için)
    const prevEnd = new Date(start.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - (periodLen - 1) * dayMs);
    prevStart.setHours(0, 0, 0, 0);
    prevEnd.setHours(23, 59, 59, 999);

    const baseWhere = { status: 'COMPLETED' };
    if (branchId) baseWhere.branchId = branchId;

    // Tüm sorguları paralel
    const [payments, prevPayments, uninvoicedAgg, branchAgg, recentPayments] = await Promise.all([
      prisma.payment.findMany({
        where: { ...baseWhere, paidAt: { gte: start, lte: end } },
        select: { id: true, amount: true, paymentMethod: true, paidAt: true, branchId: true, subscriberId: true, vehicleLogId: true },
      }),
      prisma.payment.findMany({
        where: { ...baseWhere, paidAt: { gte: prevStart, lte: prevEnd } },
        select: { amount: true },
      }),
      prisma.payment.aggregate({
        where: {
          status: 'COMPLETED',
          amount: { gt: 0 },
          paymentMethod: { not: 'FREE' },
          invoice: null,
          subscriberId: null,
          ...(branchId ? { branchId } : {}),
          paidAt: { gte: start, lte: end },
        },
        _sum: { amount: true },
        _count: true,
      }),
      branchId ? Promise.resolve(null) : prisma.payment.groupBy({
        by: ['branchId'],
        where: { status: 'COMPLETED', paidAt: { gte: start, lte: end } },
        _sum: { amount: true },
        _count: true,
      }),
      prisma.payment.findMany({
        where: { ...baseWhere, paidAt: { gte: start, lte: end } },
        include: {
          branch: { select: { name: true } },
          vehicleLog: { select: { plateNumber: true } },
          subscriber: { select: { name: true, plateNumber: true } },
        },
        orderBy: { paidAt: 'desc' },
        take: 10,
      }),
    ]);

    const totalRevenue = payments.reduce((s, p) => s + parseFloat(p.amount), 0);
    const totalCount = payments.length;
    const avgAmount = totalCount > 0 ? totalRevenue / totalCount : 0;
    const prevRevenue = prevPayments.reduce((s, p) => s + parseFloat(p.amount), 0);
    const prevCount = prevPayments.length;

    // Tür ayırımı (sadece gerçek gelir getiren, amount > 0 olanlar):
    //   - transit: tek seferlik araç geçiş ödemesi (subscriber bağlı DEĞİL, amount > 0)
    //   - subscription: abonelik yenileme/satın alma (subscriber bağlı, amount > 0 — ücretsiz abone geçişleri hariç)
    const paidPayments = payments.filter(p => parseFloat(p.amount) > 0);
    const transitRevenue = paidPayments.filter(p => !p.subscriberId).reduce((s, p) => s + parseFloat(p.amount), 0);
    const transitCount = paidPayments.filter(p => !p.subscriberId).length;
    const subscriptionRevenue = paidPayments.filter(p => p.subscriberId).reduce((s, p) => s + parseFloat(p.amount), 0);
    const subscriptionCount = paidPayments.filter(p => p.subscriberId).length;
    // Distinct abone sayısı (yenileme yapan farklı abone adedi)
    const distinctSubscribers = new Set(paidPayments.filter(p => p.subscriberId).map(p => p.subscriberId)).size;

    // Günlük breakdown (tür ayırımlı: transit vs subscription) — LOCAL tarih key'i
    const ymdLocal = (d) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };
    const dailyMap = {};
    for (let i = 0; i < periodLen; i++) {
      const d = new Date(start.getTime() + i * dayMs);
      const key = ymdLocal(d);
      dailyMap[key] = { date: key, revenue: 0, count: 0, kentkart: 0, temassiz: 0, free: 0, transitRevenue: 0, subscriptionRevenue: 0, transitCount: 0, subscriptionCount: 0 };
    }
    // Metod breakdown + hourly + daily
    const methodMap = { KENTKART: { total: 0, count: 0 }, TEMASSIZ_KART: { total: 0, count: 0 }, FREE: { total: 0, count: 0 }, ONLINE_HALKBANK: { total: 0, count: 0 }, ONLINE_IYZICO: { total: 0, count: 0 } };
    const hourlyMap = Array.from({ length: 24 }, (_, h) => ({ hour: h, revenue: 0, count: 0 }));

    for (const p of payments) {
      const amt = parseFloat(p.amount);
      const key = ymdLocal(p.paidAt);
      if (dailyMap[key]) {
        dailyMap[key].revenue += amt;
        dailyMap[key].count++;
        if (p.paymentMethod === 'KENTKART') dailyMap[key].kentkart += amt;
        else if (p.paymentMethod === 'TEMASSIZ_KART') dailyMap[key].temassiz += amt;
        else if (p.paymentMethod === 'FREE') dailyMap[key].free += amt;
        // Tür ayırımı: sadece gerçek gelir getirenler (amount > 0)
        if (amt > 0) {
          if (p.subscriberId) {
            dailyMap[key].subscriptionRevenue += amt;
            dailyMap[key].subscriptionCount++;
          } else {
            dailyMap[key].transitRevenue += amt;
            dailyMap[key].transitCount++;
          }
        }
      }
      if (methodMap[p.paymentMethod]) {
        methodMap[p.paymentMethod].total += amt;
        methodMap[p.paymentMethod].count++;
      }
      const hour = p.paidAt.getHours();
      hourlyMap[hour].revenue += amt;
      hourlyMap[hour].count++;
    }

    const dailyBreakdown = Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date));

    // Şube breakdown (opsiyonel)
    let branchBreakdown = null;
    if (branchAgg) {
      const branches = await prisma.branch.findMany({ select: { id: true, name: true } });
      const nameById = Object.fromEntries(branches.map(b => [b.id, b.name]));
      branchBreakdown = branchAgg.map(b => ({
        branchId: b.branchId,
        name: nameById[b.branchId] || '(bilinmeyen)',
        revenue: parseFloat(b._sum.amount || 0),
        count: b._count,
      })).sort((a, b) => b.revenue - a.revenue);
    }

    const changePercent = (curr, prev) => {
      if (prev === 0) return curr > 0 ? 100 : 0;
      return ((curr - prev) / prev) * 100;
    };

    res.json({
      period: { startDate, endDate, days: periodLen },
      summary: {
        totalRevenue,
        totalTransactions: totalCount,
        avgAmount,
        dailyAverage: totalRevenue / periodLen,
        transitRevenue,
        transitCount,
        subscriptionRevenue,
        subscriptionCount,
        distinctSubscribers,
      },
      previousSummary: {
        totalRevenue: prevRevenue,
        totalTransactions: prevCount,
      },
      changePercent: {
        revenue: changePercent(totalRevenue, prevRevenue),
        transactions: changePercent(totalCount, prevCount),
      },
      uninvoiced: {
        amount: parseFloat(uninvoicedAgg._sum.amount || 0),
        count: uninvoicedAgg._count,
      },
      dailyBreakdown,
      methodBreakdown: methodMap,
      hourlyBreakdown: hourlyMap,
      branchBreakdown,
      recentPayments: recentPayments.map(p => ({
        id: p.id,
        paidAt: p.paidAt,
        amount: parseFloat(p.amount),
        paymentMethod: p.paymentMethod,
        branchName: p.branch?.name || '-',
        plateNumber: p.vehicleLog?.plateNumber || p.subscriber?.plateNumber || '-',
        subscriberName: p.subscriber?.name || null,
      })),
    });
  } catch (err) { next(err); }
});

// Günlük rapor Excel/PDF export
router.get('/daily-report/export', authenticate, authorize('ADMIN', 'MANAGER', 'MUHASEBE'), async (req, res, next) => {
  try {
    const { ExportService } = require('../services/export.service');
    const { date, branchId, format } = req.query;
    const targetDate = date ? new Date(date) : new Date();
    const startOfDay = new Date(targetDate); startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate); endOfDay.setHours(23, 59, 59, 999);

    const where = { status: 'COMPLETED', paidAt: { gte: startOfDay, lte: endOfDay } };
    if (branchId) where.branchId = branchId;

    const payments = await prisma.payment.findMany({
      where,
      include: { vehicleLog: { select: { plateNumber: true, duration: true, entryTime: true, exitTime: true } }, branch: { select: { name: true } } },
      orderBy: { paidAt: 'asc' },
    });

    const data = payments.map(p => ({
      saat: p.paidAt ? new Date(p.paidAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '',
      plaka: p.vehicleLog?.plateNumber || '-',
      sube: p.branch?.name || '-',
      sure: p.vehicleLog?.duration ? `${p.vehicleLog.duration} dk` : '-',
      tutar: `₺${parseFloat(p.amount).toFixed(2)}`,
      yontem: p.paymentMethod,
    }));

    const columns = [
      { key: 'saat', header: 'Saat', width: 10 },
      { key: 'plaka', header: 'Plaka', width: 15 },
      { key: 'sube', header: 'Şube', width: 20 },
      { key: 'sure', header: 'Süre', width: 10 },
      { key: 'tutar', header: 'Tutar', width: 12 },
      { key: 'yontem', header: 'Yöntem', width: 15 },
    ];

    const title = `Günlük Rapor - ${targetDate.toLocaleDateString('tr-TR')}`;
    if (format === 'pdf') {
      const buffer = await ExportService.generatePDF(data, columns, title);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="rapor-${date || 'bugun'}.pdf"`);
      return res.send(buffer);
    }
    const buffer = await ExportService.generateExcel(data, columns, title);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="rapor-${date || 'bugun'}.xlsx"`);
    res.send(buffer);
  } catch (err) { next(err); }
});

module.exports = router;
