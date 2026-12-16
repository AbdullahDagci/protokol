// ============================================================
// mibos.service.js — Belediye araç envanteri servisi (MİBOS) istemcisi
// Yalnız Protokol şubesinde "servisten ekle" için kullanılır.
// - OAuth2 password grant ile token alır, süresi dolana kadar önbellekler.
// - Araç listesi büyük (~570 KB) olduğu için kısa süre önbelleğe alınır.
// - NOT: servis `tasittip` sorgu parametresini yok sayar; tür her kaydın içindedir.
// Ayarlar (.env): MIBOS_TOKEN_URL, MIBOS_API_URL, MIBOS_USER, MIBOS_PASS
// ============================================================
const logger = require('../config/logger');

const TOKEN_URL = () => process.env.MIBOS_TOKEN_URL || 'https://myps.erzurum.bel.tr/token';
const API_URL = () => process.env.MIBOS_API_URL || 'https://mibos.erzurum.bel.tr/api/tasit/getotopark';
const LIST_TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 30000;

const TASIT_TIP = { 0: 'Kurum Aracı', 1: 'Kiralık Araç', 2: 'Şirket Aracı' };

let tokenCache = { value: null, expiresAt: 0 };
let listCache = { items: null, ids: null, fetchedAt: 0 };

// Servis listesine yalnız binek/hafif araç cinsleri gelir; diğer tüm cinsler (kamyon, otobüs, minibüs, çekici, römork,
// itfaiye, mikser, iş makinesi vb.) hiç gösterilmez ve eklenemez.
// Değiştirmek için .env: MIBOS_INCLUDE_TYPES=OTOMOBİL,JEEP,PİCK-UP,KAMYONET,PANELVAN,HAFİF TİCARİ  (boş = cins süzgeci yok)
const DEFAULT_INCLUDED_TYPES = ['OTOMOBİL', 'JEEP', 'PİCK-UP', 'KAMYONET', 'PANELVAN', 'HAFİF TİCARİ'];
const trUpper = (s) => String(s || '').toLocaleUpperCase('tr').replace(/\s+/g, ' ').trim();
const includedTypes = () => {
  const raw = process.env.MIBOS_INCLUDE_TYPES;
  const list = raw === undefined ? DEFAULT_INCLUDED_TYPES : raw.split(',');
  return new Set(list.map(trUpper).filter(Boolean));
};
// Türk plakası: il kodu (01-81) + 1-3 harf + 2-4 rakam. "CASELLİ ... RÖMORK-1", "16-00-15-0425" gibi plaka olmayanları eler.
const PLATE_RE = /^(0[1-9]|[1-7][0-9]|8[01])[A-Z]{1,3}\d{2,4}$/;
const isVehicle = (v) => {
  if (!PLATE_RE.test(v.plateNumber)) return false;
  const allowed = includedTypes();
  return allowed.size === 0 || allowed.has(trUpper(v.type));
};

const normalizePlate = (p) => String(p || '').toUpperCase().replace(/\s/g, '').trim();
const clean = (s) => (s == null ? '' : String(s).trim());

function isConfigured() {
  return !!(process.env.MIBOS_USER && process.env.MIBOS_PASS);
}

async function fetchJson(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getToken(force = false) {
  if (!force && tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  if (!isConfigured()) throw new Error('Servis kimlik bilgileri tanımlı değil (MIBOS_USER / MIBOS_PASS)');

  const res = await fetchJson(TOKEN_URL(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      username: process.env.MIBOS_USER,
      password: process.env.MIBOS_PASS,
    }),
  });
  if (!res.ok) throw new Error(`Servis token alınamadı (HTTP ${res.status})`);
  const data = await res.json();
  if (!data.access_token) throw new Error('Servis token yanıtı geçersiz');
  // Süre dolmadan 5 dk önce yenile
  const ttl = Math.max(60, (Number(data.expires_in) || 3600) - 300) * 1000;
  tokenCache = { value: data.access_token, expiresAt: Date.now() + ttl };
  return tokenCache.value;
}

async function requestList() {
  let token = await getToken();
  let res = await fetchJson(API_URL(), { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) { // token erken geçersiz olduysa bir kez yenile
    token = await getToken(true);
    res = await fetchJson(API_URL(), { headers: { Authorization: `Bearer ${token}` } });
  }
  if (!res.ok) throw new Error(`Servis araç listesi alınamadı (HTTP ${res.status})`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('Servis araç listesi beklenen biçimde değil');
  return rows;
}

/** Servis kaydını arayüzün/DB'nin ihtiyaç duyduğu alanlara indirger. */
function mapRow(r) {
  // Servis bazı kayıtlarda "GÜNCEL(ESKİ)" döner (örn. "25 AEN 693 (25 EB 665)"): yalnız parantezden önceki güncel plaka alınır.
  const raw = String(r.tplaka || '');
  const plateNumber = normalizePlate(raw.split('(')[0]) || normalizePlate(raw.replace(/[()]/g, ''));
  const kind = Number(r.tasittip);
  return {
    externalId: String(r.numara),
    plateNumber,
    department: clean(r.BirimAdi),   // daire başkanlığı / müdürlük
    firm: clean(r.FirmaAdi),
    driver: clean(r.Soforler).replace(/\s+/g, ' '), // şoför ad soyad (çoğu kayıtta boş)
    vehicleKind: Number.isInteger(kind) ? kind : null,
    vehicleKindLabel: TASIT_TIP[kind] || '-',
    brand: clean(r.marka),
    type: clean(r.cinsadi),
    color: clean(r.renk),
    modelYear: r.modelyil || null,
    vehicleInfo: [clean(r.marka), clean(r.cinsadi), clean(r.renk), r.modelyil ? String(r.modelyil) : '']
      .filter(Boolean).join(' · '),
  };
}

/** Servisteki tüm kayıtlar, süzülmemiş (önbellekli). force=true önbelleği atlar. */
async function getAllRecords({ force = false } = {}) {
  if (!force && listCache.items && Date.now() - listCache.fetchedAt < LIST_TTL_MS) return listCache.items;
  try {
    const rows = await requestList();
    // Aynı güncel plaka servisteki birden çok kayıtta geçerse ilki alınır (bir plaka = bir izinli plaka kaydı)
    const seen = new Set();
    const items = rows.map(mapRow).filter((v) => {
      if (v.plateNumber.length < 5 || seen.has(v.plateNumber)) return false;
      seen.add(v.plateNumber);
      return true;
    });
    // Plaka tekrarında elenen kayıtlar dahil, servisin döndürdüğü tüm servis numaraları ("serviste var mı" kontrolü için)
    listCache = { items, ids: new Set(rows.map((r) => String(r.numara))), fetchedAt: Date.now() };
    return items;
  } catch (err) {
    logger.warn(`MİBOS araç listesi hatası: ${err.message}`);
    // Servis geçici erişilemezse eski listeyle devam et
    if (listCache.items) return listCache.items;
    throw err;
  }
}

/** Eklenebilir araçlar: plaka biçimine uyan ve izinli binek/hafif araç cinslerinden olanlar. */
async function getVehicles(opts = {}) {
  return (await getAllRecords(opts)).filter(isVehicle);
}

/** Elle ekleme formundaki seçim listeleri: servisteki farklı firma ve daire başkanlığı/müdürlük adları (tüm kayıtlardan). */
async function getOptions() {
  const items = await getAllRecords();
  const uniq = (key) => [...new Set(items.map((v) => v[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr'));
  return { firms: uniq('firm'), departments: uniq('department') };
}

/** Son çekilen listedeki tüm servis numaraları (süzülmemiş, tekrar dahil); liste hiç alınmadıysa null. */
function getKnownIds() { return listCache.ids; }

module.exports = { getKnownIds, getAllRecords, getVehicles, getOptions, isConfigured, TASIT_TIP };
