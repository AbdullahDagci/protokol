const router = require('express').Router();
const { prisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const logger = require('../config/logger');

// Değişken substitution — mesajdaki {ad}, {plaka}, {gun}, {tarih}, {tutar}, {sube} placeholder'larını değiştirir
function substituteVariables(message, subscriber) {
  if (!message || !subscriber) return message || '';
  const now = new Date();
  const endDate = subscriber.endDate ? new Date(subscriber.endDate) : null;
  const daysLeft = endDate ? Math.ceil((endDate - now) / 86400000) : 0;
  const price = subscriber.tariff?.price ? Number(subscriber.tariff.price) : 0;
  const finalPrice = subscriber.isStaff ? Math.round(price * 0.75) : Math.round(price);
  return message
    .replace(/\{ad\}/g, subscriber.name || '')
    .replace(/\{plaka\}/g, subscriber.plateNumber || '')
    .replace(/\{gun\}/g, String(daysLeft))
    .replace(/\{tarih\}/g, endDate ? endDate.toLocaleDateString('tr-TR') : '')
    .replace(/\{tutar\}/g, finalPrice ? `₺${finalPrice}` : '')
    .replace(/\{sube\}/g, subscriber.branch?.name || '');
}

// Liste
router.get('/', authenticate, async (req, res, next) => {
  try {
    const templates = await prisma.smsTemplate.findMany({
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
    res.json(templates);
  } catch (err) { next(err); }
});

// Önizleme — şablon + örnek abone verisi ile substitution uygular
router.post('/preview', authenticate, async (req, res, next) => {
  try {
    const { message, subscriberId } = req.body;
    if (!message) return res.status(400).json({ error: 'Mesaj gerekli' });
    let sub;
    if (subscriberId) {
      sub = await prisma.subscriber.findUnique({
        where: { id: subscriberId },
        include: { branch: { select: { name: true } }, tariff: { select: { price: true } } },
      });
    } else {
      sub = { name: 'Ahmet Yılmaz', plateNumber: '25ABC123', endDate: new Date(Date.now() + 5 * 86400000), tariff: { price: 800 }, branch: { name: 'Aşağı Mumcu' }, isStaff: false };
    }
    res.json({ preview: substituteVariables(message, sub), variables: { ad: sub.name, plaka: sub.plateNumber, gun: sub.endDate ? Math.ceil((new Date(sub.endDate) - new Date()) / 86400000) : 0 } });
  } catch (err) { next(err); }
});

// Oluştur
router.post('/', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const { name, message, description } = req.body;
    if (!name?.trim() || !message?.trim()) return res.status(400).json({ error: 'Ad ve mesaj zorunlu' });
    const tpl = await prisma.smsTemplate.create({
      data: { name: name.trim(), message: message.trim(), description: description?.trim() || null, createdBy: req.user.id },
    });
    res.status(201).json(tpl);
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ error: 'Bu isimde bir şablon zaten var' });
    next(err);
  }
});

// Güncelle
router.put('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const existing = await prisma.smsTemplate.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Şablon bulunamadı' });
    const { name, message, description, isActive } = req.body;
    const data = {};
    if (name !== undefined && !existing.isSystem) data.name = name.trim();
    if (message !== undefined) data.message = message.trim();
    if (description !== undefined) data.description = description?.trim() || null;
    if (isActive !== undefined) data.isActive = !!isActive;
    const tpl = await prisma.smsTemplate.update({ where: { id: req.params.id }, data });
    res.json(tpl);
  } catch (err) { next(err); }
});

// Sil (sistem şablonları silinemez)
router.delete('/:id', authenticate, authorize('ADMIN', 'MANAGER'), async (req, res, next) => {
  try {
    const existing = await prisma.smsTemplate.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Şablon bulunamadı' });
    if (existing.isSystem) return res.status(403).json({ error: 'Sistem şablonları silinemez' });
    await prisma.smsTemplate.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Varsayılan sistem şablonlarını seed et (idempotent)
async function seedSystemTemplates() {
  const defaults = [
    {
      key: 'RENEWAL_REMINDER',
      name: 'Yenileme Hatırlatma',
      description: 'Süresi yaklaşan abonelere gönderilir',
      message: 'Sayin {ad}, {plaka} plakali aracinizin otopark aboneligi {gun} gun sonra sona erecektir. Yenilemek icin ofisimize basvurun.',
    },
    {
      key: 'EXPIRED',
      name: 'Suresi Doldu',
      description: 'Aboneliği süresi dolanlara gönderilir',
      message: 'Sayin {ad}, {plaka} plakali aracinizin aboneligi {tarih} tarihinde sona ermistir. Lutfen yenileyin.',
    },
    {
      key: 'PAYMENT_PENDING',
      name: 'Odeme Hatirlatma',
      description: 'Onaylanmış ama ödeme yapmamış abonelere',
      message: 'Sayin {ad}, {plaka} icin abonelik basvurunuz onaylandi. Tutar: {tutar}. Odeme yaparak aboneliginizi aktifletirin.',
    },
    {
      key: 'ACTIVATED',
      name: 'Aktiflestirme Bildirimi',
      description: 'Aktifleştirilen abonelere',
      message: 'Sayin {ad}, {plaka} plakali aracinizin aboneligi {tarih} tarihine kadar aktifletirilmistir. ParkNet.',
    },
  ];
  for (const t of defaults) {
    await prisma.smsTemplate.upsert({
      where: { key: t.key },
      update: {},
      create: { ...t, isSystem: true },
    }).catch((e) => logger.warn(`[SmsTemplate seed] ${t.key}: ${e.message}`));
  }
}

module.exports = { router, substituteVariables, seedSystemTemplates };
