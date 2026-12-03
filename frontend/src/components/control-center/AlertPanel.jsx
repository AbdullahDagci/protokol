import { useState, useEffect, useRef, useMemo } from 'react';
import { AlertTriangle, Wrench } from 'lucide-react';
import AlertActionModal from './AlertActionModal';
import DataTable from '../DataTable';
import SearchableSelect from '../SearchableSelect';

export default function AlertPanel({ alerts, onRemoveAlert, lastAlertEvent }) {
  const [activeAlert, setActiveAlert] = useState(null);
  const lastEventRef = useRef(null);

  // Türkçe sesi erken yükle
  useEffect(() => {
    if (window.speechSynthesis) {
      window.speechSynthesis.getVoices();
      const handler = () => { cachedTurkishVoice = null; getTurkishVoice(); };
      window.speechSynthesis.addEventListener('voiceschanged', handler);
      return () => window.speechSynthesis.removeEventListener('voiceschanged', handler);
    }
  }, []);

  // Yeni alert event'i geldiğinde ses + TTS (duplicate olsa bile çalışır)
  useEffect(() => {
    if (!lastAlertEvent || lastAlertEvent.timestamp === lastEventRef.current) return;
    lastEventRef.current = lastAlertEvent.timestamp;

    const alert = lastAlertEvent.alert;
    console.log('[DEBUG] AlertPanel ses tetikleniyor:', alert);
    const isCritical = alert.severity === 'CRITICAL';

    // 1. Bip sesi
    playAlertSound(isCritical ? 'critical' : 'warning');

    // 2. TTS - bip sonrası başlat
    const bipDuration = isCritical ? 600 : 500;
    setTimeout(() => speakAlert(alert), bipDuration);
  }, [lastAlertEvent]);

  // activeAlert açıkken alert güncellenirse (operator-alert ile cameraId gelirse) senkronize et
  useEffect(() => {
    if (!activeAlert) return;
    const fresh = alerts?.find(a => a.id === activeAlert.id);
    if (fresh && fresh !== activeAlert) {
      setActiveAlert(fresh);
    }
  }, [alerts, activeAlert]);

  const handleResolved = (alertId) => {
    setActiveAlert(null);
    // Alert'i listeden kaldır (socket event gelmese bile)
    onRemoveAlert?.(alertId);
  };

  const [filterSeverity, setFilterSeverity] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterBranch, setFilterBranch] = useState('');

  const allAlerts = alerts || [];

  // Filtreleme
  const filtered = useMemo(() => {
    return allAlerts.filter(a => {
      if (filterSeverity && a.severity !== filterSeverity) return false;
      if (filterType && a.type !== filterType) return false;
      if (filterBranch && a.branchName !== filterBranch) return false;
      return true;
    });
  }, [allAlerts, filterSeverity, filterType, filterBranch]);

  const criticalCount = allAlerts.filter(a => a.severity === 'CRITICAL').length;

  // Filtre dropdownları için seçenekler
  const branchOptions = useMemo(() => {
    const names = [...new Set(allAlerts.map(a => a.branchName).filter(Boolean))];
    return [{ value: '', label: 'Tüm Şubeler' }, ...names.map(n => ({ value: n, label: n }))];
  }, [allAlerts]);

  const typeOptions = useMemo(() => {
    const types = [...new Set(allAlerts.map(a => a.type).filter(Boolean))];
    return [{ value: '', label: 'Tüm Tipler' }, ...types.map(t => ({ value: t, label: alertTypeLabel(t) }))];
  }, [allAlerts]);

  const severityOptions = [
    { value: '', label: 'Tüm Ciddiyetler' },
    { value: 'CRITICAL', label: 'Kritik' },
    { value: 'WARNING', label: 'Uyarı' },
  ];

  const columns = [
    { key: 'severity', label: '', headerStyle: { width: 36 }, render: (v) => (
      <div style={{
        width: 22, height: 22, borderRadius: 5, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: v === 'CRITICAL' ? 'rgba(248,113,113,.18)' : 'rgba(251,191,36,.18)',
        color: v === 'CRITICAL' ? 'var(--accent-red)' : 'var(--accent-yellow)',
      }}>
        <AlertTriangle size={13} />
      </div>
    )},
    { key: 'branchName', label: 'Şube', render: (v, row) => (
      <span style={{ fontWeight: 700, color: row.severity === 'CRITICAL' ? 'var(--accent-red)' : 'var(--accent-yellow)' }}>
        {v || '—'}
      </span>
    )},
    { key: 'type', label: 'Tip', render: (v) => (
      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{alertTypeLabel(v)}</span>
    )},
    { key: 'plateNumber', label: 'Plaka', render: (v) => v ? (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 11, fontWeight: 600, padding: '1px 7px', borderRadius: 3, background: 'rgba(56,189,248,.12)', color: 'var(--accent-cyan)' }}>{v}</span>
    ) : <span style={{ color: 'var(--text-muted)' }}>—</span>},
    { key: 'createdAt', label: 'Zaman', headerStyle: { width: 100 }, render: (v) => (
      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{timeAgo(v)}</span>
    )},
    { key: '_action', label: '', headerStyle: { width: 80 }, render: (_, row) => (
      <button
        onClick={() => setActiveAlert(row)}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4,
          padding: '4px 10px', fontSize: 11, fontWeight: 600, borderRadius: 4,
          border: 'none', cursor: 'pointer',
          background: 'var(--accent-green)', color: '#fff',
        }}
      >
        <Wrench size={11} /> Çöz
      </button>
    )},
  ];

  return (
    <div className="cc2-panel-box">
      <div className="cc2-panel-header">
        <h4>Aktif Uyarılar {allAlerts.length > 0 && <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)', marginLeft: 6 }}>({allAlerts.length} toplam{criticalCount > 0 ? `, ${criticalCount} kritik` : ''})</span>}</h4>
        {allAlerts.length > 0 && <span className="cc2-panel-badge">{allAlerts.length}</span>}
      </div>

      {/* Filtreler */}
      <div style={{ display: 'flex', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 140px', minWidth: 140 }}>
          <SearchableSelect value={filterSeverity} onChange={setFilterSeverity} options={severityOptions} placeholder="Ciddiyet" searchPlaceholder="Ara..." />
        </div>
        <div style={{ flex: '1 1 160px', minWidth: 140 }}>
          <SearchableSelect value={filterType} onChange={setFilterType} options={typeOptions} placeholder="Tip" searchPlaceholder="Ara..." />
        </div>
        <div style={{ flex: '1 1 160px', minWidth: 140 }}>
          <SearchableSelect value={filterBranch} onChange={setFilterBranch} options={branchOptions} placeholder="Şube" searchPlaceholder="Şube ara..." />
        </div>
      </div>

      <div style={{ padding: '0 8px 8px' }}>
        <DataTable
          columns={columns}
          data={filtered}
          searchable
          searchPlaceholder="Şube, plaka veya tip ara..."
          defaultPageSize={10}
          emptyMessage="Aktif uyarı yok"
        />
      </div>

      {activeAlert && (
        <AlertActionModal
          alert={activeAlert}
          onClose={() => setActiveAlert(null)}
          onResolved={handleResolved}
        />
      )}
    </div>
  );
}

function alertTypeLabel(type) {
  switch (type) {
    case 'PAYMENT_FAILED': return 'Ödeme Hatası';
    case 'PLATE_UNREADABLE': return 'Plaka Okunamadı';
    case 'BARRIER_ERROR': return 'Bariyer Hatası';
    case 'FORCE_EXIT': return 'Zorla Çıkış';
    case 'ENTRY_DENIED': return 'Giriş Reddedildi';
    case 'NO_ENTRY_RECORD': return 'Giriş Kaydı Yok';
    default: return type || 'Uyarı';
  }
}

function timeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'az önce';
  if (mins < 60) return `${mins}dk önce`;
  return `${Math.floor(mins / 60)}sa önce`;
}

// === Bip Sesi ===
// Chrome autoplay policy: AudioContext sadece kullanıcı etkileşimi sonrası oluşturulabilir.
// Etkileşim öncesi gelen alert'ler sessiz kalır.
let sharedAudioCtx = null;

// AudioContext'i sadece kullanıcı tıklaması/tuşlamasında oluştur
if (typeof window !== 'undefined') {
  const unlockAudio = () => {
    if (!sharedAudioCtx) {
      try {
        sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        // AudioContext basariyla etkinlestirildi
      } catch (_) {}
    }
  };
  document.addEventListener('click', unlockAudio, { once: true });
  document.addEventListener('keydown', unlockAudio, { once: true });
  document.addEventListener('touchstart', unlockAudio, { once: true });
}

function playAlertSound(level) {
  if (!sharedAudioCtx) return; // Kullanıcı henüz etkileşime girmedi
  try {
    if (sharedAudioCtx.state === 'suspended') sharedAudioCtx.resume();
    const gain = sharedAudioCtx.createGain();
    gain.connect(sharedAudioCtx.destination);

    if (level === 'critical') {
      gain.gain.value = 0.4;
      [0, 200, 400].forEach(delay => {
        const osc = sharedAudioCtx.createOscillator();
        osc.connect(gain);
        osc.frequency.value = 1000;
        osc.start(sharedAudioCtx.currentTime + delay / 1000);
        osc.stop(sharedAudioCtx.currentTime + (delay + 120) / 1000);
      });
    } else {
      gain.gain.value = 0.3;
      [0, 250].forEach(delay => {
        const osc = sharedAudioCtx.createOscillator();
        osc.connect(gain);
        osc.frequency.value = 700;
        osc.start(sharedAudioCtx.currentTime + delay / 1000);
        osc.stop(sharedAudioCtx.currentTime + (delay + 150) / 1000);
      });
    }
  } catch (_) {}
}

// === TTS (Text-to-Speech) ===
let cachedTurkishVoice = null;

function getTurkishVoice() {
  if (cachedTurkishVoice) return cachedTurkishVoice;
  const voices = window.speechSynthesis?.getVoices() || [];
  // Google Türkçe sesi varsa onu tercih et (çok daha doğal)
  const googleTr = voices.find(v => v.lang.startsWith('tr') && v.name.toLowerCase().includes('google'));
  if (googleTr) { cachedTurkishVoice = googleTr; return googleTr; }
  // Microsoft Türkçe — ikinci tercih
  const msTr = voices.find(v => v.lang.startsWith('tr') && v.name.toLowerCase().includes('microsoft'));
  if (msTr) { cachedTurkishVoice = msTr; return msTr; }
  // Herhangi bir Türkçe ses
  cachedTurkishVoice = voices.find(v => v.lang.startsWith('tr')) || null;
  return cachedTurkishVoice;
}

function speakAlert(alert) {
  if (!window.speechSynthesis) return;
  try {
    window.speechSynthesis.cancel();

    const text = buildAlertPhrases(alert).join(' ');
    const voice = getTurkishVoice();

    // cancel() sonrası kısa gecikme — Chrome cancel sonrası hemen speak'i yok sayabiliyor
    setTimeout(() => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'tr-TR';
      utterance.rate = 0.92;
      utterance.pitch = 1.05;
      utterance.volume = 1.0;
      if (voice) utterance.voice = voice;
      // Bitince engine'i sıfırla (Chrome takılma bug'ı — sonraki speak çağrıları yok sayılmasın)
      utterance.onend = () => window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    }, 50);
  } catch (_) {}
}

function formatPlateForSpeech(plate) {
  if (!plate) return '';
  const groups = plate.match(/[A-ZÇĞİÖŞÜ]+|[0-9]+/gi) || [plate];
  const parts = groups.map(g => {
    if (/^[A-ZÇĞİÖŞÜ]+$/i.test(g)) {
      // Harf grubu: tek tek oku
      return g.toUpperCase().split('').join(' ');
    }
    // Rakam grubu: 4+ haneli → ikişerli böl, küçükler olduğu gibi
    if (g.length >= 4) {
      const pairs = [];
      for (let i = 0; i < g.length; i += 2) {
        pairs.push(g.slice(i, i + 2));
      }
      return pairs.join(' ');
    }
    return g;
  });
  return parts.join(' ');
}

function buildAlertPhrases(alert) {
  const branch = alert.branchName || '';
  const plate = alert.plateNumber ? formatPlateForSpeech(alert.plateNumber) : '';

  switch (alert.type) {
    case 'PAYMENT_FAILED':
      return plate
        ? [`Dikkat.`, `${branch}.`, `${plate}`, `ödeme hatası`]
        : [`Dikkat.`, `${branch}.`, `ödeme hatası`];
    case 'PLATE_UNREADABLE':
      return [`Dikkat.`, `${branch}.`, `plaka okunamadı`];
    case 'BARRIER_ERROR':
      return plate
        ? [`Acil.`, `${branch}.`, `${plate}`, `bariyer hatası`]
        : [`Acil.`, `${branch}.`, `bariyer hatası`];
    case 'ENTRY_DENIED':
      return plate
        ? [`Dikkat.`, `${branch}.`, `${plate}`, `giriş reddedildi. kayıtsız plaka`]
        : [`Dikkat.`, `${branch}.`, `giriş reddedildi`];
    case 'NO_ENTRY_RECORD':
      return plate
        ? [`Dikkat.`, `${branch}.`, `${plate}`, `giriş kaydı yok, çıkış yapıldı`]
        : [`Dikkat.`, `${branch}.`, `giriş kaydı yok`];
    default:
      return plate
        ? [`Uyarı.`, `${branch}.`, `${plate}`, `sorun var`]
        : [`Uyarı.`, `${branch}.`, `sorun var`];
  }
}
