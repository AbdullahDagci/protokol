const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const { sendSms } = require('../services/sms.service');
const { substituteVariables } = require('./smsTemplate.routes');
const logger = require('../config/logger');

function buildRecipientQuery(target, branchId, days) {
  const where = { phone: { not: null } };
  if (branchId) where.branchId = branchId;

  if (target === 'ACTIVE_SUBSCRIBERS') {
    where.status = 'ACTIVE';
  } else if (target === 'EXPIRING_SUBSCRIBERS') {
    const end = new Date();
    end.setDate(end.getDate() + (parseInt(days) || 30));
    where.status = 'ACTIVE';
    where.endDate = { gte: new Date(), lte: end };
  } else if (target === 'EXPIRED_SUBSCRIBERS') {
    where.status = 'EXPIRED';
  } else if (target === 'PENDING_SUBSCRIBERS') {
    where.status = 'PENDING';
  } else if (target === 'APPROVED_SUBSCRIBERS') {
    where.status = 'APPROVED';
  }
  // ALL_SUBSCRIBERS: no status filter

  return { model: 'subscriber', where };
}

// Son 24 saatte aynı aboneye aynı şablondan SMS atılmış mı? (spam engelleme)
async function isDeduplicate(subscriberId, templateId) {
  if (!subscriberId || !templateId) return false;
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const existing = await prisma.smsLog.findFirst({
    where: { subscriberId, templateId, status: 'SENT', createdAt: { gte: since } },
  });
  return !!existing;
}

// Önizleme — alıcı sayısı + örnekler + şablon substitution önizlemesi
router.post('/preview', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { target, branchId, days, subscriberIds, message } = req.body;
    let recipients;
    if (Array.isArray(subscriberIds) && subscriberIds.length > 0) {
      recipients = await prisma.subscriber.findMany({
        where: { id: { in: subscriberIds }, phone: { not: null } },
        select: { id: true, name: true, phone: true, plateNumber: true, endDate: true, isStaff: true, tariff: { select: { price: true } }, branch: { select: { name: true } } },
        orderBy: { name: 'asc' },
      });
    } else {
      const { model, where } = buildRecipientQuery(target, branchId, days);
      recipients = await prisma[model].findMany({
        where,
        select: { id: true, name: true, phone: true, plateNumber: true, endDate: true, isStaff: true, tariff: { select: { price: true } }, branch: { select: { name: true } } },
        orderBy: { name: 'asc' },
      });
    }

    // Mesaj verildiyse substitution'lı örnek göster
    let samplePreview = null;
    if (message && recipients[0]) {
      samplePreview = substituteVariables(message, recipients[0]);
    }

    res.json({ recipientCount: recipients.length, recipients, samplePreview });
  } catch (err) { next(err); }
});

// Gönderim — templateId veya direkt mesaj, substitution + SmsLog + dedup
router.post('/send', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { target, branchId, days, subscriberIds, templateId, message: rawMessage, skipDedup } = req.body;

    // Mesaj kaynağını belirle
    let template = null;
    let baseMessage = rawMessage;
    if (templateId) {
      template = await prisma.smsTemplate.findUnique({ where: { id: templateId } });
      if (!template) return res.status(404).json({ error: 'Şablon bulunamadı' });
      if (!template.isActive) return res.status(400).json({ error: 'Şablon pasif' });
      baseMessage = template.message;
    }
    if (!baseMessage?.trim()) return res.status(400).json({ error: 'Mesaj metni boş olamaz' });

    // Alıcıları seç: subscriberIds öncelikli
    let recipients;
    if (Array.isArray(subscriberIds) && subscriberIds.length > 0) {
      recipients = await prisma.subscriber.findMany({
        where: { id: { in: subscriberIds }, phone: { not: null } },
        include: { branch: { select: { name: true } }, tariff: { select: { price: true } } },
      });
    } else {
      const { model, where } = buildRecipientQuery(target, branchId, days);
      recipients = await prisma[model].findMany({
        where,
        include: { branch: { select: { name: true } }, tariff: { select: { price: true } } },
      });
    }

    let sentCount = 0;
    let failCount = 0;
    let skippedCount = 0;

    for (const r of recipients) {
      if (!r.phone) continue;

      // Dedup kontrolü — aynı şablondan son 24 saatte gönderilmişse atla
      if (!skipDedup && template && await isDeduplicate(r.id, template.id)) {
        skippedCount++;
        continue;
      }

      const finalMessage = substituteVariables(baseMessage, r);
      const result = await sendSms(r.phone, finalMessage);

      // Log'a yaz
      await prisma.smsLog.create({
        data: {
          subscriberId: r.id,
          phone: r.phone,
          message: finalMessage,
          templateId: template?.id || null,
          status: result.success ? 'SENT' : 'FAILED',
          packetId: result.packetId || null,
          error: result.error || null,
          sentBy: req.user.id,
          sentByName: req.user.name || req.user.email,
        },
      }).catch((e) => logger.warn(`[SmsLog] kayıt hatası: ${e.message}`));

      if (result.success) sentCount++;
      else failCount++;
    }

    logger.info(`[Toplu SMS] ${sentCount} gönderildi, ${failCount} başarısız, ${skippedCount} dedup atlandı — Hedef: ${target || 'manuel'} — Şablon: ${template?.name || 'custom'} — Gönderen: ${req.user.name}`);

    res.json({ sentCount, failCount, skippedCount, totalRecipients: recipients.length, templateName: template?.name });
  } catch (err) { next(err); }
});

// SMS log görüntüleme (audit)
router.get('/logs', authenticate, async (req, res, next) => {
  try {
    const { subscriberId, templateId, limit = 50 } = req.query;
    const where = {};
    if (subscriberId) where.subscriberId = subscriberId;
    if (templateId) where.templateId = templateId;
    const logs = await prisma.smsLog.findMany({
      where,
      include: { template: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(parseInt(limit) || 50, 200),
    });
    res.json(logs);
  } catch (err) { next(err); }
});

module.exports = router;
