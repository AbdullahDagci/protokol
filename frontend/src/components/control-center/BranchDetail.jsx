import { useState, useEffect } from 'react';
import { ArrowLeft, DoorOpen, Edit3, RefreshCw, X, CreditCard, Shield, Calendar, Clock, CalendarRange, List, Car, LogOut, LogIn, AlertTriangle } from 'lucide-react';
import api from '../../utils/api';
import ExitExemptionModal from './ExitExemptionModal';
import RetroactiveExitModal from './RetroactiveExitModal';
import CameraFeed from '../CameraFeed';
import DataTable from '../DataTable';
import PaymentModal from '../PaymentModal';
import { formatPlate } from '../../utils/formatPlate';
import { useNotification } from '../../hooks/useNotification';
import { usePaymentFlow } from '../../hooks/usePaymentFlow';

export default function BranchDetail({ branch, onBack }) {
  const notify = useNotification();
  const [previewImg, setPreviewImg] = useState(null);
  const [barrierLoading, setBarrierLoading] = useState(null);
  const [recentLogs, setRecentLogs] = useState([]);
  const [message, setMessage] = useState(null);

  // Filtreler
  const [dateFilter, setDateFilter] = useState('today');      // today | yesterday | 48h
  const [statusFilter, setStatusFilter] = useState('ALL');    // ALL | PARKED | EXITED | PAYMENT_PENDING | UNREADABLE

  // Plaka düzenleme modal
  const [editModal, setEditModal] = useState(null);
  const [editPlateValue, setEditPlateValue] = useState('');
  const [editLoading, setEditLoading] = useState(false);

  const [exitExemptionTarget, setExitExemptionTarget] = useState(null);
  const [retroactiveExitOpen, setRetroactiveExitOpen] = useState(false);

  // Merkezi ödeme akışı
  const {
    exitResult, setExitResult,
    activePayments,
    paymentElapsed,
    parseExemption,
    startPayment: handleRetryPayment,
    closeModal: closeExitModal,
    pauseAndIntervene,
  } = usePaymentFlow({
    defaultBranchName: branch.name,
    onReload: () => loadRecentLogs(),
  });

  const occupancyPercent = branch.capacity > 0 ? Math.round((branch.occupied / branch.capacity) * 100) : 0;
  const barColor = occupancyPercent > 85 ? '#ef4444' : occupancyPercent > 60 ? '#eab308' : '#22c55e';

  const loadRecentLogs = async () => {
    try {
      const params = { branchId: branch.id, limit: 500 };
      if (dateFilter === 'today') {
        params.date = new Date().toISOString().slice(0, 10);
      } else if (dateFilter === 'yesterday') {
        const d = new Date(); d.setDate(d.getDate() - 1);
        params.date = d.toISOString().slice(0, 10);
      } else {
        params.sinceHours = 48;
      }
      const data = await api.getVehicleLogs(params);
      setRecentLogs(data.logs || []);
    } catch (err) {
      showMsg('error', `Kayıtlar alınamadı: ${err.message}`);
    }
  };

  useEffect(() => { loadRecentLogs(); }, [branch.id, dateFilter]);

  const showMsg = (type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  };

  const handleOpenBarrier = async (camera) => {
    setBarrierLoading(camera.id);
    try {
      await api.openBarrierRemote(camera.id, 'Kontrol merkezi uzaktan açma');
      showMsg('success', `${camera.name} bariyeri açıldı`);
    } catch (err) {
      showMsg('error', `Hata: ${err.message}`);
    } finally {
      setBarrierLoading(null);
    }
  };

  const openEditPlate = (row) => {
    setEditModal({ id: row.id, plateNumber: row.plateNumber, entryImageUrl: row.entryImageUrl });
    setEditPlateValue(row.plateNumber === 'OKUNAMADI' ? '' : row.plateNumber);
  };

  const submitEditPlate = async () => {
    if (!editModal) return;
    const clean = editPlateValue.replace(/\s/g, '').toUpperCase();
    if (clean.length < 5) { showMsg('error', 'Geçerli bir plaka giriniz'); return; }
    if (clean === editModal.plateNumber) { setEditModal(null); return; }
    setEditLoading(true);
    try {
      await api.editPlateRemote(editModal.id, clean);
      showMsg('success', `Plaka düzeltildi: ${editModal.plateNumber} → ${clean}`);
      setEditModal(null);
      setEditPlateValue('');
      loadRecentLogs();
    } catch (err) {
      showMsg('error', `Plaka düzeltme hatası: ${err.message}`);
    } finally {
      setEditLoading(false);
    }
  };

  const fmtDateTime = (v) => {
    if (!v) return '—';
    const d = new Date(v);
    const today = new Date();
    const isToday = d.toDateString() === today.toDateString();
    if (isToday) return d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  // DataTable kolonları — ANPR ekranıyla aynı
  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v, row) => (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span
            className={`plate-badge plate-${v === 'OKUNAMADI' ? 'unreadable' : (row.status || '').toLowerCase()}`}
            style={{ cursor: 'pointer' }}
            title={v === 'OKUNAMADI' ? 'Plaka okunamadı — düzenle' : 'Tıkla kopyala'}
            onClick={() => {
              if (v === 'OKUNAMADI') {
                openEditPlate(row);
              } else {
                navigator.clipboard.writeText(v);
                notify.success(`${v} kopyalandı`);
              }
            }}
          >
            {v === 'OKUNAMADI' ? '⚠ OKUNAMADI' : v}
          </span>
          {row.originalPlateNumber && row.originalPlateNumber !== v && (
            <span style={{ fontSize: 10, color: 'var(--accent-yellow)', fontStyle: 'italic' }} title={`Kamera okuması: ${row.originalPlateNumber}`}>
              ({row.originalPlateNumber})
            </span>
          )}
        </span>
        {row.status === 'PARKED' && (
          <button
            onClick={() => openEditPlate(row)}
            style={{ padding: '4px 10px', fontSize: 11, fontWeight: 700, background: 'var(--accent-cyan)', border: '1px solid var(--accent-cyan)', color: '#fff', borderRadius: 5, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, width: 'fit-content' }}
          >
            <Edit3 size={12} /> Düzenle
          </button>
        )}
        {row.status === 'PAYMENT_PENDING' && row.payment?.status !== 'COMPLETED' && row.amount > 0 && !row.isSubscriber && (() => {
          const ps = activePayments[row.id];
          if (ps === 'completed') return <span style={{ fontSize: 10, color: 'var(--accent-green)', fontWeight: 700 }}>Ödendi ✓</span>;
          return (
            <button
              onClick={() => handleRetryPayment(row)}
              title={ps === 'waiting' ? 'Ödeme devam ediyor — modal aç' : 'Ödeme al'}
              style={{
                padding: '4px 10px', fontSize: 11, fontWeight: 700, borderRadius: 5, cursor: 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 5, width: 'fit-content',
                background: ps === 'waiting' ? 'var(--accent-cyan)' : 'var(--accent-orange)',
                border: `1px solid ${ps === 'waiting' ? 'var(--accent-cyan)' : 'var(--accent-orange)'}`,
                color: '#fff',
              }}
            >
              <CreditCard size={12} /> {ps === 'waiting' ? 'Ödeme Devam Ediyor...' : 'Ödeme Al'}
            </button>
          );
        })()}
        {row.status === 'PARKED' && !parseExemption(row.notes) && (
          <button
            onClick={() => setExitExemptionTarget(row)}
            title="Manuel çıkış (istisna seçimi ile)"
            style={{
              padding: '4px 10px', fontSize: 11, fontWeight: 700, borderRadius: 5, cursor: 'pointer',
              background: 'rgba(168,85,247,0.12)', border: '1px solid rgba(168,85,247,0.3)', color: '#a855f7',
              display: 'inline-flex', alignItems: 'center', gap: 5, width: 'fit-content',
            }}
          >
            <Shield size={12} /> Manuel Çıkış
          </button>
        )}
      </div>
    )},
    { key: '_entryImg', label: 'Giriş Fotoğraf', render: (_, row) => {
      if (!row.entryImageUrl) return <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>—</span>;
      return <div className="anpr-thumb" style={{ width: 90, height: 56 }} onClick={() => setPreviewImg(row.entryImageUrl)} title="Tıkla büyüt"><img src={row.entryImageUrl} alt="Giriş" /></div>;
    }},
    { key: 'entryTime', label: 'Giriş', render: (v) => fmtDateTime(v), style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 11 } },
    { key: '_exitImg', label: 'Çıkış Fotoğraf', render: (_, row) => {
      if (!row.exitImageUrl) return <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>—</span>;
      return <div className="anpr-thumb" style={{ width: 90, height: 56 }} onClick={() => setPreviewImg(row.exitImageUrl)} title="Tıkla büyüt"><img src={row.exitImageUrl} alt="Çıkış" /></div>;
    }},
    { key: 'exitTime', label: 'Çıkış', render: (v) => fmtDateTime(v), style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 11 } },
    { key: 'amount', label: 'Tutar', render: (v) => v ? <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 600 }}>₺{v}</span> : <span style={{ color: 'var(--text-muted)' }}>—</span> },
    { key: 'status', label: 'Durum', render: (v, row) => {
      const paymentCompleted = v === 'PAYMENT_PENDING' && row.payment?.status === 'COMPLETED';
      const exemption = parseExemption(row.notes);
      const statusClass = v === 'PARKED' ? 'parked' : (v === 'PAYMENT_PENDING' && !paymentCompleted) ? 'pending' : 'exited';
      const statusStyle = paymentCompleted
        ? { background: 'rgba(239,68,68,0.1)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.2)' }
        : (v === 'PAYMENT_PENDING' ? { background: 'rgba(249,115,22,0.12)', color: 'var(--accent-orange)', border: '1px solid rgba(249,115,22,0.25)' } : undefined);
      const statusText = v === 'PARKED' ? 'İçeride'
        : paymentCompleted ? 'Bariyer Hatası'
        : v === 'PAYMENT_PENDING' ? 'Ödeme Bekliyor'
        : v === 'EXITING' ? 'Çıkış Yapılıyor' : 'Çıktı';
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
          <span className={`status-badge status-${statusClass}`} style={statusStyle}>{statusText}</span>
          {exemption && (
            <span style={{ fontSize: 10, padding: '2px 6px', background: 'rgba(168,85,247,0.12)', color: '#a855f7', borderRadius: 4, border: '1px solid rgba(168,85,247,0.25)', fontWeight: 600 }} title={row.notes}>
              İstisna: {exemption}
            </span>
          )}
        </div>
      );
    }},
  ];

  // Filtrelenmiş veri
  const filteredLogs = statusFilter === 'ALL'
    ? recentLogs
    : statusFilter === 'UNREADABLE'
      ? recentLogs.filter(l => l.plateNumber === 'OKUNAMADI')
      : recentLogs.filter(l => statusFilter === 'EXITED' ? l.status === 'EXITED' : l.status === statusFilter);

  return (
    <div className="cc2-detail">
      {/* HEADER — kart tarzı */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 16,
        padding: '14px 18px', marginBottom: 12,
        background: 'var(--bg-card)', border: '1px solid var(--border)',
        borderLeft: `4px solid ${barColor}`,
        borderRadius: 10, boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        flexWrap: 'wrap',
      }}>
        <button className="cc2-btn cc2-btn-ghost" onClick={onBack} style={{ flexShrink: 0 }}>
          <ArrowLeft size={16} /> Geri
        </button>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase' }}>Şube</span>
          <h3 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>{branch.name}</h3>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginLeft: 'auto', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'right' }}>
            <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase' }}>Doluluk</span>
            <span style={{ fontSize: 15, fontWeight: 800, fontFamily: "'JetBrains Mono',monospace" }}>
              <span style={{ color: 'var(--text-primary)' }}>{branch.occupied}</span>
              <span style={{ color: 'var(--text-muted)' }}> / {branch.capacity}</span>
            </span>
          </div>
          <div style={{ width: 140, height: 10, background: 'var(--bg-secondary)', borderRadius: 5, overflow: 'hidden' }}>
            <div style={{ width: `${Math.min(100, occupancyPercent)}%`, height: '100%', background: barColor, transition: 'all 0.3s' }} />
          </div>
          <span style={{ fontSize: 22, fontWeight: 800, color: barColor, minWidth: 56, textAlign: 'right' }}>{occupancyPercent}%</span>
        </div>
      </div>

      {message && <div className={`cc2-msg cc2-msg-${message.type}`}>{message.text}</div>}

      {/* KAMERALAR — ANPR tarzı */}
      {branch.cameras?.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))', gap: 8, marginBottom: 12 }}>
          {branch.cameras.map(cam => {
            const isExit = cam.type === 'EXIT';
            const isEntry = cam.type === 'ENTRY';
            const color = isExit ? 'var(--accent-red)' : isEntry ? 'var(--accent-green)' : 'var(--accent-cyan)';
            const bgTint = isExit ? 'rgba(239,68,68,0.08)' : isEntry ? 'rgba(34,197,94,0.08)' : 'rgba(14,165,233,0.08)';
            const borderTint = isExit ? 'rgba(239,68,68,0.15)' : isEntry ? 'rgba(34,197,94,0.15)' : 'rgba(14,165,233,0.15)';
            const btnBg = isExit ? 'var(--accent-red)' : isEntry ? 'var(--accent-green)' : 'var(--accent-cyan)';
            const Icon = isExit ? LogOut : LogIn;
            const label = isExit ? 'ÇIKIŞ' : isEntry ? 'GİRİŞ' : 'GİRİŞ/ÇIKIŞ';
            return (
              <div key={cam.id} style={{ background: 'var(--bg-card)', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 12px', background: bgTint, borderBottom: `1px solid ${borderTint}` }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color, display: 'flex', alignItems: 'center', gap: 5, letterSpacing: 0.5 }}>
                    <Icon size={13} /> {label}
                  </span>
                  <button
                    onClick={() => handleOpenBarrier(cam)}
                    disabled={barrierLoading === cam.id}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 5,
                      padding: '5px 12px', fontSize: 11, fontWeight: 700,
                      background: btnBg, color: '#fff',
                      border: `1px solid ${btnBg}`, borderRadius: 5,
                      cursor: barrierLoading === cam.id ? 'not-allowed' : 'pointer',
                      opacity: barrierLoading === cam.id ? 0.6 : 1,
                      fontFamily: 'inherit',
                    }}
                  >
                    <DoorOpen size={12} /> {barrierLoading === cam.id ? 'Açılıyor...' : 'Bariyer Aç'}
                  </button>
                </div>
                <CameraFeed cameraId={cam.id} label={cam.name} style={{ height: 220, borderRadius: 0 }} refreshInterval={3000} />
              </div>
            );
          })}
        </div>
      )}

      {/* KAYITLAR — filtreler + tablo */}
      <div className="cc2-detail-box" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', borderBottom: '1px solid var(--border)', gap: 8, flexWrap: 'wrap' }}>
          {/* Tarih filtresi */}
          <div style={{ display: 'flex', gap: 4, paddingRight: 8, borderRight: '1px solid var(--border)' }}>
            {[
              { v: 'today', label: 'Bugün', icon: Calendar, color: 'var(--accent-cyan)', rgb: '14,165,233' },
              { v: 'yesterday', label: 'Dün', icon: Clock, color: '#a855f7', rgb: '168,85,247' },
              { v: '48h', label: 'Son 48h', icon: CalendarRange, color: '#3b82f6', rgb: '59,130,246' },
            ].map(d => {
              const active = dateFilter === d.v;
              const Icon = d.icon;
              return (
                <button
                  key={d.v}
                  onClick={() => setDateFilter(d.v)}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    padding: '4px 10px', fontSize: 10, fontWeight: 700, border: '1px solid',
                    borderColor: active ? d.color : `rgba(${d.rgb},0.25)`,
                    background: active ? `rgba(${d.rgb},0.22)` : `rgba(${d.rgb},0.06)`,
                    color: active ? d.color : `rgba(${d.rgb},0.75)`,
                    borderRadius: 4, cursor: 'pointer', fontFamily: 'inherit',
                    boxShadow: active ? `0 0 0 1px ${d.color} inset, 0 1px 4px rgba(${d.rgb},0.3)` : 'none',
                    transition: 'all 120ms',
                  }}
                >
                  <Icon size={12} /> {d.label}
                </button>
              );
            })}
          </div>

          {/* Durum filtresi */}
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {[
              { v: 'ALL', label: 'Tümü', icon: List, color: 'var(--text-secondary)', rgb: '148,163,184' },
              { v: 'PARKED', label: 'İçeride', icon: Car, color: 'var(--accent-cyan)', rgb: '14,165,233' },
              { v: 'EXITED', label: 'Çıkanlar', icon: LogOut, color: 'var(--accent-green)', rgb: '34,197,94' },
              { v: 'PAYMENT_PENDING', label: 'Ödeme Bekliyor', icon: CreditCard, color: 'var(--accent-orange)', rgb: '249,115,22' },
              { v: 'UNREADABLE', label: 'Okunamadı', icon: AlertTriangle, color: 'var(--accent-red)', rgb: '239,68,68' },
            ].map(f => {
              const active = statusFilter === f.v;
              const Icon = f.icon;
              const count = f.v === 'ALL' ? null
                : f.v === 'UNREADABLE'
                  ? recentLogs.filter(l => l.plateNumber === 'OKUNAMADI').length
                  : recentLogs.filter(l => f.v === 'EXITED' ? l.status === 'EXITED' : l.status === f.v).length;
              return (
                <button
                  key={f.v}
                  onClick={() => setStatusFilter(f.v)}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    padding: '4px 10px', fontSize: 10, fontWeight: 700, border: '1px solid',
                    borderColor: active ? f.color : `rgba(${f.rgb},0.3)`,
                    background: active ? `rgba(${f.rgb},0.22)` : `rgba(${f.rgb},0.08)`,
                    color: active ? f.color : `rgba(${f.rgb},0.85)`,
                    borderRadius: 4, cursor: 'pointer', fontFamily: 'inherit',
                    boxShadow: active ? `0 0 0 1px ${f.color} inset, 0 1px 4px rgba(${f.rgb},0.35)` : 'none',
                    transition: 'all 120ms',
                  }}
                >
                  <Icon size={12} /> {f.label}
                  {count !== null && (
                    <span style={{ marginLeft: 2, padding: '0 5px', fontSize: 9, fontWeight: 800, background: active ? f.color : `rgba(${f.rgb},0.25)`, color: active ? '#fff' : f.color, borderRadius: 8, minWidth: 16, textAlign: 'center', lineHeight: '14px' }}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button className="cc2-btn cc2-btn-sm" onClick={loadRecentLogs}>
              <RefreshCw size={12} /> Yenile
            </button>
            <button className="cc2-btn cc2-btn-warning cc2-btn-sm" onClick={() => setRetroactiveExitOpen(true)} title="Giriş kaydı olmayan araç için">
              <Clock size={12} /> Kayıtsız Çıkış
            </button>
          </div>
        </div>

        <div style={{ padding: 8 }}>
          <DataTable
            columns={columns}
            data={filteredLogs}
            searchable
            searchPlaceholder="Plaka ara..."
            defaultPageSize={20}
            emptyMessage="Kayıt yok"
          />
        </div>
      </div>

      {/* Ödeme Modal — merkezi komponent */}
      <PaymentModal
        exitResult={exitResult}
        paymentElapsed={paymentElapsed}
        onClose={closeExitModal}
        onRetry={() => handleRetryPayment({ id: exitResult.vehicleLogId, amount: exitResult.amount, plateNumber: exitResult.plate, entryTime: exitResult.entryTime, exitTime: exitResult.exitTime, notes: null })}
        onIntervene={() => pauseAndIntervene((target) => {
          setExitExemptionTarget(target);
          setExitResult(null);
        })}
      />


      {/* Plaka Düzenleme Modal */}
      {editModal && (
        <div className="modal-overlay" onClick={() => setEditModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3><Edit3 size={16} style={{ marginRight: 6, verticalAlign: 'middle' }} /> Plaka Düzenle</h3>
              <button className="modal-close" onClick={() => setEditModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              {editModal.entryImageUrl ? (
                <div style={{ marginBottom: 12, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', position: 'relative', height: 260, background: '#000' }}>
                  <img src={editModal.entryImageUrl} alt="Giriş fotoğrafı" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                  <div
                    style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', cursor: 'crosshair', backgroundRepeat: 'no-repeat', backgroundSize: '250%', opacity: 0 }}
                    onMouseEnter={(e) => { e.target.style.opacity = 1; e.target.previousSibling.style.opacity = 0.3; }}
                    onMouseLeave={(e) => { e.target.style.opacity = 0; e.target.previousSibling.style.opacity = 1; }}
                    onMouseMove={(e) => {
                      if (!e.target.style.backgroundImage) e.target.style.backgroundImage = `url(${editModal.entryImageUrl})`;
                      const rect = e.target.getBoundingClientRect();
                      const x = ((e.clientX - rect.left) / rect.width) * 100;
                      const y = ((e.clientY - rect.top) / rect.height) * 100;
                      e.target.style.backgroundPosition = `${x}% ${y}%`;
                    }}
                  />
                  <div style={{ position: 'absolute', top: 6, left: 6, background: 'rgba(0,0,0,0.6)', color: '#fff', fontSize: 10, padding: '2px 8px', borderRadius: 4, pointerEvents: 'none' }}>Giriş Fotoğrafı — fare ile yakınlaştır</div>
                </div>
              ) : (
                <div style={{ marginBottom: 12, padding: 20, background: 'var(--bg-secondary)', borderRadius: 8, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                  Giriş fotoğrafı mevcut değil
                </div>
              )}
              <div className="form-group">
                <label>Mevcut Plaka</label>
                <div className="plate-badge" style={{ display: 'inline-block', marginBottom: 8, fontSize: 16, padding: '6px 14px 6px 32px' }}>
                  {editModal.plateNumber}
                </div>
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
                  onKeyDown={(e) => e.key === 'Enter' && submitEditPlate()}
                  style={{ fontSize: 16, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace", letterSpacing: 2, textAlign: 'center', padding: '8px' }}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setEditModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={submitEditPlate} disabled={editLoading}>
                {editLoading ? 'Kaydediliyor...' : 'Kaydet'}
              </button>
            </div>
          </div>
        </div>
      )}

      {exitExemptionTarget && (
        <ExitExemptionModal
          vehicle={exitExemptionTarget}
          onClose={() => setExitExemptionTarget(null)}
          onDone={(result) => {
            setExitExemptionTarget(null);
            showMsg('success', result?.message || 'Çıkış tamamlandı');
            loadRecentLogs();
          }}
        />
      )}

      {retroactiveExitOpen && (
        <RetroactiveExitModal
          branchId={branch.id}
          initialPlate=""
          onClose={() => setRetroactiveExitOpen(false)}
          onDone={(result) => {
            setRetroactiveExitOpen(false);
            showMsg('success', result?.message || 'Çıkış tamamlandı');
            loadRecentLogs();
          }}
        />
      )}

      {previewImg && (
        <div className="cc2-modal-overlay" onClick={() => setPreviewImg(null)} style={{ cursor: 'default' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ position: 'relative' }}>
            <button onClick={() => setPreviewImg(null)} style={{ position: 'absolute', top: 10, right: 10, background: 'rgba(0,0,0,.6)', border: 'none', color: '#fff', borderRadius: '50%', width: 32, height: 32, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10 }}><X size={16} /></button>
            <img src={previewImg} alt="Büyük görüntü" style={{ maxWidth: '90vw', maxHeight: '85vh', objectFit: 'contain', display: 'block', borderRadius: 8, boxShadow: '0 20px 60px rgba(0,0,0,.6)' }} />
          </div>
        </div>
      )}
    </div>
  );
}
