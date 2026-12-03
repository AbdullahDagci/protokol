import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { CreditCard, DoorOpen, Edit3, LogIn, LogOut, RefreshCw, Wifi, WifiOff, X, Maximize, Minimize, Plus, Calendar, Clock, CalendarRange, List, Car, AlertTriangle, Camera, Image as ImageIcon, MoreVertical, Users, Ban } from 'lucide-react';
import api from '../utils/api';
import { useSocket } from '../hooks/useSocket';
import { useAuth } from '../hooks/useAuth';
import { useNotification } from '../hooks/useNotification';
import { useSerialBridge } from '../hooks/useSerialBridge';
import DataTable from '../components/DataTable';
import { formatPlate } from '../utils/formatPlate';
import ExitExemptionModal from '../components/control-center/ExitExemptionModal';
import PaymentModal from '../components/PaymentModal';
import CameraFeed from '../components/CameraFeed';
import RetroactiveExitModal from '../components/control-center/RetroactiveExitModal';
import SearchableSelect from '../components/SearchableSelect';
import BlacklistAlertModal from '../components/BlacklistAlertModal';
import BlacklistExitModal from '../components/BlacklistExitModal';

// Fare ile yakınlaştırılabilir görüntü kutusu — background-image tekniği
// Top-level component — her render'da yeniden tanımlanmaz (state korunur)
function ZoomBox({ url, label, height = 260, style, labelColor }) {
  const boxRef = useRef(null);
  const [zoom, setZoom] = useState(false);
  const [bgPos, setBgPos] = useState('50% 50%');
  const handleMove = (e) => {
    const box = boxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setBgPos(`${Math.max(0, Math.min(100, x))}% ${Math.max(0, Math.min(100, y))}%`);
  };
  return (
    <div
      ref={boxRef}
      onMouseEnter={() => setZoom(true)}
      onMouseLeave={() => { setZoom(false); setBgPos('50% 50%'); }}
      onMouseMove={handleMove}
      style={{
        position: 'relative',
        borderRadius: 8,
        height,
        backgroundColor: '#111',
        backgroundImage: `url(${url})`,
        backgroundRepeat: 'no-repeat',
        backgroundSize: zoom ? '250%' : 'contain',
        backgroundPosition: zoom ? bgPos : 'center',
        cursor: zoom ? 'zoom-out' : 'zoom-in',
        transition: 'background-size 120ms ease-out',
        ...style,
      }}
    >
      {label && (
        <div style={{ position: 'absolute', top: 8, left: 8, background: labelColor || 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 4, pointerEvents: 'none', zIndex: 2 }}>
          {label}
        </div>
      )}
    </div>
  );
}

function printReceipt({ plate, branchName, entryTime, exitTime, duration, amount, paymentMethod }) {
  const now = new Date();
  const receiptNo = `MKB-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  const formatTime = (d) => {
    if (!d) return '-';
    const date = new Date(d);
    return date.toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const formatDur = (min) => {
    if (!min) return '-';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h > 0 ? `${h} saat ${m} dakika` : `${m} dakika`;
  };

  const methodLabel = paymentMethod || 'Kentkart';

  const html = `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8">
<title>Otopark Makbuzu</title>
<style>
  @page { size: 80mm auto; margin: 0; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Segoe UI', 'Arial', sans-serif; width: 80mm; padding: 8mm 5mm; color: #000; background: #fff; }
  .center { text-align: center; }
  .line { border-top: 1px dashed #000; margin: 6px 0; }
  .row { display: flex; justify-content: space-between; padding: 2px 0; font-size: 11px; }
  .row .label { color: #555; }
  .row .value { font-weight: bold; text-align: right; }
  h1 { font-size: 16px; margin-bottom: 2px; }
  h2 { font-size: 12px; font-weight: normal; color: #555; margin-bottom: 8px; }
  .total { font-size: 22px; font-weight: bold; margin: 4px 0; }
  .footer { font-size: 9px; color: #888; margin-top: 10px; text-align: center; }
</style>
</head>
<body>
  <div class="center">
    <h1>PARKNET</h1>
    <h2>Otopark Yönetim Sistemi</h2>
  </div>
  <div class="line"></div>
  <div class="center">
    <div style="font-size:10px;color:#555;">Makbuz No</div>
    <div style="font-size:11px;font-weight:bold;">${receiptNo}</div>
  </div>
  <div class="line"></div>
  <div class="row"><span class="label">Şube:</span><span class="value">${branchName || '-'}</span></div>
  <div class="row"><span class="label">Plaka:</span><span class="value">${plate}</span></div>
  <div class="row"><span class="label">Giriş:</span><span class="value">${formatTime(entryTime)}</span></div>
  <div class="row"><span class="label">Çıkış:</span><span class="value">${formatTime(exitTime || now)}</span></div>
  <div class="row"><span class="label">Süre:</span><span class="value">${formatDur(duration)}</span></div>
  <div class="line"></div>
  <div class="row"><span class="label">Ödeme:</span><span class="value">${methodLabel}</span></div>
  <div class="center">
    <div class="total">${Number(amount || 0).toFixed(2)} TL</div>
  </div>
  <div class="line"></div>
  <div class="footer">
    ${now.toLocaleString('tr-TR')}<br/>
    Bu belge bilgi amaçlı düzenlenmiştir.<br/>
    Teşekkür ederiz, iyi yolculuklar!
  </div>
</body>
</html>`;

  const w = window.open('', '_blank', 'width=350,height=600');
  if (w) {
    w.document.write(html);
    w.document.close();
    w.onload = () => { w.print(); };
  }
}

export default function AnprPage() {
  const [branches, setBranches] = useState([]);
  const [selectedBranch, setSelectedBranch] = useState(() => localStorage.getItem('parknet_selectedBranch') || '');
  const [gates, setGates] = useState([]);
  const [cameras, setCameras] = useState([]);
  const [barrierLoading, setBarrierLoading] = useState(null); // {cameraId, action}
  const [selectedGate, setSelectedGate] = useState(() => localStorage.getItem('parknet_selectedGate') || '');
  const [recentLogs, setRecentLogs] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('48h'); // '48h' | 'today' | 'yesterday'
  const [occupancy, setOccupancy] = useState({ occupied: 0, capacity: 0 });
  // View mode: 'normal' | 'compact'. Kullanıcı seçimi localStorage'da kalır.
  const [viewMode, setViewMode] = useState(() => {
    const saved = localStorage.getItem('parknet_anpr_view');
    if (saved === 'normal' || saved === 'compact') return saved;
    // Geri uyumluluk: eski boolean flag
    if (localStorage.getItem('parknet_compact') === '1') return 'compact';
    return 'normal';
  });
  const compactMode = viewMode === 'compact';
  const cameraHidden = false;

  // Geniş ekranda (≥ 1100px) yatay düzen: tablo solda, kameralar sağda dikey
  const [isWideScreen, setIsWideScreen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1100);
  useEffect(() => {
    const onResize = () => setIsWideScreen(window.innerWidth >= 1100);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const horizontalLayout = isWideScreen && !cameraHidden;
  // Yatay modda kamera kolon genişliği (compact'ta daha dar)
  const cameraColWidth = compactMode ? 400 : 540;

  // Tabloda fotoğraf gösterim modu: false = ikon + hover peek (varsayılan), true = klasik thumb
  const [showThumbs, setShowThumbs] = useState(() => localStorage.getItem('parknet_anpr_thumbs') === '1');
  const toggleShowThumbs = useCallback(() => {
    setShowThumbs(prev => {
      const next = !prev;
      localStorage.setItem('parknet_anpr_thumbs', next ? '1' : '0');
      return next;
    });
  }, []);
  // Hover peek state — tek paylaşılan popover
  const [peek, setPeek] = useState(null); // { url, x, y } | null
  const showManualEntry = true;
  const showManualExit = true;

  // Giriş paneli state
  const [entryPlate, setEntryPlate] = useState('');
  // Manuel giriş tarihi — modal açıldığında "şimdi" ile doldurulur, operatör isterse değiştirir
  const [entryCustomDate, setEntryCustomDate] = useState(''); // YYYY-MM-DD
  const [entryCustomTimeStr, setEntryCustomTimeStr] = useState(''); // HH:mm
  const [entryResult, setEntryResult] = useState(null);
  const [entryProcessing, setEntryProcessing] = useState(false);

  // Çıkış paneli state
  const [exitPlate, setExitPlate] = useState('');
  const [exitResult, setExitResult] = useState(null);
  const [exitProcessing, setExitProcessing] = useState(false);
  const paymentRetryRef = useRef(null); // { timer, deadline, vehicleLogId, amount }

  // Aktif ödeme takibi: vehicleLogId → 'waiting' | 'completed' | 'failed'
  const [activePayments, setActivePayments] = useState({});
  const [paymentElapsed, setPaymentElapsed] = useState(0); // saniye
  const paymentStartsRef = useRef({}); // { vehicleLogId: startTimestamp } — modal kapatılıp açılsa bile sayaç aynı yerden devam eder

  // İstisnalı çıkış modal state
  const [exitExemptionTarget, setExitExemptionTarget] = useState(null); // vehicleLog objesi
  // Geriye dönük çıkış modal state (giriş kaydı yoksa)
  const [retroactiveModalOpen, setRetroactiveModalOpen] = useState(false);

  // Kara liste alarmı (giriş kamerasında engellenen plaka)
  const [blacklistAlert, setBlacklistAlert] = useState(null);
  // Manuel girişte kara liste onayı — { plate, blacklisted: {...} }
  const [blacklistManualConfirm, setBlacklistManualConfirm] = useState(null);
  // Kara liste çıkış alarmı — operator borç ekleyip ödeme başlatır
  const [blacklistExitAlert, setBlacklistExitAlert] = useState(null);

  // Plaka düzenleme modal state
  const [editModal, setEditModal] = useState(null); // { id, plateNumber }
  const [editPlateValue, setEditPlateValue] = useState('');
  // Inline plaka düzenleme (manuel çıkış modalı içinde)
  const [inlineEdit, setInlineEdit] = useState(null); // { id, value, saving? }

  const lastAnprPlate = useRef(null);
  const notifiedToastsRef = useRef(new Map()); // key → timestamp (toast tekrarını önle)
  const exitResultRef = useRef(null);
  const { lastEvent, lastAnprDetection, lastPaymentCompleted, lastPaymentFailed, joinBranch, leaveBranch, joinGate, leaveGate } = useSocket();
  const { user } = useAuth();
  const notify = useNotification();
  const selectedGateObj = gates.find(g => g.id === selectedGate);
  // HTTPS sayfada ws:// çalışmaz — proxy üzerinden bağlan
  const bridgeUrl = (() => {
    if (!selectedGateObj?.serialBridgeUrl || !selectedGate) return null;
    if (window.location.protocol === 'https:') {
      return api.getBridgeProxyUrl(selectedGate);
    }
    return selectedGateObj.serialBridgeUrl;
  })();
  const bridge = useSerialBridge(bridgeUrl);

  exitResultRef.current = exitResult;

  const isOperator = user?.role === 'OPERATOR' && user?.branchId;
  const hasGateAssignment = false; // Operatörler şubesindeki tüm kapılara erişebilir

  // formatPlate: utils/formatPlate.js'den import ediliyor

  useEffect(() => {
    api.getBranches().then((b) => {
      setBranches(b);
      if (isOperator) setSelectedBranch(user.branchId);
    });
    // Kapılar şube bağımlı useEffect'te yüklenecek, ama ilk yüklemede
    // kayıtlı şube yoksa veya operatör ataması varsa burada da yükle
    if (hasGateAssignment) {
      api.getGates().then((g) => {
        setGates(g);
        setSelectedGate(user.gateId);
      });
    }
    loadRecentLogs();
  }, []);

  useEffect(() => {
    localStorage.setItem('parknet_selectedBranch', selectedBranch);
    if (!selectedBranch) return;
    joinBranch(selectedBranch);
    return () => leaveBranch(selectedBranch);
  }, [selectedBranch]);

  // Kapı seçildiğinde gate room'a katıl
  useEffect(() => {
    localStorage.setItem('parknet_selectedGate', selectedGate);
    if (!selectedGate) return;
    joinGate(selectedGate);
    return () => leaveGate(selectedGate);
  }, [selectedGate]);

  // Şube değiştiğinde kapıları filtrele
  const initialGateLoaded = useRef(false);
  useEffect(() => {
    if (!selectedBranch) { setGates([]); setSelectedGate(''); return; }
    // Kameraları da yükle (bariyer kontrolü için)
    api.getCameras().then((all) => {
      setCameras((all || []).filter((c) => c.branchId === selectedBranch && c.isActive));
    }).catch(() => setCameras([]));
    api.getGates(selectedBranch).then((g) => {
      setGates(g);
      if (hasGateAssignment && g.some((gate) => gate.id === user.gateId)) {
        setSelectedGate(user.gateId);
      } else if (!initialGateLoaded.current) {
        // İlk yüklemede localStorage'dan gelen değeri koru (kapı bu şubeye aitse)
        initialGateLoaded.current = true;
        const saved = localStorage.getItem('parknet_selectedGate');
        if (saved && g.some((gate) => gate.id === saved)) {
          setSelectedGate(saved);
        } else {
          setSelectedGate('');
        }
      } else {
        setSelectedGate('');
      }
    });
  }, [selectedBranch]);

  const loadRecentLogs = () => {
    const params = { limit: 500 };
    if (selectedBranch) params.branchId = selectedBranch;
    if (dateFilter === 'today') {
      params.date = new Date().toISOString().split('T')[0];
    } else if (dateFilter === 'yesterday') {
      const d = new Date(); d.setDate(d.getDate() - 1);
      params.date = d.toISOString().split('T')[0];
    } else {
      params.sinceHours = 48;
    }
    api.getVehicleLogs(params).then((data) => setRecentLogs(data.logs || []));
  };

  // Şube veya tarih filtresi değiştiğinde kayıtları yeniden yükle
  useEffect(() => { loadRecentLogs(); }, [selectedBranch, dateFilter]);

  // Doluluk verisi — API'den çek (tablo limiti ile yanlış saymaması için)
  const loadOccupancy = async () => {
    if (!selectedBranch) return;
    try {
      const stats = await api.getBranchStats(selectedBranch);
      setOccupancy({ occupied: stats.occupied ?? 0, capacity: stats.capacity ?? 0 });
    } catch {
      const branch = branches.find(b => b.id === selectedBranch);
      const parked = recentLogs.filter(l => l.branchId === selectedBranch && ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'].includes(l.status)).length;
      setOccupancy({ occupied: parked, capacity: branch?.capacity || 0 });
    }
  };
  useEffect(() => { loadOccupancy(); }, [selectedBranch, branches]);
  useEffect(() => { if (lastEvent?.type === 'entry' || lastEvent?.type === 'exit' || lastEvent?.type === 'occupancy') loadOccupancy(); }, [lastEvent]);

  // Tam ekran modu
  const [isFullscreen, setIsFullscreen] = useState(false);
  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen?.().then(() => setIsFullscreen(false)).catch(() => {});
    }
  }, []);

  // View mode toggle — normal ↔ compact
  const toggleViewMode = useCallback(() => {
    setViewMode(prev => {
      const next = prev === 'normal' ? 'compact' : 'normal';
      localStorage.setItem('parknet_anpr_view', next);
      return next;
    });
  }, []);

  // Kamera yüksekliği — yatay modda daha büyük (sağda tek sütun olduğu için alan var)
  const camHeight = horizontalLayout
    ? (compactMode ? 240 : 340)
    : (compactMode ? 140 : 200);
  // Tablo fotoğraf boyutu
  const thumbSize = compactMode ? { w: 50, h: 32 } : { w: 70, h: 44 };

  // Tüm eventlerde tabloyu yenile (debounced — üst üste çağrıları engelle)
  const reloadTimerRef = useRef(null);
  const debouncedReload = useCallback(() => {
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => { loadRecentLogs(); loadOccupancy(); }, 500);
  }, [selectedBranch]);

  // Bariyer animasyonu başlat

  // Plaka okunamadı bildirimi
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'plate-unreadable') return;
    const data = lastEvent.data;
    if (selectedBranch && data.branchId && data.branchId !== selectedBranch) return;
    if (selectedGate && data.gateId && data.gateId !== selectedGate) return;
    const dir = data.direction === 'out' ? 'Çıkış' : 'Giriş';
    notify.warning(`Plaka okunamadı — ${data.cameraName || 'Kamera'} (${dir})${data.vehicleLogId ? ' — kayıt oluşturuldu, düzenleme gerekli' : ''}`);
    debouncedReload();
  }, [lastEvent]);

  // Giriş kaydı olmayan araç algılandı — geriye dönük modal aç
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'no-entry-record') return;
    const data = lastEvent.data;
    if (!data?.plateNumber) return;
    if (selectedBranch && data.branchId && data.branchId !== selectedBranch) return;
    setExitPlate(data.plateNumber.toUpperCase());
    setRetroactiveModalOpen(true);
  }, [lastEvent]);

  // Kara liste alarmı
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'blacklist-alert') return;
    const data = lastEvent.data;
    if (!data?.plateNumber) return;
    if (selectedBranch && data.branchId && data.branchId !== selectedBranch) return;
    setBlacklistAlert(data);
  }, [lastEvent, selectedBranch]);

  // Kara liste ÇIKIŞ alarmı
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'blacklist-exit-alert') return;
    const data = lastEvent.data;
    if (!data?.plateNumber) return;
    if (selectedBranch && data.branchId && data.branchId !== selectedBranch) return;
    setBlacklistExitAlert(data);
  }, [lastEvent, selectedBranch]);

  const handleBlacklistExitSubmit = async ({ pastDebtIds }) => {
    if (!blacklistExitAlert) return;
    try {
      const result = await api.blacklistExitCharge({
        vehicleLogId: blacklistExitAlert.vehicleLogId,
        cameraId: blacklistExitAlert.cameraId,
        pastDebtIds,
      });
      // PaymentModal'ı aç — autoCharge backend'de başlayacak, sayaç dönecek
      const totalAmount = Number(result?.totalAmount) || (Number(blacklistExitAlert.amount || 0) + (pastDebtIds || []).reduce((s, id) => {
        const d = (blacklistExitAlert.pastDebts || []).find(x => x.id === id);
        return s + (d ? Number(d.amount || 0) : 0);
      }, 0));
      setExitResult({
        type: 'exit',
        plate: blacklistExitAlert.plateNumber,
        branchName: blacklistExitAlert.branchName,
        entryTime: blacklistExitAlert.entryTime,
        exitTime: new Date().toISOString(),
        duration: blacklistExitAlert.duration,
        amount: totalAmount,
        requiresPayment: true,
        vehicleLogId: blacklistExitAlert.vehicleLogId,
        paymentStatus: 'waiting',
        autoCharging: true,
      });
      notify.success('Ödeme gönderildi — kartı okutun');
      setBlacklistExitAlert(null);
    } catch (err) {
      notify.error(err.message || 'Ödeme gönderilemedi');
    }
  };

  const handleBlacklistOverride = async () => {
    if (!blacklistAlert) return;
    try {
      await api.blacklistOverride({
        cameraId: blacklistAlert.cameraId,
        plateNumber: blacklistAlert.plateNumber,
        blacklistId: blacklistAlert.blacklistId,
        reason: 'Operatör manuel onay',
      });
      notify.success(`${blacklistAlert.plateNumber} için bariyer açıldı (kayda geçti)`);
      setBlacklistAlert(null);
    } catch (err) {
      notify.error(err.message || 'Bariyer açılamadı');
    }
  };

  // ANPR algılama — giriş/çıkışa göre doğru panele yönlendir
  // lastAnprDetection: ayrı state slot, lastEvent batching'de overwrite olmasın diye
  useEffect(() => {
    if (!lastAnprDetection) return;
    const data = lastAnprDetection.data;
    if (!data?.plateNumber) return;
    if (selectedBranch && data.branchId && data.branchId !== selectedBranch) return;
    // Kapı filtresi: seçili kapı varsa sadece o kapının olaylarını göster
    if (selectedGate && data.gateId && data.gateId !== selectedGate) return;

    const plate = data.plateNumber.toUpperCase();
    const dir = data.direction || 'in';
    const now = Date.now();
    // SIKI dedup: aynı plaka+yön 10sn içinde sadece 1 kez toast üretir (kamera 3x push atsa bile)
    const dedupKey = `${plate}:${dir}`;
    const lastNotified = notifiedToastsRef.current.get(dedupKey);
    if (lastNotified && now - lastNotified < 10000) {
      console.log('[DEDUP] atlandı', dedupKey, 'son:', now - lastNotified, 'ms önce');
      return;
    }
    for (const [k, t] of notifiedToastsRef.current) {
      if (now - t > 60000) notifiedToastsRef.current.delete(k);
    }
    notifiedToastsRef.current.set(dedupKey, now);
    // Hata durumunda aynı plaka tekrar gelirse (dedup süresi geçmiş), mevcut hata sonucunu koru
    if (dir === 'out' && exitResult?.type === 'error' && lastAnprPlate.current?.plate === plate) return;
    if (dir === 'in' && entryResult?.type === 'error' && lastAnprPlate.current?.plate === plate) return;
    lastAnprPlate.current = { key: dedupKey, plate, time: now };

    const branchName = branches.find((b) => b.id === (data.branchId || selectedBranch))?.name || '';

    if (data.denied) {
      // Giriş reddedildi (kısıtlı otopark, kapasite dolu vb.)
      setEntryPlate(plate);
      setEntryResult({ type: 'error', plate, message: data.denyReason || 'Giriş reddedildi' });
      return;
    }

    if (data.skipped) {
      if (data.direction === 'out') {
        notify.warning(`${plate} — ${data.skipReason || 'Araç içeride bulunamadı'}`);
      } else {
        notify.info(`${plate} — ${data.skipReason || 'Araç zaten içeride'}`);
      }
    } else if (data.direction === 'out' && data.noEntryRecord) {
      setExitPlate(plate);
      setRetroactiveModalOpen(true);
    } else if (data.direction === 'out') {
      if (data.requiresPayment && data.amount > 0) {
        // Ödeme gerekli → ödeme modal'ı aç
        setExitResult({
          type: 'exit', plate, branchName,
          isSubscriber: data.isSubscriber, subscriberName: data.subscriberName,
          isFreePlate: data.isFreePlate, freePlateName: data.freePlateName,
          entryTime: data.entryTime, amount: data.amount, duration: data.duration,
          requiresPayment: true, vehicleLogId: data.vehicleLogId, paymentStatus: 'waiting', hasExemption: false,
        });
      } else {
        // Ücretsiz çıkış → toast
        const label = data.isSubscriber ? `Abone: ${data.subscriberName}` : data.isFreePlate ? `Muaf: ${data.freePlateName}` : '';
        notify.success(`${plate} — Çıkış ✓ ${label ? `(${label})` : ''} ${data.amount > 0 ? `₺${data.amount}` : 'Ücretsiz'}`);
      }
    } else {
      // Giriş → toast
      const label = data.isSubscriber ? `Abone: ${data.subscriberName}` : data.isFreePlate ? `Muaf: ${data.freePlateName}` : '';
      notify.success(`${plate} — Giriş ✓ ${label ? `(${label})` : ''}`);
      setEntryResult({
        type: 'entry', plate, branchName,
        isSubscriber: data.isSubscriber, subscriberName: data.subscriberName,
        isFreePlate: data.isFreePlate, freePlateName: data.freePlateName,
        freePlateType: data.freePlateType,
      });
    }
    debouncedReload();
  }, [lastAnprDetection]);

  // vehicle-entry fallback — anpr-detection kaçırılırsa giriş bilgisini yine de göster (toast yok, sadece tablo yenile)
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'entry') return;
    const data = lastEvent.data;
    if (!data?.plateNumber) return;
    if (selectedBranch && data.branchId && data.branchId !== selectedBranch) return;
    if (selectedGate && data.gateId && data.gateId !== selectedGate) return;
    // anpr handler zaten işlediyse tekrar tetikleme
    const plate = data.plateNumber.toUpperCase();
    if (lastAnprPlate.current?.plate === plate && Date.now() - (lastAnprPlate.current?.time || 0) < 10000) return;
    debouncedReload();
  }, [lastEvent]);

  // Retry timer temizle
  const clearPaymentRetry = useCallback(() => {
    if (paymentRetryRef.current?.cancel) {
      paymentRetryRef.current.cancel();
    }
    if (paymentRetryRef.current?.timer) {
      clearTimeout(paymentRetryRef.current.timer);
    }
    paymentRetryRef.current = null;
  }, []);

  // Serial-bridge üzerinden ödeme başlat (3dk otomatik retry)
  const startBridgePayment = useCallback(async (vehicleLogId, amount, plateNumber, isRetry = false) => {
    if (!bridge.connected) {
      // Retry modundayken bağlantı düşmüşse tekrar denemeye devam et
      const ref = paymentRetryRef.current;
      const remaining = ref ? ref.deadline - Date.now() : 0;
      if (isRetry && remaining > 0) {
        setExitResult((prev) => prev ? { ...prev, paymentStatus: 'retrying', paymentError: 'Validatör bağlantısı bekleniyor...' } : prev);
        paymentRetryRef.current.timer = setTimeout(() => {
          startBridgePayment(vehicleLogId, amount, plateNumber, true);
        }, 2000);
        return;
      }
      setExitResult((prev) => prev ? { ...prev, paymentStatus: 'failed', paymentError: 'Validatöre bağlanılamadı' } : prev);
      notify.error('Validatöre bağlanılamadı');
      return;
    }

    // İlk denemede deadline oluştur (3 dakika)
    if (!isRetry) {
      clearPaymentRetry();
      paymentRetryRef.current = { timer: null, deadline: Date.now() + 3 * 60 * 1000, vehicleLogId, amount, plateNumber };
    }

    setExitResult((prev) => prev ? { ...prev, paymentStatus: 'waiting', paymentError: null } : prev);
    clearPaymentRetry();

    let stopped = false;
    const deadline = Date.now() + 180000;
    paymentRetryRef.current = { vehicleLogId, amount, plateNumber, deadline,
      cancel: () => { stopped = true; }
    };

    // Sıralı döngü: debit gönder → cihaz 5sn bekler → yanıt gelir → hemen tekrar gönder
    (async () => {
      while (!stopped && Date.now() < deadline) {
        if (!bridge.connected) {
          await new Promise(r => setTimeout(r, 1000));
          continue;
        }
        try {
          const result = await bridge.debit(amount);

          // Kart okundu — başarılı!
          stopped = true;
          paymentRetryRef.current = null;
          setExitResult((prev) => prev ? { ...prev, paymentStatus: 'completed', paid: true, paidMethod: 'Kentkart' } : prev);
          notify.success('Ödeme başarılı');

          try {
            await api.recordPayment({
              vehicleLogId,
              amount,
              paymentMethod: 'KENTKART',
              providerData: {
                uid: result.uid,
                cardNumber: result.cardNumber,
                totalMoney: result.totalMoney,
                transactionNumber: result.transactionNumber,
                rawResponse: result.rawResponse,
                simulate: result.simulate || false,
              },
            });
            loadRecentLogs();
          } catch (recordErr) {
            console.error('Ödeme kaydı hatası:', recordErr);
            notify.error(`Ödeme alındı ama kayıt başarısız: ${recordErr.message}`);
            setExitResult((prev) => prev ? { ...prev, paymentStatus: 'failed', paymentError: `Kayıt hatası: ${recordErr.message}` } : prev);
          }
          return;
        } catch {
          // Debit yanıt gelmedi — ödeme alınmış olabilir, backend'den kontrol et
          try {
            const check = await api.checkPaymentStatus(vehicleLogId);
            if (check.paid) {
              stopped = true;
              paymentRetryRef.current = null;
              setExitResult((prev) => prev ? { ...prev, paymentStatus: 'completed', paid: true } : prev);
              notify.success('Ödeme alındı');
              loadRecentLogs();
              return;
            }
          } catch {}
        }
      }

      // 3dk doldu veya iptal edildi
      if (!stopped) {
        paymentRetryRef.current = null;
        setExitResult((prev) => prev?.paymentStatus === 'waiting' ? { ...prev, paymentStatus: 'failed', paymentError: 'Süre doldu — kart okutulmadı' } : prev);
        notify.error('Ödeme süresi doldu');
      }
    })();
  }, [bridge.connected, bridge.debit, notify]);

  // payment-required event — autoCharge backend'de çalışıyorsa frontend debit gönderme
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'payment-required') return;
    const data = lastEvent.data;
    if (!data?.vehicleLogId || !data?.amount) return;

    // autoCharging: backend otomatik ödeme alıyor, frontend sadece göstersin
    setExitResult((prev) => {
      if (prev?.vehicleLogId === data.vehicleLogId) {
        return { ...prev, paymentStatus: 'waiting', autoCharging: !!data.autoCharging };
      }
      return prev;
    });
  }, [lastEvent]);

  // Backend deneme indicator (1/5, 2/5, ...)
  useEffect(() => {
    if (!lastEvent || lastEvent.type !== 'payment-attempt') return;
    const data = lastEvent.data;
    if (!data?.vehicleLogId) return;
    if (exitResultRef.current?.vehicleLogId === data.vehicleLogId) {
      setExitResult((prev) => prev ? { ...prev, attempt: { current: data.current, total: data.total } } : prev);
    }
  }, [lastEvent]);

  // Backend autoCharge başarılı olduğunda UI güncelle
  // lastPaymentCompleted: ayrı state slot, batching'de kaybolmasın
  useEffect(() => {
    if (!lastPaymentCompleted) return;
    const data = lastPaymentCompleted.data;
    if (!data?.vehicleLogId) return;

    delete paymentStartsRef.current[data.vehicleLogId];
    setActivePayments(prev => ({ ...prev, [data.vehicleLogId]: 'completed' }));
    if (exitResultRef.current?.vehicleLogId === data.vehicleLogId) {
      clearPaymentRetry();
      setExitResult((prev) => prev ? { ...prev, paymentStatus: 'completed', paymentError: null } : prev);
      notify.success(`${exitResultRef.current?.plate || ''} — Ödeme alındı: ₺${data.amount}`);
      setTimeout(() => setExitResult(null), 3000);
    }
    debouncedReload();
  }, [lastPaymentCompleted]);

  // Backend autoCharge başarısız olduğunda UI güncelle
  // lastPaymentFailed: ayrı state slot, batching'de kaybolmasın
  useEffect(() => {
    if (!lastPaymentFailed) return;
    const data = lastPaymentFailed.data;
    if (!data?.vehicleLogId) return;

    // Ödeme sayaç başlangıç zamanını temizle
    delete paymentStartsRef.current[data.vehicleLogId];

    // Operatör müdahalesi (pause) ise sadece state'i temizle — hata gösterme
    if (data.paused) {
      setActivePayments(prev => {
        const next = { ...prev };
        delete next[data.vehicleLogId];
        return next;
      });
      debouncedReload();
      return;
    }

    setActivePayments(prev => ({ ...prev, [data.vehicleLogId]: 'failed' }));
    if (exitResultRef.current?.vehicleLogId === data.vehicleLogId) {
      clearPaymentRetry();
      setExitResult((prev) => prev ? { ...prev, paymentStatus: 'failed', paymentError: data.error || 'Ödeme başarısız' } : prev);
      notify.error(`Ödeme başarısız: ${data.error || 'Bilinmeyen hata'}`);
    }
    debouncedReload();
  }, [lastPaymentFailed]);

  // entry/exit event — fotoğraf yüklenmesi için 3sn sonra ek yenileme
  useEffect(() => {
    if (lastEvent?.type === 'entry' || lastEvent?.type === 'exit') {
      setTimeout(debouncedReload, 3000);
    }
  }, [lastEvent]);

  // Retry sayacını her saniye güncelle
  useEffect(() => {
    if (exitResult?.paymentStatus !== 'retrying') return;
    const interval = setInterval(() => {
      const ref = paymentRetryRef.current;
      if (!ref) return;
      const remaining = Math.max(0, Math.ceil((ref.deadline - Date.now()) / 1000));
      setExitResult((prev) => prev?.paymentStatus === 'retrying' ? { ...prev, retryRemaining: remaining } : prev);
    }, 1000);
    return () => clearInterval(interval);
  }, [exitResult?.paymentStatus]);

  // Component unmount veya exitResult temizlendiğinde retry durdur
  useEffect(() => {
    return () => clearPaymentRetry();
  }, []);

  // Ödeme modal'ı açıkken ileri sayan sayaç — startTime'dan elapsed hesaplar (modal kapanıp açılsa bile devam eder)
  useEffect(() => {
    if (exitResult?.requiresPayment && exitResult?.paymentStatus === 'waiting' && exitResult?.vehicleLogId) {
      const vid = exitResult.vehicleLogId;
      // Başlangıç zamanı yoksa şimdi ayarla
      if (!paymentStartsRef.current[vid]) {
        paymentStartsRef.current[vid] = Date.now();
      }
      const startTime = paymentStartsRef.current[vid];
      setPaymentElapsed(Math.floor((Date.now() - startTime) / 1000));
      const timer = setInterval(() => {
        setPaymentElapsed(Math.floor((Date.now() - startTime) / 1000));
      }, 1000);
      return () => clearInterval(timer);
    }
    if (!exitResult?.requiresPayment) setPaymentElapsed(0);
  }, [exitResult?.requiresPayment, exitResult?.paymentStatus, exitResult?.vehicleLogId]);

  // Giriş bariyer tetikleyici — her girişte bariyer açılır
  // Manuel giriş tarama
  const handleEntry = async (opts = {}) => {
    if (!entryPlate.trim() || !selectedBranch) return;
    setEntryProcessing(true);
    setEntryResult(null);
    try {
      const plate = entryPlate.toUpperCase().replace(/\s/g, '').trim();
      const payload = { branchId: selectedBranch, plateNumber: plate };
      if (entryCustomDate && entryCustomTimeStr) {
        const combined = new Date(`${entryCustomDate}T${entryCustomTimeStr}:00`);
        if (!isNaN(combined.getTime())) payload.entryTime = combined.toISOString();
      }
      if (opts.force) {
        payload.force = true;
        payload.overrideReason = opts.overrideReason || 'Operatör manuel onay';
      }
      const entryData = await api.vehicleEntry(payload);
      setEntryResult({
        type: 'entry',
        plate,
        isSubscriber: entryData.isSubscriber,
        subscriberName: entryData.subscriber?.name,
      });
      loadRecentLogs();
      setEntryPlate('');
      setEntryCustomDate('');
      setEntryCustomTimeStr('');
      setManualModal(null);
      setBlacklistManualConfirm(null);
    } catch (err) {
      // Kara liste 409 yakala
      if (err.status === 409 && err.data?.error === 'BLACKLIST' && err.data?.blacklisted) {
        setBlacklistManualConfirm({ plate: entryPlate.toUpperCase().replace(/\s/g, '').trim(), blacklisted: err.data.blacklisted });
        return;
      }
      setEntryResult({ type: 'error', message: err.message });
    } finally {
      setEntryProcessing(false);
    }
  };

  // Manuel çıkış: plakayı ara
  // - PAYMENT_PENDING kayıt varsa: ücret zaten hesaplanmış, direkt ödeme akışına gir
  // - PARKED kayıt varsa: istisna modalını aç
  // - Kayıt yoksa: geriye dönük modalı aç
  const handleExit = async () => {
    if (!exitPlate.trim() || !selectedBranch) return;
    setExitProcessing(true);
    setExitResult(null);
    try {
      const plate = exitPlate.toUpperCase().replace(/\s/g, '').trim();
      const searchResult = await api.searchPlate(plate);
      // PARKED öncelikli — borçlu kayıt değil, içerideki aracı işleyelim
      const activeLog = searchResult.recentLogs?.find((l) => l.status === 'PARKED')
        || searchResult.recentLogs?.find((l) => ['PAYMENT_PENDING', 'EXITING'].includes(l.status));
      const branchName = branches.find((b) => b.id === selectedBranch)?.name || '';

      if (!activeLog) {
        // Geriye dönük modal plaka bilgisine ihtiyaç duyduğu için exitPlate'i koruyoruz
        setManualModal(null); // Manuel çıkış modalı arkada kalmasın
        setRetroactiveModalOpen(true);
        return;
      } else if (activeLog.status === 'PAYMENT_PENDING' || activeLog.status === 'EXITING') {
        // Ücret zaten hesaplanmış — backend autoCharge ile ödeme al
        if (activeLog.amount > 0) {
          // Backend autoCharge'ı tetikle (frontend bridge debit yerine)
          try {
            const r = await api.retryPayment(activeLog.id);
            // Kara liste tetiklendi — PaymentModal acma, BlacklistExitModal socket ile gelir
            if (r?.blacklistAlert) {
              setExitPlate('');
              setManualModal(null);
              loadRecentLogs();
              return;
            }
          } catch (err) {
            console.warn('retryPayment:', err.message);
          }
        }
        setExitResult({
          type: 'exit',
          plate,
          branchName,
          entryTime: activeLog.entryTime,
          exitTime: activeLog.exitTime || new Date().toISOString(),
          isSubscriber: !!searchResult.subscriber,
          subscriberName: searchResult.subscriber?.name,
          duration: activeLog.duration,
          amount: activeLog.amount,
          requiresPayment: true,
          vehicleLogId: activeLog.id,
          paymentStatus: 'waiting',
        });
      } else {
        setExitExemptionTarget({
          id: activeLog.id,
          plateNumber: activeLog.plateNumber,
          entryTime: activeLog.entryTime,
          amount: activeLog.amount || 0,
          isSubscriber: !!searchResult.subscriber,
        });
      }
      setExitPlate('');
      setManualModal(null);
    } catch (err) {
      setExitResult({ type: 'error', message: err.message });
    } finally {
      setExitProcessing(false);
    }
  };

  // Bariyer aç / kapat
  const handleBarrier = async (cam, action) => {
    setBarrierLoading({ cameraId: cam.id, action });
    try {
      const reason = `ANPR ekranından uzaktan ${action === 'open' ? 'açma' : 'kapatma'}`;
      if (action === 'open') await api.openBarrierRemote(cam.id, reason);
      else await api.closeBarrierRemote(cam.id, reason);
      notify.success(`${cam.name} ${action === 'open' ? 'açıldı' : 'kapatıldı'}`);
    } catch (err) {
      notify.error(`Bariyer hatası: ${err.message}`);
    } finally {
      setBarrierLoading(null);
    }
  };

  // Manuel ödeme — serial-bridge üzerinden
  const handleManualPayment = async () => {
    if (!exitResult?.vehicleLogId || !exitResult?.amount) return;
    startBridgePayment(exitResult.vehicleLogId, exitResult.amount, exitResult.plate);
  };

  const formatDuration = (min) => {
    if (!min) return '-';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h > 0 ? `${h}s ${m}dk` : `${m}dk`;
  };

  const handleEditPlate = (row) => {
    setEditModal({ id: row.id, plateNumber: row.plateNumber, entryImageUrl: row.entryImageUrl });
    setEditPlateValue(row.plateNumber);
  };

  const handleEditPlateSubmit = async () => {
    if (!editModal) return;
    const clean = editPlateValue.trim().toUpperCase().replace(/\s/g, '');
    if (clean === editModal.plateNumber) { setEditModal(null); return; }
    if (clean.length < 5) { notify.error('Geçerli bir plaka girin'); return; }
    try {
      await api.editPlate(editModal.id, clean);
      notify.success(`Plaka düzenlendi: ${editModal.plateNumber} → ${clean}`);
      setEditModal(null);
      loadRecentLogs();
    } catch (err) {
      notify.error(err.message);
    }
  };

  const handleRetryPaymentRow = async (row) => {
    if (!row?.id || !row?.amount) return;
    const branchName = branches.find((b) => b.id === (row.branchId || selectedBranch))?.name || '';
    const hasExemption = !!parseExemption(row.notes);

    // Zaten aktif ödeme varsa modal'ı tekrar aç (yeni autoCharge başlatma)
    const existing = activePayments[row.id];
    if (existing === 'waiting') {
      setExitResult({
        type: 'exit', plate: row.plateNumber, branchName,
        entryTime: row.entryTime, exitTime: row.exitTime || new Date().toISOString(),
        duration: row.duration, amount: row.amount,
        requiresPayment: true, vehicleLogId: row.id, paymentStatus: 'waiting', hasExemption,
      });
      return;
    }

    // Önce backend'e gönder — kara liste tetiklenirse PaymentModal açma
    try {
      const r = await api.retryPayment(row.id);
      if (r?.blacklistAlert) {
        // BlacklistExitModal socket ile gelecek
        loadRecentLogs();
        return;
      }
    } catch (err) {
      notify.error(err.message || 'Ödeme hatası');
      return;
    }

    // Normal akış — PaymentModal aç
    setExitResult({
      type: 'exit', plate: row.plateNumber, branchName,
      entryTime: row.entryTime, exitTime: row.exitTime || new Date().toISOString(),
      duration: row.duration, amount: row.amount,
      requiresPayment: true, vehicleLogId: row.id, paymentStatus: 'waiting', hasExemption,
    });
    setActivePayments(prev => ({ ...prev, [row.id]: 'waiting' }));
    notify.info('Ödeme başlatıldı — kartı okutun');
  };

  // Plaka notes'undan istisna bilgisini çıkar — sadece etiket (Gazi / Şehit Yakını / Engelli)
  const parseExemption = (notes) => {
    if (!notes) return null;
    const m = /\[İstisna:\s*([^\]]+)\]/i.exec(notes);
    if (!m) return null;
    // "Engelli (120dk ücretsiz) — Operatör: X" → "Engelli"
    return m[1].split(/\s*[(—\-–]/)[0].trim();
  };

  const fmtDateTime = (v) => {
    if (!v) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
    const d = new Date(v);
    const today = new Date();
    const isToday = d.toDateString() === today.toDateString();
    const time = d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    const dateShort = d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' });
    const dateFull = d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: '2-digit' });
    return (
      <div title={d.toLocaleString('tr-TR')} style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15, fontFamily: "'JetBrains Mono',monospace" }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{time}</span>
        {!isToday && (
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
            {compactMode ? dateShort : dateFull}
          </span>
        )}
      </div>
    );
  };

  const [previewImg, setPreviewImg] = useState(null);
  // 3-nokta aksiyon menüsü state — { row, x, y } | null
  const [actionMenu, setActionMenu] = useState(null);
  // Manuel plaka modal state — 'entry' | 'exit' | null
  const [manualModal, setManualModal] = useState(null);
  // Tarih filtre dropdown aç/kapa
  const [dateDropdownOpen, setDateDropdownOpen] = useState(false);
  useEffect(() => {
    if (!dateDropdownOpen) return;
    const close = () => setDateDropdownOpen(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [dateDropdownOpen]);

  // Aboneler modal (read-only, seçili şube)
  const [subscribersModalOpen, setSubscribersModalOpen] = useState(false);
  const [subscribersList, setSubscribersList] = useState([]);
  const [subscribersLoading, setSubscribersLoading] = useState(false);
  const [subscribersView, setSubscribersView] = useState('subscribers'); // 'subscribers' | 'free'
  const [freePlatesList, setFreePlatesList] = useState([]);
  const [freePlatesLoading, setFreePlatesLoading] = useState(false);
  const [freePlateAddOpen, setFreePlateAddOpen] = useState(false);
  const [freePlateEditId, setFreePlateEditId] = useState(null);
  const [freePlateForm, setFreePlateForm] = useState({ plateNumber: '', name: '', reason: '', description: '', isGlobal: false, exemptionTypeId: '' });
  const [freePlateSaving, setFreePlateSaving] = useState(false);
  const [exemptionTypesList, setExemptionTypesList] = useState([]);
  const loadFreePlatesList = useCallback(async () => {
    setFreePlatesLoading(true);
    try {
      const [data, etypes] = await Promise.all([
        api.getFreePlates(),
        exemptionTypesList.length === 0 ? api.getExemptionTypes() : Promise.resolve(exemptionTypesList),
      ]);
      setFreePlatesList(Array.isArray(data) ? data : []);
      if (Array.isArray(etypes)) setExemptionTypesList(etypes);
    } catch (err) {
      notify.error(err.message || 'Ücretsiz plakalar yüklenemedi');
      setFreePlatesList([]);
    } finally {
      setFreePlatesLoading(false);
    }
  }, [exemptionTypesList.length]);
  const openFreePlateEdit = (row) => {
    setFreePlateEditId(row.id);
    setFreePlateAddOpen(true);
    setFreePlateForm({
      plateNumber: row.plateNumber,
      name: row.name || '',
      reason: row.reason || '',
      description: row.description || '',
      isGlobal: !row.branchId,
      exemptionTypeId: row.exemptionTypeId || '',
    });
  };
  const handleFreePlateSave = async () => {
    if (!freePlateForm.plateNumber.trim() || !freePlateForm.name.trim()) {
      notify.error('Plaka ve isim zorunlu');
      return;
    }
    setFreePlateSaving(true);
    try {
      const payload = {
        plateNumber: freePlateForm.plateNumber.toUpperCase().replace(/\s/g, ''),
        name: freePlateForm.name.trim(),
        reason: freePlateForm.reason.trim() || null,
        description: freePlateForm.description.trim() || null,
        branchId: freePlateForm.isGlobal ? null : selectedBranch,
        exemptionTypeId: freePlateForm.exemptionTypeId || null,
        type: 'FREE',
      };
      if (freePlateEditId) {
        await api.updateFreePlate(freePlateEditId, payload);
        notify.success('Ücretsiz plaka güncellendi');
      } else {
        await api.createFreePlate(payload);
        notify.success('Ücretsiz plaka eklendi');
      }
      setFreePlateAddOpen(false);
      setFreePlateEditId(null);
      setFreePlateForm({ plateNumber: '', name: '', reason: '', description: '', isGlobal: false, exemptionTypeId: '' });
      await loadFreePlatesList();
    } catch (err) {
      notify.error(err.message || 'Kayıt başarısız');
    } finally {
      setFreePlateSaving(false);
    }
  };
  const handleFreePlateRemove = async (id, plate) => {
    if (!confirm(`${plate} ücretsiz plakasını silmek istiyor musunuz?`)) return;
    try {
      await api.deleteFreePlate(id);
      notify.success('Ücretsiz plaka silindi');
      await loadFreePlatesList();
    } catch (err) {
      notify.error(err.message || 'Silme hatası');
    }
  };
  const openSubscribersModal = useCallback(async () => {
    if (!selectedBranch) { notify.error('Önce bir şube seçin'); return; }
    setSubscribersModalOpen(true);
    setSubscribersView('subscribers');
    setSubscribersLoading(true);
    try {
      const data = await api.getSubscribers({ branchId: selectedBranch });
      setSubscribersList(Array.isArray(data) ? data : []);
    } catch (err) {
      notify.error(err.message || 'Aboneler yüklenemedi');
      setSubscribersList([]);
    } finally {
      setSubscribersLoading(false);
    }
  }, [selectedBranch]);
  const switchSubscribersView = async (view) => {
    setSubscribersView(view);
    if (view === 'free' && freePlatesList.length === 0) {
      await loadFreePlatesList();
    }
  };

  // Kara liste modal (seçili şube + global)
  const [blacklistModalOpen, setBlacklistModalOpen] = useState(false);
  const [blacklistList, setBlacklistList] = useState([]);
  const [blacklistLoading, setBlacklistLoading] = useState(false);
  const [blacklistAddOpen, setBlacklistAddOpen] = useState(false);
  const [blacklistEditId, setBlacklistEditId] = useState(null);
  const [blacklistForm, setBlacklistForm] = useState({ plateNumber: '', reason: '', notes: '', isGlobal: false });
  const [blacklistSaving, setBlacklistSaving] = useState(false);
  const loadBlacklistList = useCallback(async () => {
    setBlacklistLoading(true);
    try {
      const data = await api.getBlacklist();
      const list = (Array.isArray(data) ? data : []).filter(b => !b.branchId || b.branchId === selectedBranch);
      setBlacklistList(list);
    } catch (err) {
      notify.error(err.message || 'Kara liste yüklenemedi');
      setBlacklistList([]);
    } finally {
      setBlacklistLoading(false);
    }
  }, [selectedBranch]);
  const openBlacklistModal = useCallback(async () => {
    if (!selectedBranch) { notify.error('Önce bir şube seçin'); return; }
    setBlacklistModalOpen(true);
    setBlacklistAddOpen(false);
    setBlacklistEditId(null);
    setBlacklistForm({ plateNumber: '', reason: '', notes: '', isGlobal: false });
    await loadBlacklistList();
  }, [selectedBranch, loadBlacklistList]);
  const openBlacklistEdit = (row) => {
    setBlacklistEditId(row.id);
    setBlacklistAddOpen(true);
    setBlacklistForm({
      plateNumber: row.plateNumber,
      reason: row.reason || '',
      notes: row.notes || '',
      isGlobal: !row.branchId,
    });
  };
  const handleBlacklistSave = async () => {
    if (!blacklistForm.plateNumber.trim() || !blacklistForm.reason.trim()) {
      notify.error('Plaka ve sebep zorunlu');
      return;
    }
    setBlacklistSaving(true);
    try {
      const payload = {
        plateNumber: blacklistForm.plateNumber.toUpperCase().replace(/\s/g, ''),
        reason: blacklistForm.reason.trim(),
        notes: blacklistForm.notes.trim() || null,
        branchId: blacklistForm.isGlobal ? null : selectedBranch,
      };
      if (blacklistEditId) {
        await api.updateBlacklistEntry(blacklistEditId, payload);
        notify.success('Kara liste kaydı güncellendi');
      } else {
        await api.createBlacklistEntry(payload);
        notify.success('Kara listeye eklendi');
      }
      setBlacklistAddOpen(false);
      setBlacklistEditId(null);
      setBlacklistForm({ plateNumber: '', reason: '', notes: '', isGlobal: false });
      await loadBlacklistList();
    } catch (err) {
      notify.error(err.message || 'Kayıt başarısız');
    } finally {
      setBlacklistSaving(false);
    }
  };
  const handleBlacklistRemove = async (id, plate) => {
    if (!confirm(`${plate} plakasını kara listeden çıkarmak istiyor musunuz?`)) return;
    try {
      await api.deleteBlacklistEntry(id);
      notify.success('Kara listeden çıkarıldı');
      await loadBlacklistList();
    } catch (err) {
      notify.error(err.message || 'Silme hatası');
    }
  };
  const openManualModal = useCallback((type) => {
    setManualModal(type);
    if (type === 'entry') {
      setEntryPlate('');
      // Giriş modal'ı açıldığında tarih/saat varsayılanını "şimdi" olarak ayarla
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      setEntryCustomDate(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
      setEntryCustomTimeStr(`${pad(now.getHours())}:${pad(now.getMinutes())}`);
    } else {
      setExitPlate('');
    }
  }, []);
  useEffect(() => {
    if (!actionMenu) return;
    const closeOnClick = () => setActionMenu(null);
    const closeOnEsc = (e) => { if (e.key === 'Escape') setActionMenu(null); };
    document.addEventListener('click', closeOnClick);
    document.addEventListener('keydown', closeOnEsc);
    return () => {
      document.removeEventListener('click', closeOnClick);
      document.removeEventListener('keydown', closeOnEsc);
    };
  }, [actionMenu]);

  // Tek sütunlu fotoğraf hücresi — giriş+çıkış ikon, hover peek ikisini birden yan yana gösterir
  const renderPhotosCell = (row) => {
    const hasEntry = !!row.entryImageUrl;
    const hasExit = !!row.exitImageUrl;
    if (!hasEntry && !hasExit) return <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>—</span>;

    const showPeekFor = (which) => (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const url = which === 'entry' ? row.entryImageUrl : row.exitImageUrl;
      setPeek({ url, kind: which, x: r.right + 8, y: r.top + r.height / 2 });
    };
    const hidePeek = () => setPeek(null);

    if (showThumbs) {
      return (
        <div style={{ display: 'inline-flex', gap: 4, justifyContent: 'center' }}>
          {hasEntry && (
            <div className="anpr-thumb" style={{ width: thumbSize.w, height: thumbSize.h }}
              onMouseEnter={showPeekFor('entry')} onMouseLeave={hidePeek}
              onClick={() => setPreviewImg({ entry: row.entryImageUrl, exit: row.exitImageUrl })} title="Tıkla büyüt — fareyle üstte tut: önizleme">
              <img src={row.entryImageUrl} alt="Giriş" />
            </div>
          )}
          {hasExit && (
            <div className="anpr-thumb" style={{ width: thumbSize.w, height: thumbSize.h }}
              onMouseEnter={showPeekFor('exit')} onMouseLeave={hidePeek}
              onClick={() => setPreviewImg({ entry: row.entryImageUrl, exit: row.exitImageUrl })} title="Tıkla büyüt — fareyle üstte tut: önizleme">
              <img src={row.exitImageUrl} alt="Çıkış" />
            </div>
          )}
        </div>
      );
    }

    return (
      <button
        onClick={() => setPreviewImg({ entry: row.entryImageUrl, exit: row.exitImageUrl })}
        onMouseEnter={showPeekFor(hasExit ? 'exit' : 'entry')}
        onMouseLeave={hidePeek}
        title="Fotoğraflar (tıkla büyüt)"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 8px', background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.3)', color: 'var(--accent-cyan)', borderRadius: 4, cursor: 'pointer', fontSize: 11, fontWeight: 600 }}
      >
        <Camera size={13} />
        <span style={{ fontSize: 10 }}>
          {hasEntry && hasExit ? '2' : '1'}
        </span>
      </button>
    );
  };

  // Solid katman altta (bg-secondary) + üstünde cyan tint — sticky'de şeffaflık olmasın
  const headerCellStyle = {
    background: 'linear-gradient(rgba(14,165,233,0.14), rgba(14,165,233,0.14)), var(--bg-secondary)',
    color: 'var(--accent-cyan)',
    borderBottom: '2px solid var(--accent-cyan)',
  };
  const recentColumns = [
    { key: 'plateNumber', label: 'Plaka',
      headerStyle: headerCellStyle,
      render: (v, row) => (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span
            className={`plate-badge plate-${v === 'OKUNAMADI' ? 'unreadable' : (row.status || '').toLowerCase()}`}
            style={{ cursor: 'pointer' }}
            title={v === 'OKUNAMADI' ? 'Plaka okunamadı — düzenle' : 'Tıkla kopyala'}
            onClick={() => { if (v === 'OKUNAMADI') { handleEditPlate(row); } else { navigator.clipboard.writeText(v); notify.success(`${v} kopyalandı`); } }}
          >{v === 'OKUNAMADI' ? '⚠ OKUNAMADI' : v}</span>
          {row.originalPlateNumber && (
            <span style={{ fontSize: 10, color: 'var(--accent-yellow)', fontStyle: 'italic' }} title={`Kamera okuması: ${row.originalPlateNumber}`}>
              ({row.originalPlateNumber})
            </span>
          )}
        </span>
        {row.status === 'PAYMENT_PENDING' && row.isSubscriber && (
          <span style={{ fontSize: 10, color: 'var(--accent-purple,#a855f7)', fontWeight: 600, padding: '2px 8px', background: 'rgba(168,85,247,0.1)', border: '1px solid rgba(168,85,247,0.25)', borderRadius: 4, width: 'fit-content' }}>
            👤 Abone — ücretsiz
          </span>
        )}
        {row.status === 'PAYMENT_PENDING' && row.payment?.status !== 'COMPLETED' && row.amount > 0 && !row.isSubscriber && activePayments[row.id] === 'completed' && (
          <span style={{ fontSize: 10, color: 'var(--accent-green)', fontWeight: 600 }}>Ödendi ✓</span>
        )}
      </div>
    )},
    { key: 'entryTime', label: 'Giriş',
      headerStyle: headerCellStyle,
      render: (v) => fmtDateTime(v) },
    { key: 'exitTime', label: 'Çıkış',
      headerStyle: headerCellStyle,
      render: (v) => fmtDateTime(v) },
    { key: '_type', label: 'Tip',
      headerStyle: { ...headerCellStyle, textAlign: 'center' },
      style: { textAlign: 'center' },
      render: (_, row) => {
        const exemption = parseExemption(row.notes);
        const isRealSubscriber = !!row.subscriberId;
        const isFreePlate = !!row.freePlate || (row.isSubscriber && !row.subscriberId);
        const isFree = isRealSubscriber || isFreePlate || !!exemption;
        let label = 'ÜCRETLİ';
        let name = '';
        let desc = '';
        if (isRealSubscriber) {
          label = 'ABONE';
          name = row.subscriber?.name || '';
        } else if (isFreePlate) {
          label = 'ÜCRETSİZ';
          name = row.freePlate?.name || '';
          desc = row.freePlate?.description || row.freePlate?.reason || '';
        } else if (exemption) {
          label = 'İSTİSNA';
          name = exemption;
        }
        const tooltip = [label, name, desc].filter(Boolean).join(' — ');
        const bg = isFree ? '#16a34a' : '#dc2626';
        return (
          <div title={tooltip} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, textAlign: 'center' }}>
            <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 8px', borderRadius: 999, color: '#fff', background: bg, letterSpacing: 0.4 }}>
              {label}
            </span>
            {(name || desc) && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.25 }}>
                {name && <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>{name}</span>}
                {desc && <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>{desc}</span>}
              </div>
            )}
          </div>
        );
      } },
    { key: '_photos', label: '📷',
      headerStyle: { ...headerCellStyle, textAlign: 'center' },
      render: (_, row) => renderPhotosCell(row) },
    { key: 'status', label: 'Durum',
      headerStyle: headerCellStyle,
      render: (v, row) => {
      const paymentCompleted = v === 'PAYMENT_PENDING' && row.payment?.status === 'COMPLETED';
      const exemption = parseExemption(row.notes);
      const statusClass = v === 'PARKED' ? 'parked' : (v === 'PAYMENT_PENDING' && !paymentCompleted) ? 'pending' : 'exited';
      const statusStyle = paymentCompleted
        ? { background: 'rgba(239,68,68,0.1)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.2)' }
        : (v === 'PAYMENT_PENDING' ? { background: 'var(--accent-orange)18', color: 'var(--accent-orange)', border: '1px solid var(--accent-orange)33' } : undefined);
      const statusText = v === 'PARKED' ? 'İçeride'
        : paymentCompleted ? 'Bariyer Hatası'
        : v === 'PAYMENT_PENDING' ? 'Ödeme Bekliyor'
        : v === 'EXITING' ? 'Çıkış Yapılıyor' : 'Çıktı';
      return (
        <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 4, alignItems: 'center' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className={`status-badge status-${statusClass}`} style={statusStyle}>
              {statusText}
            </span>
          </span>
          {exemption && (
            <span style={{ fontSize: 10, padding: '2px 6px', background: 'rgba(168,85,247,0.12)', color: '#a855f7', borderRadius: 4, border: '1px solid rgba(168,85,247,0.25)', fontWeight: 600 }} title={row.notes}>
              İstisna: {exemption}
            </span>
          )}
        </div>
      );
    }},
    { key: '_actions', label: '',
      headerStyle: headerCellStyle,
      render: (_, row) => {
      // Satır için kullanılabilir aksiyonları belirle
      const canEdit = row.status === 'PARKED' || row.status === 'PAYMENT_PENDING' || row.plateNumber === 'OKUNAMADI';
      const ps = activePayments[row.id];
      const canPay = row.status === 'PAYMENT_PENDING' && row.payment?.status !== 'COMPLETED' && row.amount > 0 && !row.isSubscriber && ps !== 'completed';
      const canDelete = row.plateNumber === 'OKUNAMADI';
      if (!canEdit && !canPay && !canDelete) return null;
      return (
        <button
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            setActionMenu({ row, x: r.right, y: r.bottom + 4 });
          }}
          title="Aksiyonlar"
          style={{
            padding: '6px 8px',
            background: 'var(--accent-cyan)',
            border: '1px solid var(--accent-cyan)',
            color: '#fff', borderRadius: 6, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 1px 2px rgba(14,165,233,0.3)',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = '#0284c7'; e.currentTarget.style.borderColor = '#0284c7'; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--accent-cyan)'; e.currentTarget.style.borderColor = 'var(--accent-cyan)'; }}
        >
          <MoreVertical size={16} />
        </button>
      );
    }},
  ];


  const entryCam = cameras.find(c => c.type === 'ENTRY' || c.type === 'BOTH');
  const exitCam = cameras.find(c => c.type === 'EXIT' || c.type === 'BOTH');

  const renderBarrierBtns = (camList) => camList.map(cam => {
    const ld = barrierLoading?.cameraId === cam.id;
    return (
      <span key={cam.id} style={{ display: 'inline-flex', gap: 3 }}>
        <button
          className="btn btn-primary"
          onClick={() => handleBarrier(cam, 'open')}
          disabled={ld}
          title={`Bariyer Aç (${cam.name || 'Kamera'})`}
          style={{ padding: '6px 14px', fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5, height: 32 }}
        >
          <DoorOpen size={15} /> {ld && barrierLoading.action === 'open' ? '...' : 'Aç'}
        </button>
      </span>
    );
  });

  // Header slot portal — şube/kapı select'lerini App.jsx header'ına render et
  const [headerSlotEl, setHeaderSlotEl] = useState(() => typeof document !== 'undefined' ? document.getElementById('header-slot') : null);
  useEffect(() => {
    if (!headerSlotEl) {
      const el = document.getElementById('header-slot');
      if (el) setHeaderSlotEl(el);
    }
  }, [headerSlotEl]);
  const headerSelects = (
    <>
      <div style={{ minWidth: 160 }}>
        <SearchableSelect
          value={selectedBranch}
          onChange={(v) => setSelectedBranch(v)}
          options={isOperator
            ? branches.map((b) => ({ value: b.id, label: b.name }))
            : [{ value: '', label: 'Şube Seçin' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
          placeholder="Şube Seçin"
          searchPlaceholder="Şube ara..."
          disabled={isOperator}
          className="form-select ss-compact"
        />
      </div>
      {gates.length > 0 && (
        <div style={{ minWidth: 140 }}>
          <SearchableSelect
            value={selectedGate}
            onChange={(v) => setSelectedGate(v)}
            options={[{ value: '', label: 'Tüm Kapılar' }, ...gates.map((g) => ({ value: g.id, label: g.name }))]}
            placeholder="Tüm Kapılar"
            searchPlaceholder="Kapı ara..."
            disabled={hasGateAssignment}
            className="form-select ss-compact"
          />
        </div>
      )}
    </>
  );

  return (
    <div className="anpr-fullscreen">
      {headerSlotEl && createPortal(headerSelects, headerSlotEl)}

      {!selectedBranch && (
        <div className="alert" style={{ background: 'rgba(234,179,8,0.1)', border: '1px solid rgba(234,179,8,0.2)', color: 'var(--accent-yellow)', textAlign: 'center', margin: 12 }}>
          Önce bir şube seçin
        </div>
      )}

      {/* ===== ANA İÇERİK: Geniş ekranda yatay (tablo sol + kameralar sağ), dar ekranda dikey ===== */}
      <div style={{ display: 'flex', flexDirection: horizontalLayout ? 'row-reverse' : 'column', flex: 1, overflow: 'hidden', gap: 0, minHeight: 0 }}>

        {/* KAMERALAR — Dikey modda üstte grid (yan yana), yatay modda sağda sütun (dikey stack) */}
        {!cameraHidden && (
        <div style={{
          display: horizontalLayout ? 'flex' : 'grid',
          flexDirection: horizontalLayout ? 'column' : undefined,
          gridTemplateColumns: horizontalLayout ? undefined : 'repeat(auto-fit, minmax(400px, 1fr))',
          gap: 6,
          padding: '2px',
          width: horizontalLayout ? cameraColWidth : undefined,
          flexShrink: 0,
          overflowY: horizontalLayout ? 'auto' : undefined,
        }}>

          {/* GİRİŞ Kamerası (üstte) */}
          <div style={{ background: 'var(--bg-card)', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', flexShrink: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: 'rgba(34,197,94,0.22)', borderBottom: '2px solid var(--accent-green)', gap: 6 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-green)', display: 'flex', alignItems: 'center', gap: 4 }}><LogIn size={12} /> GİRİŞ</span>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                {showManualEntry && (
                  <button
                    className="btn btn-primary"
                    onClick={() => openManualModal('entry')}
                    disabled={!selectedBranch}
                    title="Manuel plaka ile giriş yap"
                    style={{ padding: '6px 14px', fontSize: 13, fontWeight: 700, background: 'var(--accent-green)', borderColor: 'var(--accent-green)', display: 'inline-flex', alignItems: 'center', gap: 5, height: 32 }}
                  >
                    <Plus size={15} /> Manuel Giriş
                  </button>
                )}
                {renderBarrierBtns(cameras.filter(c => c.type === 'ENTRY' || c.type === 'BOTH'))}
              </div>
            </div>
            {entryCam && <CameraFeed cameraId={entryCam.id} label={entryCam.name} style={{ height: camHeight, borderRadius: 0 }} refreshInterval={2000} />}
          </div>

          {/* ÇIKIŞ Kamerası (altta) */}
          <div style={{ background: 'var(--bg-card)', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', flexShrink: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: 'rgba(239,68,68,0.22)', borderBottom: '2px solid var(--accent-red)', gap: 6 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-red)', display: 'flex', alignItems: 'center', gap: 4 }}><LogOut size={12} /> ÇIKIŞ</span>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                {showManualExit && (
                  <button
                    className="btn btn-primary"
                    onClick={() => openManualModal('exit')}
                    disabled={!selectedBranch}
                    title="Manuel plaka ile çıkış yap"
                    style={{ padding: '6px 14px', fontSize: 13, fontWeight: 700, background: 'var(--accent-red)', borderColor: 'var(--accent-red)', display: 'inline-flex', alignItems: 'center', gap: 5, height: 32 }}
                  >
                    <Plus size={15} /> Manuel Çıkış
                  </button>
                )}
                {renderBarrierBtns(cameras.filter(c => c.type === 'EXIT' || c.type === 'BOTH'))}
              </div>
            </div>
            {exitCam && <CameraFeed cameraId={exitCam.id} label={exitCam.name} style={{ height: camHeight, borderRadius: 0 }} refreshInterval={2000} />}
          </div>

          {/* Kamera kolonu alt toolbar — utility butonlar + doluluk + validatör durumu */}
          <div style={{ display: 'flex', gap: 4, padding: '4px 2px', flexWrap: 'wrap', flexShrink: 0, alignItems: 'center' }}>
            {/* Doluluk badge */}
            {selectedBranch && occupancy.capacity > 0 && (() => {
              const pct = Math.min(100, Math.round((occupancy.occupied / occupancy.capacity) * 100));
              const available = Math.max(0, occupancy.capacity - occupancy.occupied);
              const color = pct >= 90 ? 'var(--accent-red)' : pct >= 70 ? 'var(--accent-orange)' : 'var(--accent-green)';
              return (
                <div title={`Doluluk: ${occupancy.occupied}/${occupancy.capacity} — Boş: ${available}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 8px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 4, fontSize: 10, height: 26 }}>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>🅿️</span>
                  <span style={{ color, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace" }}>{occupancy.occupied}/{occupancy.capacity}</span>
                  <span style={{ color: 'var(--text-muted)' }}>• {available} boş</span>
                </div>
              );
            })()}
            <button
              onClick={async () => {
                if (!confirm('Tüm aktif ödemeler iptal edilecek (validatör temizlenecek). Devam?')) return;
                try {
                  const result = await api.cancelAllAutoCharges(selectedBranch);
                  notify.success(`${result.cancelled} aktif ödeme iptal edildi`);
                  setActivePayments({});
                  setExitResult(null);
                } catch (err) {
                  notify.error(err.message || 'Hata');
                }
              }}
              title="TEST: Validatördeki aktif tüm ödemeleri iptal eder"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, fontWeight: 700, color: 'var(--accent-red)', background: 'rgba(239,68,68,0.1)', border: '1px solid var(--accent-red)', borderRadius: 4, padding: '3px 8px', cursor: 'pointer', fontFamily: 'inherit', height: 26 }}
            >
              🛑 Validatörü Temizle
            </button>
            <button
              onClick={toggleShowThumbs}
              title={showThumbs ? 'Fotoğraflar küçük önizleme olarak' : 'Fotoğraflar ikon + hover peek'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10, color: showThumbs ? 'var(--accent-cyan)' : 'var(--text-muted)', background: 'none', border: '1px solid currentColor', borderRadius: 4, padding: '3px 8px', cursor: 'pointer', fontFamily: 'inherit', height: 26 }}
            >
              <ImageIcon size={11} /> {showThumbs ? 'Thumb' : 'İkon'}
            </button>
            {/* Validatör durumu */}
            <button
              onClick={() => bridge.reconnect?.()}
              title={bridge.connected ? 'Validatör bağlı — tıkla yeniden bağlan' : 'Bağlantı yok — tıkla tekrar dene'}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: bridge.connected ? 'var(--accent-green)' : 'var(--accent-red)', background: 'none', border: '1px solid currentColor', borderRadius: 4, padding: '3px 8px', cursor: 'pointer', fontFamily: 'inherit', height: 26 }}
            >
              {bridge.connected ? <Wifi size={11} /> : <WifiOff size={11} />}
              <span>{bridge.connected ? 'Validatör ✓' : 'Bağlantı yok'}</span>
            </button>
            {/* Tam ekran */}
            <button
              onClick={toggleFullscreen}
              title={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5,
                fontSize: 11, fontWeight: 700,
                color: '#fff',
                background: 'var(--accent-blue,#3b82f6)',
                border: '1px solid var(--accent-blue,#3b82f6)',
                borderRadius: 4,
                padding: '3px 10px',
                cursor: 'pointer',
                height: 26,
                marginLeft: 'auto',
                boxShadow: '0 1px 3px rgba(59,130,246,0.35)',
              }}
            >
              {isFullscreen ? <Minimize size={14} strokeWidth={2.5} /> : <Maximize size={14} strokeWidth={2.5} />}
              {isFullscreen ? 'Çık' : 'Tam Ekran'}
            </button>
          </div>
        </div>
        )}

        {/* ALT/SOL: Son kayıtlar tablosu */}
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', margin: '2px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-card)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', borderBottom: '1px solid var(--border)', gap: 6, flexWrap: 'wrap' }}>
            {/* Tarih filtresi — tek dropdown */}
            {(() => {
              const dateOptions = [
                { v: 'today', label: 'Bugün', icon: Calendar, color: 'var(--accent-cyan)' },
                { v: 'yesterday', label: 'Dün', icon: Clock, color: 'var(--accent-purple,#a855f7)' },
                { v: '48h', label: 'Son 48 Saat', icon: CalendarRange, color: 'var(--accent-blue,#3b82f6)' },
              ];
              const current = dateOptions.find(d => d.v === dateFilter) || dateOptions[0];
              const CurrentIcon = current.icon;
              return (
                <div style={{ position: 'relative', paddingRight: 10, borderRight: '1px solid var(--border)' }}>
                  <button
                    onClick={(e) => { e.stopPropagation(); setDateDropdownOpen(p => !p); }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '3px 10px', fontSize: 12, fontWeight: 700,
                      border: `1px solid ${current.color}`,
                      background: 'transparent',
                      color: current.color,
                      borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit',
                      height: 28,
                    }}
                  >
                    <CurrentIcon size={13} /> {current.label}
                    <span style={{ fontSize: 10, opacity: 0.7 }}>▾</span>
                  </button>
                  {dateDropdownOpen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 100,
                        background: 'var(--bg-card)', border: '1px solid var(--border)',
                        borderRadius: 6, overflow: 'hidden', minWidth: 180,
                        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
                      }}
                    >
                      {dateOptions.map(d => {
                        const active = dateFilter === d.v;
                        const Icon = d.icon;
                        return (
                          <button
                            key={d.v}
                            onClick={() => { setDateFilter(d.v); setDateDropdownOpen(false); }}
                            style={{
                              display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                              padding: '10px 12px', fontSize: 12, fontWeight: 600,
                              background: active ? `rgba(${d.v === 'today' ? '14,165,233' : d.v === 'yesterday' ? '168,85,247' : '59,130,246'},0.12)` : 'transparent',
                              color: active ? d.color : 'var(--text)',
                              border: 'none', cursor: 'pointer', textAlign: 'left',
                              fontFamily: 'inherit',
                            }}
                            onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = 'var(--bg-secondary)'; }}
                            onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = 'transparent'; }}
                          >
                            <span style={{
                              width: 12, height: 12, borderRadius: '50%',
                              border: `2px solid ${active ? d.color : 'var(--border)'}`,
                              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                            }}>
                              {active && <span style={{ width: 5, height: 5, borderRadius: '50%', background: d.color }} />}
                            </span>
                            <Icon size={13} color={active ? d.color : 'var(--text-muted)'} />
                            {d.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
            {/* Durum filtresi — radio grubu */}
            <div role="radiogroup" aria-label="Durum filtresi" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              {[
                { v: 'ALL', label: 'Tümü', icon: List, color: 'var(--text-secondary)' },
                { v: 'PARKED', label: 'İçeride', icon: Car, color: 'var(--accent-green)' },
                { v: 'EXITED', label: 'Çıkanlar', icon: LogOut, color: 'var(--accent-red)' },
                { v: 'PAYMENT_PENDING', label: 'Ödeme Bekliyor', icon: CreditCard, color: 'var(--accent-orange)' },
                { v: 'UNREADABLE', label: 'Okunamadı', icon: AlertTriangle, color: 'var(--accent-red)' },
              ].map(f => {
                const active = statusFilter === f.v;
                const Icon = f.icon;
                const count = f.v === 'ALL'
                  ? null
                  : f.v === 'UNREADABLE'
                    ? recentLogs.filter(l => l.plateNumber === 'OKUNAMADI').length
                    : recentLogs.filter(l => f.v === 'EXITED' ? l.status === 'EXITED' : l.status === f.v).length;
                return (
                  <label
                    key={f.v}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: active ? f.color : 'var(--text-secondary)', userSelect: 'none' }}
                  >
                    <input
                      type="radio"
                      name="status-filter"
                      value={f.v}
                      checked={active}
                      onChange={() => setStatusFilter(f.v)}
                      style={{ display: 'none' }}
                    />
                    <span style={{
                      width: 14, height: 14, borderRadius: '50%',
                      border: `2px solid ${active ? f.color : 'var(--border)'}`,
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      background: 'transparent', transition: 'border-color 120ms',
                      flexShrink: 0,
                    }}>
                      {active && <span style={{ width: 6, height: 6, borderRadius: '50%', background: f.color }} />}
                    </span>
                    <Icon size={13} />
                    {f.label}
                    {count !== null && count > 0 && (
                      <span style={{
                        padding: '0 6px',
                        fontSize: 10,
                        fontWeight: 800,
                        background: active ? f.color : 'var(--bg-secondary)',
                        color: active ? '#fff' : 'var(--text-muted)',
                        border: active ? 'none' : '1px solid var(--border)',
                        borderRadius: 10,
                        minWidth: 18,
                        textAlign: 'center',
                        lineHeight: '15px',
                      }}>
                        {count}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            <button
              onClick={openSubscribersModal}
              disabled={!selectedBranch}
              title="Şubenin abonelerini listele (salt okunur)"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5,
                padding: '3px 10px', fontSize: 12, fontWeight: 700,
                border: '1px solid var(--accent-blue,#3b82f6)',
                background: 'var(--accent-blue,#3b82f6)',
                color: '#fff',
                borderRadius: 6, cursor: selectedBranch ? 'pointer' : 'not-allowed',
                opacity: selectedBranch ? 1 : 0.5,
                fontFamily: 'inherit',
                marginLeft: 'auto',
                height: 28,
              }}
            >
              <Users size={13} /> Aboneler
            </button>
            <button
              onClick={openBlacklistModal}
              disabled={!selectedBranch}
              title="Şubenin kara listesini göster"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5,
                padding: '3px 10px', fontSize: 12, fontWeight: 700,
                border: '1px solid var(--accent-red)',
                background: 'var(--accent-red)',
                color: '#fff',
                borderRadius: 6, cursor: selectedBranch ? 'pointer' : 'not-allowed',
                opacity: selectedBranch ? 1 : 0.5,
                fontFamily: 'inherit',
                height: 28,
              }}
            >
              <Ban size={13} /> Kara Liste
            </button>
            <button className="btn btn-sm btn-outline" onClick={loadRecentLogs} style={{ padding: '2px 8px', fontSize: 10 }}>
              <RefreshCw size={10} /> Yenile
            </button>
          </div>
          <div className="anpr-list-wrap" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <DataTable
              columns={recentColumns}
              data={(statusFilter === 'ALL' ? recentLogs : statusFilter === 'UNREADABLE' ? recentLogs.filter(l => l.plateNumber === 'OKUNAMADI') : recentLogs.filter(l => l.status === statusFilter))
                .slice()
                .sort((a, b) => {
                  const ta = new Date(a.exitTime || a.entryTime).getTime();
                  const tb = new Date(b.exitTime || b.entryTime).getTime();
                  return tb - ta;
                })}
              loading={false}
              searchPlaceholder="Plaka ara..."
              emptyMessage="Kayıt yok"
            />
          </div>
        </div>
      </div>

      {/* Modallar */}
      {editModal && (
        <div className="modal-overlay" onClick={() => setEditModal(null)} style={{ zIndex: 200 }}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3><Edit3 size={16} style={{ marginRight: 6 }} />Plaka Düzenle</h3>
              <button className="modal-close" onClick={() => setEditModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              {editModal.entryImageUrl && (
                <ZoomBox url={editModal.entryImageUrl} label="Giriş Fotoğrafı — fare ile yakınlaştır" />
              )}
              {!editModal.entryImageUrl && (
                <div style={{ marginBottom: 12, padding: 20, background: 'var(--bg-secondary)', borderRadius: 8, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                  Giriş fotoğrafı mevcut değil
                </div>
              )}
              <div className="form-group">
                <label>Mevcut Plaka</label>
                <div className="plate-badge" style={{ display: 'inline-block', marginBottom: 8, fontSize: 16, padding: '6px 14px 6px 32px' }}>{editModal.plateNumber}</div>
              </div>
              <div className="form-group">
                <label>Yeni Plaka</label>
                <input
                  className="form-input"
                  placeholder="Fotoğraftaki plakayı yazın"
                  value={editPlateValue}
                  onChange={(e) => setEditPlateValue(formatPlate(e.target.value))}
                  maxLength={11}
                  autoFocus
                  onKeyDown={(e) => e.key === 'Enter' && handleEditPlateSubmit()}
                  style={{ fontSize: 16, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace", letterSpacing: 2, textAlign: 'center', padding: '8px' }}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setEditModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleEditPlateSubmit}>Kaydet</button>
            </div>
          </div>
        </div>
      )}

      {/* Geriye Dönük Çıkış Modal (giriş kaydı yok) */}
      {retroactiveModalOpen && (
        <RetroactiveExitModal
          branchId={selectedBranch}
          initialPlate={exitPlate}
          onClose={() => setRetroactiveModalOpen(false)}
          onDone={(result) => {
            const plate = (exitPlate || '').toUpperCase().replace(/\s/g, '').trim();
            setRetroactiveModalOpen(false);
            setExitPlate('');
            setExitResult({
              type: 'exit',
              plate,
              branchName: branches.find((b) => b.id === selectedBranch)?.name || '',
              exitTime: new Date().toISOString(),
              duration: result?.durationMinutes,
              amount: result?.amount ?? 0,
              requiresPayment: !!result?.requiresPayment,
              vehicleLogId: result?.vehicleLogId,
              paymentStatus: result?.requiresPayment ? 'waiting' : null,
            });
            if (result?.requiresPayment && result?.amount > 0 && result?.vehicleLogId) {
              startBridgePayment(result.vehicleLogId, result.amount, plate);
            }
            loadRecentLogs();
          }}
        />
      )}

      {/* İstisnalı Çıkış Modal (Gazi / Şehit Yakını) — hem manuel çıkış hem autoCharge sırasında */}
      {exitExemptionTarget && (
        <ExitExemptionModal
          vehicle={exitExemptionTarget}
          onClose={async () => {
            setExitExemptionTarget(null);
            // Modal iptal edildi — autoCharge devam etsin (yeni başlat)
            if (exitResult?.vehicleLogId && exitResult?.requiresPayment && exitResult?.amount > 0) {
              try { await api.retryPayment(exitResult.vehicleLogId); } catch (_) {}
            }
          }}
          onSubmit={async ({ exemptionType, exemptionNote }) => {
            // autoCharge aktifken istisna → applyExemption, değilse → vehicleExit
            if (exitResult?.requiresPayment) {
              return await api.applyExemption(exitExemptionTarget.id, exemptionType, exemptionNote);
            }
            return await api.vehicleExit({
              vehicleLogId: exitExemptionTarget.id,
              exemptionType,
              exemptionNote,
            });
          }}
          onDone={(result) => {
            setExitExemptionTarget(null);
            setExitPlate('');
            // Kara liste tetiklendi — PaymentModal acma, BlacklistExitModal socket ile gelecek
            if (result?.blacklistAlert) {
              loadRecentLogs();
              return;
            }
            if (result?.status === 'EXITED' || result?.amount === 0) {
              setExitResult({
                type: 'exit',
                plate: exitExemptionTarget.plateNumber,
                branchName: branches.find((b) => b.id === selectedBranch)?.name || '',
                entryTime: exitExemptionTarget.entryTime,
                exitTime: new Date().toISOString(),
                duration: result?.durationMinutes,
                amount: 0,
                requiresPayment: false,
                vehicleLogId: exitExemptionTarget.id,
                paymentStatus: null,
              });
              notify.success('İstisna uygulandı — ücretsiz çıkış');
            } else {
              setExitResult({
                type: 'exit',
                plate: exitExemptionTarget.plateNumber,
                branchName: branches.find((b) => b.id === selectedBranch)?.name || '',
                entryTime: exitExemptionTarget.entryTime,
                exitTime: new Date().toISOString(),
                duration: result?.durationMinutes,
                amount: result?.amount ?? 0,
                requiresPayment: true,
                vehicleLogId: exitExemptionTarget.id,
                paymentStatus: 'waiting',
              });
              notify.info(`İstisna uygulandı — yeni tutar ₺${result?.amount}`);
            }
            loadRecentLogs();
          }}
        />
      )}

      {/* Ödeme Modal — merkezi komponent */}
      <PaymentModal
        exitResult={exitResult}
        paymentElapsed={paymentElapsed}
        onClose={() => setExitResult(null)}
        onRetry={async () => {
          const vid = exitResult?.vehicleLogId;
          if (!vid) return;
          // Sayaç sıfırla — yeni 7sn debit için taze başlangıç
          delete paymentStartsRef.current[vid];
          setPaymentElapsed(0);
          setExitResult((prev) => prev ? { ...prev, paymentStatus: 'waiting', paymentError: null } : prev);
          setActivePayments(prev => ({ ...prev, [vid]: 'waiting' }));
          try {
            await api.retryPayment(vid);
            notify.info('Ödeme tekrar gönderildi — kartı okutun');
          } catch (err) {
            setExitResult((prev) => prev ? { ...prev, paymentStatus: 'failed', paymentError: err.message } : prev);
            setActivePayments(prev => ({ ...prev, [vid]: 'failed' }));
            notify.error(err.message || 'Ödeme gönderilemedi');
          }
        }}
        onIntervene={async () => {
          try { await api.pauseAutoCharge(exitResult.vehicleLogId); } catch (_) {}
          setExitExemptionTarget({ id: exitResult.vehicleLogId, plateNumber: exitResult.plate, entryTime: exitResult.entryTime, amount: exitResult.amount });
        }}
        formatDuration={formatDuration}
      />

      {/* Retrying/Retry timer durumu (ANPR özel) */}
      {exitResult?.paymentStatus === 'retrying' && (
        <div className="modal-overlay" style={{ zIndex: 100 }}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 360 }}>
            <div className="modal-header"><h3>Yeniden Deneniyor</h3></div>
            <div className="modal-body" style={{ textAlign: 'center', padding: 20 }}>
              <div style={{ color: 'var(--accent-yellow)', fontSize: 14, fontWeight: 600, marginBottom: 8 }}>
                Tekrar deneniyor... {Math.floor((exitResult.retryRemaining || 0) / 60)}:{String((exitResult.retryRemaining || 0) % 60).padStart(2, '0')}
              </div>
              <button className="btn btn-outline" onClick={clearPaymentRetry}>Durdur</button>
            </div>
          </div>
        </div>
      )}

      {/* Aboneler Modal — salt okunur DataTable */}
      {subscribersModalOpen && (
        <div className="modal-overlay" onClick={() => setSubscribersModalOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-card)', borderRadius: 12, width: '92vw', maxWidth: 1100, height: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--border)', boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--bg-secondary)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Users size={18} color="var(--text)" />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>
                  {subscribersView === 'subscribers' ? 'Aboneler' : 'Ücretsiz Plakalar'} — {branches.find(b => b.id === selectedBranch)?.name || '-'}
                </h3>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', padding: '2px 8px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 10 }}>
                  {subscribersView === 'subscribers' ? subscribersList.length : freePlatesList.length} kayıt
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <div style={{ display: 'inline-flex', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
                  <button
                    onClick={() => switchSubscribersView('subscribers')}
                    style={{
                      padding: '6px 12px', fontSize: 11, fontWeight: 700,
                      background: subscribersView === 'subscribers' ? 'var(--accent-blue,#3b82f6)' : 'transparent',
                      color: subscribersView === 'subscribers' ? '#fff' : 'var(--text-secondary)',
                      border: 'none', cursor: 'pointer',
                    }}
                  >
                    Aboneler
                  </button>
                  <button
                    onClick={() => switchSubscribersView('free')}
                    style={{
                      padding: '6px 12px', fontSize: 11, fontWeight: 700,
                      background: subscribersView === 'free' ? 'var(--accent-green)' : 'transparent',
                      color: subscribersView === 'free' ? '#fff' : 'var(--text-secondary)',
                      border: 'none', cursor: 'pointer', borderLeft: '1px solid var(--border)',
                    }}
                  >
                    Ücretsizleri Göster
                  </button>
                </div>
                {subscribersView === 'free' && !freePlateAddOpen && (
                  <button
                    onClick={() => { setFreePlateEditId(null); setFreePlateForm({ plateNumber: '', name: '', reason: '', description: '', isGlobal: false, exemptionTypeId: '' }); setFreePlateAddOpen(true); }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 5,
                      padding: '6px 12px', fontSize: 12, fontWeight: 700,
                      background: 'var(--accent-green)', color: '#fff',
                      border: 'none', borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    <Plus size={14} /> Yeni Ücretsiz
                  </button>
                )}
                <button onClick={() => setSubscribersModalOpen(false)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4, display: 'flex' }}>
                  <X size={18} />
                </button>
              </div>
            </div>
            {subscribersView === 'free' && freePlateAddOpen && (
              <div style={{ padding: '12px 16px', background: 'rgba(34,197,94,0.06)', borderBottom: '1px solid rgba(34,197,94,0.25)' }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div style={{ flex: '0 0 140px' }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>PLAKA *</label>
                    <input
                      className="form-input"
                      placeholder="25 ABC 123"
                      value={freePlateForm.plateNumber}
                      onChange={(e) => setFreePlateForm({ ...freePlateForm, plateNumber: formatPlate(e.target.value) })}
                      maxLength={11}
                      style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700 }}
                    />
                  </div>
                  <div style={{ flex: '1 1 180px', minWidth: 160 }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>İSİM *</label>
                    <input
                      className="form-input"
                      placeholder="Personel adı / açıklama"
                      value={freePlateForm.name}
                      onChange={(e) => setFreePlateForm({ ...freePlateForm, name: e.target.value })}
                    />
                  </div>
                  <div style={{ flex: '1 1 160px', minWidth: 140 }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>SEBEP</label>
                    <select
                      className="form-input"
                      value={freePlateForm.reason}
                      onChange={(e) => setFreePlateForm({ ...freePlateForm, reason: e.target.value })}
                    >
                      <option value="">Seçin</option>
                      <option value="Personel">Personel</option>
                      <option value="VIP">VIP</option>
                      <option value="Resmi Araç">Resmi Araç</option>
                      <option value="Yönetim">Yönetim</option>
                      <option value="Diğer">Diğer</option>
                    </select>
                  </div>
                  <div style={{ flex: '1 1 180px', minWidth: 160 }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>İSTİSNA TİPİ</label>
                    <select
                      className="form-input"
                      value={freePlateForm.exemptionTypeId}
                      onChange={(e) => setFreePlateForm({ ...freePlateForm, exemptionTypeId: e.target.value })}
                    >
                      <option value="">Tam Muafiyet</option>
                      {exemptionTypesList.map(et => (
                        <option key={et.id} value={et.id}>{et.label} ({et.freeMinutes}dk)</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'flex-end' }}>
                  <div style={{ flex: '1 1 200px' }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>AÇIKLAMA</label>
                    <input
                      className="form-input"
                      placeholder="Firma / kurum / grup adı (opsiyonel)"
                      value={freePlateForm.description}
                      onChange={(e) => setFreePlateForm({ ...freePlateForm, description: e.target.value })}
                    />
                  </div>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', cursor: 'pointer', height: 36 }}>
                    <input type="checkbox" checked={freePlateForm.isGlobal} onChange={(e) => setFreePlateForm({ ...freePlateForm, isGlobal: e.target.checked })} />
                    Global (tüm şubeler)
                  </label>
                  <button
                    onClick={handleFreePlateSave}
                    disabled={freePlateSaving}
                    style={{
                      padding: '8px 16px', fontSize: 12, fontWeight: 700,
                      background: 'var(--accent-green)', color: '#fff',
                      border: 'none', borderRadius: 6, cursor: freePlateSaving ? 'not-allowed' : 'pointer',
                      opacity: freePlateSaving ? 0.6 : 1, height: 36,
                    }}
                  >
                    {freePlateSaving ? 'Kaydediliyor...' : (freePlateEditId ? 'Güncelle' : 'Ekle')}
                  </button>
                  <button
                    onClick={() => { setFreePlateAddOpen(false); setFreePlateEditId(null); setFreePlateForm({ plateNumber: '', name: '', reason: '', description: '', isGlobal: false, exemptionTypeId: '' }); }}
                    disabled={freePlateSaving}
                    style={{
                      padding: '8px 12px', fontSize: 12, fontWeight: 600,
                      background: 'transparent', color: 'var(--text-secondary)',
                      border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer', height: 36,
                    }}
                  >
                    İptal
                  </button>
                </div>
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0, padding: 12 }}>
              {subscribersView === 'free' ? (
                <DataTable
                  columns={[
                    { key: 'plateNumber', label: 'Plaka', render: (v) => (
                      <span className="plate-badge" style={{ fontSize: 13, background: 'rgba(34,197,94,0.12)', color: 'var(--accent-green)', border: '1px solid var(--accent-green)' }}>{v}</span>
                    )},
                    { key: 'name', label: 'İsim / Açıklama' },
                    { key: 'reason', label: 'Sebep', render: (v) => v || '—', style: { color: 'var(--text-secondary)' } },
                    { key: 'description', label: 'Açıklama', render: (v) => v || '—', style: { color: 'var(--text-secondary)', fontSize: 12 } },
                    { key: '_exemption', label: 'İstisna Tipi', render: (_, row) => {
                      if (!row.exemptionTypeId) return <span style={{ color: 'var(--accent-green)', fontWeight: 600, fontSize: 11 }}>Tam Muafiyet</span>;
                      const et = row.exemptionType;
                      return et ? <span style={{ color: 'var(--accent-yellow)', fontWeight: 600, fontSize: 11 }}>{et.label} ({et.freeMinutes}dk)</span> : '—';
                    }},
                    { key: '_scope', label: 'Kapsam', render: (_, row) => row.branch?.name
                      ? <span style={{ color: 'var(--accent-yellow)', fontWeight: 500 }}>{row.branch.name}</span>
                      : <span style={{ fontSize: 10, fontWeight: 700, color: '#fff', background: 'var(--accent-cyan)', padding: '3px 8px', borderRadius: 4 }}>GLOBAL</span> },
                    { key: 'isActive', label: 'Durum', render: (v) => (
                      <span style={{ padding: '3px 10px', borderRadius: 10, fontSize: 11, fontWeight: 700, color: v ? 'var(--accent-green)' : 'var(--text-muted)', background: 'transparent', border: `1px solid ${v ? 'var(--accent-green)' : 'var(--text-muted)'}` }}>
                        {v ? 'Aktif' : 'Pasif'}
                      </span>
                    )},
                    { key: '_actions', label: 'İşlem', render: (_, row) => (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          onClick={() => openFreePlateEdit(row)}
                          title="Düzenle"
                          style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, background: 'transparent', color: 'var(--accent-cyan)', border: '1px solid var(--accent-cyan)', borderRadius: 4, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          <Edit3 size={11} /> Düzenle
                        </button>
                        <button
                          onClick={() => handleFreePlateRemove(row.id, row.plateNumber)}
                          title="Sil"
                          style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, background: 'transparent', color: 'var(--accent-red)', border: '1px solid var(--accent-red)', borderRadius: 4, cursor: 'pointer' }}
                        >
                          Sil
                        </button>
                      </div>
                    )},
                  ]}
                  data={[...freePlatesList].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())}
                  rowStyle={() => ({ background: 'rgba(34,197,94,0.04)' })}
                  loading={freePlatesLoading}
                  searchPlaceholder="Plaka veya isim ara..."
                  emptyMessage="Ücretsiz plaka kaydı yok"
                  defaultPageSize={20}
                />
              ) : (
              <DataTable
                columns={[
                  { key: 'plateNumber', label: 'Plaka', render: (v) => (
                    <span className="plate-badge" style={{ fontSize: 13 }}>{v}</span>
                  )},
                  { key: 'name', label: 'Ad Soyad' },
                  { key: 'phone', label: 'Telefon', render: (v) => v || '—' },
                  { key: '_tariff', label: 'Tarife', render: (_, row) => row.tariff?.name || '—' },
                  { key: '_price', label: 'Tutar', render: (_, row) => row.tariff?.price ? `₺${Number(row.tariff.price).toFixed(2)}` : '—',
                    style: { fontFamily: "'JetBrains Mono',monospace", fontWeight: 700 } },
                  { key: 'startDate', label: 'Başlangıç', render: (v) => v ? new Date(v).toLocaleDateString('tr-TR') : '—',
                    style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 } },
                  { key: 'endDate', label: 'Bitiş', render: (v) => {
                    if (!v) return '—';
                    const d = new Date(v);
                    const expired = d.getTime() < Date.now();
                    return <span style={{ color: expired ? 'var(--accent-red)' : 'var(--text)', fontFamily: "'JetBrains Mono',monospace", fontSize: 12, fontWeight: expired ? 700 : 400 }}>{d.toLocaleDateString('tr-TR')}</span>;
                  }},
                  { key: '_daysLeft', label: 'Kalan', render: (_, row) => {
                    if (!row.endDate) return '—';
                    const days = Math.ceil((new Date(row.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                    let color, label;
                    if (days < 0) { color = 'var(--accent-red)'; label = `${Math.abs(days)} gün geçti`; }
                    else if (days === 0) { color = 'var(--accent-red)'; label = 'Bugün'; }
                    else if (days <= 7) { color = 'var(--accent-orange)'; label = `${days} gün`; }
                    else if (days <= 30) { color = 'var(--accent-yellow,#eab308)'; label = `${days} gün`; }
                    else { color = 'var(--accent-green)'; label = `${days} gün`; }
                    return <span style={{ color, fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 12 }}>{label}</span>;
                  }, style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 } },
                  { key: 'status', label: 'Durum', render: (v) => {
                    const map = {
                      ACTIVE: { label: 'Aktif', color: 'var(--accent-green)' },
                      PENDING: { label: 'Bekliyor', color: 'var(--accent-orange)' },
                      APPROVED: { label: 'Onay. Ödeme Bekliyor', color: 'var(--accent-blue,#3b82f6)' },
                      EXPIRED: { label: 'Süresi Dolmuş', color: 'var(--accent-red)' },
                      CANCELLED: { label: 'İptal', color: 'var(--text-muted)' },
                    };
                    const m = map[v] || { label: v, color: 'var(--text-muted)' };
                    return (
                      <span style={{ padding: '3px 10px', borderRadius: 10, fontSize: 11, fontWeight: 700, color: m.color, background: 'transparent', border: `1px solid ${m.color}` }}>
                        {m.label}
                      </span>
                    );
                  }},
                ]}
                data={[...subscribersList].sort((a, b) => {
                  // Bitişi yakın olanlar önce (süresi dolmuşlar EN ÜSTTE)
                  const aTime = a.endDate ? new Date(a.endDate).getTime() : Infinity;
                  const bTime = b.endDate ? new Date(b.endDate).getTime() : Infinity;
                  return aTime - bTime;
                })}
                rowStyle={(row) => {
                  if (!row.endDate) return undefined;
                  const days = Math.ceil((new Date(row.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                  if (days < 0) return { background: 'rgba(239,68,68,0.10)' };        // süresi dolmuş
                  if (days <= 7) return { background: 'rgba(234,88,12,0.08)' };       // kritik: 7 gün ve altı
                  if (days <= 30) return { background: 'rgba(234,179,8,0.06)' };       // uyarı: 8-30 gün
                  return undefined;                                                    // 30+ gün: renksiz
                }}
                loading={subscribersLoading}
                searchPlaceholder="Plaka, ad, telefon ara..."
                emptyMessage="Bu şubede abone bulunmuyor"
                defaultPageSize={20}
              />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Kara Liste Modal — şube + global, ekleme/silme destekli */}
      {blacklistModalOpen && (
        <div className="modal-overlay" onClick={() => setBlacklistModalOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-card)', borderRadius: 12, width: '92vw', maxWidth: 1100, height: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '2px solid var(--accent-red)', boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(239,68,68,0.08)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Ban size={18} color="var(--accent-red)" />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--accent-red)' }}>
                  Kara Liste — {branches.find(b => b.id === selectedBranch)?.name || '-'}
                </h3>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', padding: '2px 8px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 10 }}>
                  {blacklistList.length} kayıt
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {!blacklistAddOpen && (
                  <button
                    onClick={() => setBlacklistAddOpen(true)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 5,
                      padding: '6px 14px', fontSize: 12, fontWeight: 700,
                      background: 'var(--accent-red)', color: '#fff',
                      border: 'none', borderRadius: 6, cursor: 'pointer',
                    }}
                  >
                    <Plus size={14} /> Yeni Kayıt
                  </button>
                )}
                <button onClick={() => setBlacklistModalOpen(false)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4, display: 'flex' }}>
                  <X size={18} />
                </button>
              </div>
            </div>

            {blacklistAddOpen && (
              <div style={{ padding: '12px 16px', background: 'rgba(239,68,68,0.06)', borderBottom: '1px solid rgba(239,68,68,0.25)' }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div style={{ flex: '0 0 150px' }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>PLAKA *</label>
                    <input
                      className="form-input"
                      placeholder="25 ABC 123"
                      value={blacklistForm.plateNumber}
                      onChange={(e) => setBlacklistForm({ ...blacklistForm, plateNumber: formatPlate(e.target.value) })}
                      maxLength={11}
                      style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700 }}
                    />
                  </div>
                  <div style={{ flex: '1 1 200px', minWidth: 180 }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>SEBEP *</label>
                    <input
                      className="form-input"
                      placeholder="Ödeme problemi / güvenlik / vs."
                      value={blacklistForm.reason}
                      onChange={(e) => setBlacklistForm({ ...blacklistForm, reason: e.target.value })}
                    />
                  </div>
                  <div style={{ flex: '1 1 200px', minWidth: 180 }}>
                    <label style={{ display: 'block', fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 3 }}>NOT</label>
                    <input
                      className="form-input"
                      placeholder="Detay (opsiyonel)"
                      value={blacklistForm.notes}
                      onChange={(e) => setBlacklistForm({ ...blacklistForm, notes: e.target.value })}
                    />
                  </div>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', cursor: 'pointer', height: 36 }}>
                    <input type="checkbox" checked={blacklistForm.isGlobal} onChange={(e) => setBlacklistForm({ ...blacklistForm, isGlobal: e.target.checked })} />
                    Global (tüm şubeler)
                  </label>
                  <button
                    onClick={handleBlacklistSave}
                    disabled={blacklistSaving}
                    style={{
                      padding: '8px 16px', fontSize: 12, fontWeight: 700,
                      background: 'var(--accent-red)', color: '#fff',
                      border: 'none', borderRadius: 6, cursor: blacklistSaving ? 'not-allowed' : 'pointer',
                      opacity: blacklistSaving ? 0.6 : 1,
                      height: 36,
                    }}
                  >
                    {blacklistSaving ? 'Kaydediliyor...' : (blacklistEditId ? 'Güncelle' : 'Ekle')}
                  </button>
                  <button
                    onClick={() => { setBlacklistAddOpen(false); setBlacklistEditId(null); setBlacklistForm({ plateNumber: '', reason: '', notes: '', isGlobal: false }); }}
                    disabled={blacklistSaving}
                    style={{
                      padding: '8px 12px', fontSize: 12, fontWeight: 600,
                      background: 'transparent', color: 'var(--text-secondary)',
                      border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer',
                      height: 36,
                    }}
                  >
                    İptal
                  </button>
                </div>
              </div>
            )}

            <div style={{ flex: 1, minHeight: 0, padding: 12 }}>
              <DataTable
                columns={[
                  { key: 'plateNumber', label: 'Plaka', render: (v) => (
                    <span className="plate-badge" style={{ fontSize: 13, background: 'rgba(239,68,68,0.12)', color: 'var(--accent-red)', border: '1px solid var(--accent-red)' }}>{v}</span>
                  )},
                  { key: '_scope', label: 'Kapsam', render: (_, row) => row.branch?.name
                    ? <span style={{ color: 'var(--accent-yellow)', fontWeight: 500 }}>{row.branch.name}</span>
                    : <span style={{ fontSize: 10, fontWeight: 700, color: '#fff', background: 'var(--accent-red)', padding: '3px 8px', borderRadius: 4 }}>GLOBAL</span> },
                  { key: 'reason', label: 'Sebep', style: { fontWeight: 600 } },
                  { key: 'notes', label: 'Not', render: (v) => v || '—', style: { color: 'var(--text-secondary)', fontSize: 12 } },
                  { key: 'createdByName', label: 'Ekleyen', render: (v) => v || '—', style: { color: 'var(--text-muted)', fontSize: 11 } },
                  { key: 'createdAt', label: 'Tarih', render: (v) => v ? new Date(v).toLocaleDateString('tr-TR') : '—',
                    style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 } },
                  { key: '_actions', label: 'İşlem', render: (_, row) => (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        onClick={() => openBlacklistEdit(row)}
                        title="Düzenle"
                        style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, background: 'transparent', color: 'var(--accent-cyan)', border: '1px solid var(--accent-cyan)', borderRadius: 4, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        <Edit3 size={11} /> Düzenle
                      </button>
                      <button
                        onClick={() => handleBlacklistRemove(row.id, row.plateNumber)}
                        title="Kara listeden çıkar"
                        style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, background: 'transparent', color: 'var(--accent-red)', border: '1px solid var(--accent-red)', borderRadius: 4, cursor: 'pointer' }}
                      >
                        Çıkar
                      </button>
                    </div>
                  )},
                ]}
                data={[...blacklistList].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())}
                rowStyle={() => ({ background: 'rgba(239,68,68,0.04)' })}
                loading={blacklistLoading}
                searchPlaceholder="Plaka, sebep veya not ara..."
                emptyMessage="Bu şubede kara liste kaydı yok"
                defaultPageSize={20}
              />
            </div>
          </div>
        </div>
      )}

      {/* Manuel Plaka Modal — giriş/çıkış için */}
      {manualModal && (() => {
        const isEntry = manualModal === 'entry';
        const color = isEntry ? 'var(--accent-green)' : 'var(--accent-red)';
        const colorRgb = isEntry ? '34,197,94' : '239,68,68';
        const plate = isEntry ? entryPlate : exitPlate;
        const setPlate = isEntry ? setEntryPlate : setExitPlate;
        const processing = isEntry ? entryProcessing : exitProcessing;
        const onSubmit = isEntry ? handleEntry : handleExit;
        const Icon = isEntry ? LogIn : LogOut;
        return (
          <div className="modal-overlay" onClick={() => { setManualModal(null); setInlineEdit(null); }}>
            <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg-card)', borderRadius: 12, maxWidth: 620, width: '92vw', maxHeight: '88vh', overflow: 'auto', border: '1px solid var(--border)', boxShadow: `0 12px 40px rgba(0,0,0,0.25)` }}>
              <div style={{ padding: '14px 20px', background: `rgba(${colorRgb},0.1)`, borderBottom: `1px solid rgba(${colorRgb},0.25)`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Icon size={20} color={color} />
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color }}>
                    Manuel {isEntry ? 'Giriş' : 'Çıkış'}
                  </h3>
                </div>
                <button onClick={() => { setManualModal(null); setInlineEdit(null); }} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4, display: 'flex' }}>
                  <X size={18} />
                </button>
              </div>
              <div style={{ padding: 20 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8 }}>
                  Plaka
                </label>
                <input
                  className="form-input"
                  placeholder="34 ABC 1234"
                  value={plate}
                  onChange={(e) => setPlate(formatPlate(e.target.value))}
                  onPaste={(e) => {
                    e.preventDefault();
                    const pasted = (e.clipboardData || window.clipboardData).getData('text') || '';
                    setPlate(formatPlate(pasted));
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && plate.trim()) onSubmit(); if (e.key === 'Escape') setManualModal(null); }}
                  maxLength={11}
                  autoFocus
                  style={{
                    width: '100%',
                    textAlign: 'center',
                    fontFamily: "'JetBrains Mono',monospace",
                    fontSize: 22,
                    fontWeight: 800,
                    letterSpacing: 3,
                    padding: '14px 12px',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    background: 'var(--bg-secondary)',
                    color: 'var(--text)',
                  }}
                />
                <small style={{ display: 'block', marginTop: 8, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
                  Enter → {isEntry ? 'Giriş' : 'Çıkış'} · Esc → İptal
                </small>

                {!isEntry && (() => {
                  const q = (plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                  if (q.length < 2) return null;
                  const matches = recentLogs.filter(l =>
                    l.branchId === selectedBranch &&
                    ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'].includes(l.status) &&
                    (l.plateNumber || '').toUpperCase().replace(/[^A-Z0-9]/g, '').includes(q)
                  ).slice(0, 6);
                  if (matches.length === 0) return (
                    <div style={{ marginTop: 12, padding: '10px 12px', fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', background: 'var(--bg-secondary)', borderRadius: 6, border: '1px dashed var(--border)' }}>
                      İçeride eşleşen plaka yok
                    </div>
                  );
                  return (
                    <div style={{ marginTop: 12, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
                      <div style={{ padding: '6px 10px', fontSize: 11, color: 'var(--text-muted)', background: 'var(--bg-secondary)', borderBottom: '1px solid var(--border)' }}>
                        İçerideki araçlar ({matches.length})
                      </div>
                      {matches.map((v, idx) => {
                        const normalizedPlate = (plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                        const normalizedRowPlate = (v.plateNumber || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                        const isSelected = normalizedPlate === normalizedRowPlate;
                        const isEditing = inlineEdit?.id === v.id;
                        const saveInlineEdit = async () => {
                          const clean = (inlineEdit.value || '').toUpperCase().replace(/\s/g, '').trim();
                          if (!clean || clean.length < 5) { notify.error('Geçerli bir plaka girin'); return; }
                          if (clean === v.plateNumber) { setInlineEdit(null); return; }
                          setInlineEdit({ ...inlineEdit, saving: true });
                          try {
                            await api.editPlate(v.id, clean);
                            notify.success(`Plaka düzenlendi: ${v.plateNumber} → ${clean}`);
                            setInlineEdit(null);
                            setPlate(clean);
                            loadRecentLogs();
                          } catch (err) {
                            notify.error(err.message || 'Düzenleme başarısız');
                            setInlineEdit({ ...inlineEdit, saving: false });
                          }
                        };
                        return (
                        <div key={v.id}
                          onClick={() => !isEditing && setPlate(v.plateNumber)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 12,
                            padding: '10px 12px', cursor: isEditing ? 'default' : 'pointer',
                            borderTop: idx === 0 ? 'none' : '1px solid var(--border)',
                            background: isEditing ? 'rgba(234,179,8,0.08)' : (isSelected ? 'rgba(239,68,68,0.14)' : 'transparent'),
                            borderLeft: isEditing ? '3px solid var(--accent-yellow)' : (isSelected ? '3px solid var(--accent-red)' : '3px solid transparent'),
                            transition: 'background 0.12s, border-color 0.12s',
                          }}
                          onMouseEnter={(e) => { if (!isSelected && !isEditing) e.currentTarget.style.background = 'rgba(239,68,68,0.06)'; }}
                          onMouseLeave={(e) => { if (!isSelected && !isEditing) e.currentTarget.style.background = 'transparent'; }}
                        >
                          {v.entryImageUrl ? (
                            <img src={v.entryImageUrl} alt="" style={{ width: 96, height: 64, objectFit: 'cover', borderRadius: 6, flexShrink: 0, border: '1px solid var(--border)' }} />
                          ) : (
                            <div style={{ width: 96, height: 64, background: 'var(--bg-secondary)', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, border: '1px solid var(--border)' }}>
                              <Camera size={18} color="var(--text-muted)" />
                            </div>
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            {isEditing ? (
                              <input
                                autoFocus
                                value={inlineEdit.value}
                                onChange={(e) => setInlineEdit({ ...inlineEdit, value: formatPlate(e.target.value) })}
                                onClick={(e) => e.stopPropagation()}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === 'Enter') saveInlineEdit();
                                  if (e.key === 'Escape') setInlineEdit(null);
                                }}
                                maxLength={11}
                                disabled={inlineEdit.saving}
                                style={{
                                  width: '100%', fontFamily: "'JetBrains Mono', monospace",
                                  fontWeight: 800, fontSize: 16, letterSpacing: 1,
                                  padding: '6px 8px', borderRadius: 4,
                                  border: '1px solid var(--accent-yellow)',
                                  background: 'var(--bg-secondary)', color: 'var(--text)',
                                  textAlign: 'center',
                                }}
                              />
                            ) : (
                              <div style={{ fontFamily: "'JetBrains Mono', monospace", fontWeight: 800, fontSize: 16, letterSpacing: 1 }}>{v.plateNumber}</div>
                            )}
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                              Giriş: {v.entryTime ? new Date(v.entryTime).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'}
                            </div>
                          </div>
                          {isEditing ? (
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={saveInlineEdit}
                                disabled={inlineEdit.saving}
                                style={{ background: 'var(--accent-green)', border: 'none', borderRadius: 4, padding: '6px 10px', cursor: inlineEdit.saving ? 'wait' : 'pointer', color: '#fff', fontSize: 11, fontWeight: 700 }}
                              >
                                {inlineEdit.saving ? '...' : 'Kaydet'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setInlineEdit(null)}
                                disabled={inlineEdit.saving}
                                style={{ background: 'rgba(100,116,139,0.1)', border: '1px solid var(--border)', borderRadius: 4, padding: '6px 10px', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 11, fontWeight: 600 }}
                              >
                                İptal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); setInlineEdit({ id: v.id, value: v.plateNumber }); }}
                              title="Plaka Düzenle"
                              style={{ background: 'rgba(100,116,139,0.1)', border: '1px solid var(--border)', borderRadius: 4, padding: '6px 9px', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, flexShrink: 0 }}
                              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(100,116,139,0.22)'; }}
                              onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(100,116,139,0.1)'; }}
                            >
                              <Edit3 size={13} /> Düzenle
                            </button>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {isEntry && (() => {
                  const q = (plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                  if (q.length < 2) return null;
                  const inside = recentLogs.find(l =>
                    l.branchId === selectedBranch &&
                    ['PARKED', 'EXITING', 'ENTRY_PENDING'].includes(l.status) &&
                    (l.plateNumber || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === q
                  );
                  if (!inside) return null;
                  return (
                    <div style={{ marginTop: 12, padding: '10px 12px', fontSize: 12, color: '#b45309', background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)', borderRadius: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <AlertTriangle size={16} color="#b45309" style={{ flexShrink: 0 }} />
                      <div>
                        <div style={{ fontWeight: 700 }}>{inside.plateNumber} zaten içeride</div>
                        <div style={{ fontSize: 11, marginTop: 2 }}>
                          Giriş: {inside.entryTime ? new Date(inside.entryTime).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-'} · Durum: {inside.status}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {isEntry && (
                  <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px dashed var(--border)' }}>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 8 }}>
                      Giriş Tarihi / Saati
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        type="date"
                        className="form-input"
                        value={entryCustomDate}
                        onChange={(e) => setEntryCustomDate(e.target.value)}
                        max={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)}
                        style={{ flex: 1.3, fontSize: 14, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-secondary)', color: 'var(--text)' }}
                      />
                      <input
                        type="time"
                        className="form-input"
                        value={entryCustomTimeStr}
                        onChange={(e) => setEntryCustomTimeStr(e.target.value)}
                        style={{ flex: 1, fontSize: 14, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-secondary)', color: 'var(--text)', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, letterSpacing: 1 }}
                      />
                    </div>
                    <small style={{ display: 'block', marginTop: 6, fontSize: 10, color: 'var(--text-muted)' }}>
                      Varsayılan şu anki zaman. Değiştirirseniz o zaman kullanılır (max 24 saat geriye).
                    </small>
                  </div>
                )}
              </div>
              <div style={{ padding: '12px 20px 20px', display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                <button
                  onClick={() => setManualModal(null)}
                  className="btn btn-outline"
                  style={{ padding: '10px 18px', fontSize: 13, fontWeight: 600 }}
                >
                  İptal
                </button>
                <button
                  onClick={onSubmit}
                  disabled={processing || !plate.trim() || !selectedBranch}
                  style={{
                    padding: '10px 20px', fontSize: 14, fontWeight: 700, borderRadius: 6,
                    background: color, borderColor: color, color: '#fff', border: 'none', cursor: 'pointer',
                    display: 'inline-flex', alignItems: 'center', gap: 8,
                    boxShadow: `0 2px 8px rgba(${colorRgb},0.3)`,
                    opacity: processing || !plate.trim() ? 0.5 : 1,
                  }}
                >
                  <Icon size={15} />
                  {processing ? '...' : (isEntry ? 'GİRİŞ YAP' : 'ÇIKIŞ YAP')}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Satır aksiyon menüsü (3-nokta) */}
      {actionMenu && (() => {
        const row = actionMenu.row;
        const canEdit = row.status === 'PARKED' || row.status === 'PAYMENT_PENDING' || row.plateNumber === 'OKUNAMADI';
        const ps = activePayments[row.id];
        const canPay = row.status === 'PAYMENT_PENDING' && row.payment?.status !== 'COMPLETED' && row.amount > 0 && !row.isSubscriber && ps !== 'completed';
        // Hatalı plaka okumalarını silmek için: ödenmiş para yoksa silinebilir
        const hasPaidPayment = row.payment?.status === 'COMPLETED' && parseFloat(row.payment?.amount || 0) > 0;
        const canDelete = !hasPaidPayment || user?.role === 'ADMIN';
        const W = 200;
        const left = Math.max(8, Math.min(actionMenu.x - W, window.innerWidth - W - 8));
        const top = Math.min(actionMenu.y, window.innerHeight - 100);
        return (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed', left, top, width: W, zIndex: 10000,
              background: 'var(--bg-card)', border: '1px solid var(--border)',
              borderRadius: 6, overflow: 'hidden',
              boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
            }}
          >
            {canEdit && (
              <button
                onClick={() => { setActionMenu(null); handleEditPlate(row); }}
                style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '10px 12px', background: 'transparent', border: 'none', color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left' }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(14,165,233,0.08)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                <Edit3 size={14} color="var(--accent-cyan)" /> Plakayı Düzenle
              </button>
            )}
            {canPay && (
              <button
                onClick={() => { setActionMenu(null); handleRetryPaymentRow(row); }}
                style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '10px 12px', background: 'transparent', border: 'none', color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', borderTop: canEdit ? '1px solid var(--border)' : 'none' }}
                onMouseEnter={(e) => { e.currentTarget.style.background = ps === 'waiting' ? 'rgba(14,165,233,0.08)' : 'rgba(249,115,22,0.08)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                <CreditCard size={14} color={ps === 'waiting' ? 'var(--accent-cyan)' : 'var(--accent-orange)'} />
                {ps === 'waiting' ? 'Ödeme Devam Ediyor...' : 'Ödeme Al'}
              </button>
            )}
            {canDelete && (
              <button
                onClick={async () => {
                  setActionMenu(null);
                  const confirmMsg = hasPaidPayment
                    ? `DİKKAT: ${row.plateNumber} kaydında tahsil edilmiş ₺${row.payment?.amount} ödeme var. Yine de silinsin mi?`
                    : `${row.plateNumber} geçiş kaydını silmek istediğinize emin misiniz?`;
                  if (!confirm(confirmMsg)) return;
                  try {
                    await api.deleteVehicleLog(row.id);
                    notify.success(`${row.plateNumber} kaydı silindi`);
                    loadRecentLogs();
                  } catch (err) {
                    notify.error(err.message || 'Silme hatası');
                  }
                }}
                style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '10px 12px', background: 'transparent', border: 'none', color: 'var(--text)', cursor: 'pointer', fontSize: 12, fontWeight: 600, textAlign: 'left', borderTop: (canEdit || canPay) ? '1px solid var(--border)' : 'none' }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(239,68,68,0.08)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                <X size={14} color="var(--accent-red)" /> Kaydı Sil
              </button>
            )}
          </div>
        );
      })()}

      {/* Hover peek popover — giriş+çıkış yan yana tek pencere */}
      {peek && peek.url && (() => {
        const W = 900;
        const H = 600;
        const left = Math.max(8, Math.min(peek.x, window.innerWidth - W - 8));
        const top = Math.max(8, Math.min(peek.y - H / 2, window.innerHeight - H - 8));
        const isEntry = peek.kind === 'entry';
        return (
          <div
            style={{
              position: 'fixed', left, top,
              width: W, height: H,
              background: '#000', border: `2px solid ${isEntry ? 'var(--accent-green)' : 'var(--accent-red)'}`,
              borderRadius: 8, overflow: 'hidden',
              boxShadow: '0 12px 32px rgba(0,0,0,0.4)',
              zIndex: 9999, pointerEvents: 'none',
            }}
          >
            <div style={{ width: '100%', height: '100%', position: 'relative', background: '#111' }}>
              <img src={peek.url} alt={isEntry ? 'Giriş' : 'Çıkış'} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center 65%', display: 'block' }} />
              <span style={{ position: 'absolute', top: 8, left: 8, padding: '4px 12px', background: isEntry ? 'rgba(34,197,94,0.9)' : 'rgba(239,68,68,0.9)', color: '#fff', fontSize: 12, fontWeight: 700, borderRadius: 4 }}>{isEntry ? 'GİRİŞ' : 'ÇIKIŞ'}</span>
            </div>
          </div>
        );
      })()}

      {/* Fotoğraf büyütme modal — giriş+çıkış yan yana */}
      {previewImg && (() => {
        // previewImg hem string hem {entry, exit} object olabilir (geriye uyumluluk)
        const entryUrl = typeof previewImg === 'string' ? previewImg : previewImg.entry;
        const exitUrl = typeof previewImg === 'string' ? null : previewImg.exit;
        const both = entryUrl && exitUrl;

        const panelStyle = { width: both ? '45vw' : '90vw', maxWidth: both ? '45vw' : '90vw', flex: both ? 1 : undefined, minWidth: 0, backgroundColor: '#000' };
        return (
          <div className="modal-overlay" onClick={() => setPreviewImg(null)} style={{ cursor: 'default' }}>
            <div onClick={(e) => e.stopPropagation()} className="img-preview-modal" style={{ position: 'relative', display: 'flex', gap: 8 }}>
              <button onClick={() => setPreviewImg(null)} style={{ position: 'absolute', top: 10, right: 10, background: 'rgba(0,0,0,.6)', border: 'none', color: '#fff', borderRadius: '50%', width: 32, height: 32, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10 }}><X size={16} /></button>
              {entryUrl && <ZoomBox url={entryUrl} label={both ? 'GİRİŞ' : null} labelColor={both ? 'rgba(34,197,94,0.9)' : undefined} height="85vh" style={panelStyle} />}
              {exitUrl && <ZoomBox url={exitUrl} label="ÇIKIŞ" labelColor="rgba(239,68,68,0.9)" height="85vh" style={panelStyle} />}
            </div>
          </div>
        );
      })()}

      {blacklistAlert && (
        <BlacklistAlertModal
          alert={blacklistAlert}
          canSeeReason={user?.role === 'ADMIN' || user?.role === 'MANAGER'}
          onOverride={handleBlacklistOverride}
          onReject={() => setBlacklistAlert(null)}
        />
      )}

      {blacklistManualConfirm && (
        <BlacklistAlertModal
          alert={{
            plateNumber: blacklistManualConfirm.plate,
            reason: blacklistManualConfirm.blacklisted.reason,
            notes: blacklistManualConfirm.blacklisted.notes,
            isGlobal: blacklistManualConfirm.blacklisted.isGlobal,
            branchName: branches.find(b => b.id === selectedBranch)?.name || '',
          }}
          canSeeReason={true}
          headerText="MANUEL GİRİŞ — KARA LİSTE"
          overrideLabel="Yine de Gir"
          rejectLabel="İptal"
          onOverride={() => handleEntry({ force: true, overrideReason: 'Operatör manuel onay (giriş)' })}
          onReject={() => setBlacklistManualConfirm(null)}
        />
      )}

      {blacklistExitAlert && (
        <BlacklistExitModal
          alert={blacklistExitAlert}
          onSubmit={handleBlacklistExitSubmit}
          onCancel={() => setBlacklistExitAlert(null)}
        />
      )}
    </div>
  );
}
