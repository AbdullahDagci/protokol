import { useState, useEffect } from 'react';
import { X, RefreshCw, LogIn, LogOut, DoorOpen, AlertTriangle, CheckCircle, Loader2, Clock } from 'lucide-react';
import api from '../../utils/api';
import RetroactiveExitModal from './RetroactiveExitModal';

export default function AlertActionModal({ alert: alertProp, onClose, onResolved }) {
  const [retroactiveOpen, setRetroactiveOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);
  const [resolution, setResolution] = useState('');
  const [alert, setAlert] = useState(alertProp);
  const [resolvedCameraId, setResolvedCameraId] = useState(alertProp.cameraId || null);
  const [retryLoading, setRetryLoading] = useState(false);

  // PLATE_UNREADABLE state
  const [manualPlate, setManualPlate] = useState('');

  // Alert açıldığında eksik bilgileri backend'den tamamla
  useEffect(() => {
    setAlert(prev => ({ ...prev, ...alertProp }));

    const id = alertProp.id;
    const isFallback = typeof id === 'string' && /^(be|pf)-/.test(id);
    if (!isFallback && id) {
      api.getControlCenterAlerts().then(alerts => {
        const fresh = alerts?.find(a => a.id === id);
        if (fresh) {
          setAlert(prev => ({ ...prev, ...fresh }));
          if (fresh.cameraId) setResolvedCameraId(fresh.cameraId);
        }
      }).catch(() => {});
    }

    if (!alertProp.cameraId && alertProp.branchId) {
      api.getCameras().then(cameras => {
        const cam = cameras.find(c => c.branchId === alertProp.branchId && c.isActive);
        if (cam) setResolvedCameraId(cam.id);
      }).catch(() => {});
    } else if (alertProp.cameraId) {
      setResolvedCameraId(alertProp.cameraId);
    }
  }, [alertProp]);

  const showMsg = (type, text) => setMessage({ type, text });

  const handleResolve = async () => {
    if (!resolution.trim()) return showMsg('error', 'Çözüm notu giriniz');
    setLoading(true);
    try {
      await api.resolveAlert(alert.id, resolution.trim());
      onResolved(alert.id);
    } catch (err) {
      showMsg('error', err.message);
    } finally {
      setLoading(false);
    }
  };

  // === PAYMENT_FAILED Aksiyonları ===
  const handleRetryPayment = async () => {
    const vehicleLogId = alert.details?.vehicleLogId;
    if (!vehicleLogId) return showMsg('error', 'Araç kaydı bulunamadı');
    setRetryLoading(true);
    try {
      const result = await api.retryPayment(vehicleLogId, alert.gateId);
      showMsg('success', result.message || 'Ödeme başarılı');
      setTimeout(() => onResolved(alert.id), 1500);
    } catch (err) {
      showMsg('error', err.message);
    } finally {
      setRetryLoading(false);
    }
  };

  // === PLATE_UNREADABLE Aksiyonları ===
  const handleManualPlateAction = async (action) => {
    const plate = manualPlate.trim().toUpperCase();
    if (!plate || plate.length < 3) return showMsg('error', 'Geçerli bir plaka giriniz');
    setLoading(true);
    try {
      const result = await api.manualPlateAction({
        alertId: alert.id,
        plateNumber: plate,
        action,
        cameraId: resolvedCameraId,
      });
      showMsg('success', result.message);
      setTimeout(() => onResolved(alert.id), 1500);
    } catch (err) {
      showMsg('error', err.message);
    } finally {
      setLoading(false);
    }
  };

  // === BARRIER_ERROR Aksiyonları ===
  const handleOpenBarrier = async () => {
    const cameraId = resolvedCameraId;
    if (!cameraId) return showMsg('error', 'Kamera bilgisi bulunamadı');
    setLoading(true);
    try {
      await api.openBarrierRemote(cameraId, `Bariyer hatası çözümü (${alert.plateNumber || 'okunamadı'})`);
      showMsg('success', 'Bariyer açıldı');
      try { await api.resolveAlert(alert.id, 'Bariyer uzaktan açıldı'); } catch (_) {}
      setTimeout(() => onResolved(alert.id), 1500);
    } catch (err) {
      showMsg('error', err.message);
    } finally {
      setLoading(false);
    }
  };

  const severityColor = alert.severity === 'CRITICAL' ? '#ef4444' : '#f59e0b';

  return (
    <div className="cc2-modal-overlay" onClick={onClose}>
      <div className="cc2-modal" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="cc2-modal-header">
          <div className="cc2-modal-title">
            <AlertTriangle size={18} style={{ color: severityColor }} />
            <span>Uyarı Çözümleme</span>
          </div>
          <button className="cc2-modal-close" onClick={onClose}><X size={18} /></button>
        </div>

        {/* Alert bilgisi */}
        <div className="cc2-modal-alert-info">
          <div className="cc2-modal-alert-title">{alert.title}</div>
          <div className="cc2-modal-alert-meta">
            {alert.branchName && <span>{alert.branchName}</span>}
            {alert.plateNumber && <span className="cc2-mono">{alert.plateNumber}</span>}
            <span>{new Date(alert.createdAt).toLocaleTimeString('tr-TR')}</span>
          </div>
        </div>

        {/* Mesaj */}
        {message && (
          <div className={`cc2-modal-msg cc2-modal-msg-${message.type}`}>
            {message.text}
          </div>
        )}

        {/* Tip bazlı aksiyonlar */}
        <div className="cc2-modal-actions">
            {alert.type === 'PAYMENT_FAILED' && (
              <>
                <h5>Ödeme İşlemleri</h5>
                <div className="cc2-modal-btn-row">
                  <button
                    className="cc2-modal-btn cc2-modal-btn-primary"
                    onClick={handleRetryPayment}
                    disabled={retryLoading || !alert.details?.vehicleLogId}
                  >
                    {retryLoading ? <Loader2 size={14} className="cc2-spin" /> : <RefreshCw size={14} />}
                    {retryLoading ? 'Ödeme gönderiliyor...' : 'Ödemeyi Yeniden Dene'}
                  </button>
                </div>
              </>
            )}

            {alert.type === 'PLATE_UNREADABLE' && (
              <>
                {alert.details?.photoUrl && (
                  <div style={{ marginBottom: 12 }}>
                    <h5 style={{ marginBottom: 6 }}>Yakalanan Görüntü</h5>
                    <div style={{
                      borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)',
                      background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      maxHeight: 320,
                    }}>
                      <img
                        src={alert.details.photoUrl}
                        alt="Yakalanan plaka"
                        style={{ width: '100%', height: 'auto', maxHeight: 320, objectFit: 'contain', display: 'block', cursor: 'zoom-in' }}
                        onClick={() => window.open(alert.details.photoUrl, '_blank')}
                        title="Yeni sekmede büyüt"
                      />
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4, textAlign: 'center' }}>
                      {alert.details.direction === 'out' ? 'Çıkış' : 'Giriş'} kamerası — {new Date(alert.createdAt).toLocaleString('tr-TR')}
                    </div>
                  </div>
                )}
                <h5>Manuel Plaka Girişi</h5>
                <div className="cc2-modal-plate-input">
                  <input
                    type="text"
                    value={manualPlate}
                    onChange={e => setManualPlate(e.target.value.toUpperCase())}
                    placeholder="Plaka giriniz (ör: 25AAA001)"
                    className="cc2-input"
                    disabled={loading}
                  />
                </div>
                <div className="cc2-modal-btn-row">
                  <button
                    className="cc2-modal-btn cc2-modal-btn-success"
                    onClick={() => handleManualPlateAction('entry')}
                    disabled={loading || manualPlate.trim().length < 3}
                  >
                    {loading ? <Loader2 size={14} className="cc2-spin" /> : <LogIn size={14} />}
                    Giriş Yaptır
                  </button>
                  <button
                    className="cc2-modal-btn cc2-modal-btn-warning"
                    onClick={() => handleManualPlateAction('exit')}
                    disabled={loading || manualPlate.trim().length < 3}
                  >
                    {loading ? <Loader2 size={14} className="cc2-spin" /> : <LogOut size={14} />}
                    Çıkış Yaptır
                  </button>
                </div>
              </>
            )}

            {alert.type === 'NO_ENTRY_RECORD' && (
              <>
                <h5>Giriş Kaydı Yok — İşlem</h5>
                <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '0 0 10px' }}>
                  Araç çıkış kamerasında görüldü fakat giriş kaydı yoktu. Aracı geriye dönük kayıt ile
                  ücretlendirip kapatabilirsiniz.
                </p>
                <div className="cc2-modal-btn-row">
                  <button
                    className="cc2-modal-btn cc2-modal-btn-warning"
                    onClick={() => setRetroactiveOpen(true)}
                    disabled={loading}
                  >
                    <Clock size={14} /> Geriye Dönük Çıkış Yap
                  </button>
                </div>
              </>
            )}

            {alert.type === 'BARRIER_ERROR' && (
              <>
                <h5>Bariyer İşlemleri</h5>
                <div className="cc2-modal-btn-row">
                  <button
                    className="cc2-modal-btn cc2-modal-btn-primary"
                    onClick={handleOpenBarrier}
                    disabled={loading || !resolvedCameraId}
                  >
                    {loading ? <Loader2 size={14} className="cc2-spin" /> : <DoorOpen size={14} />}
                    Bariyeri Aç
                  </button>
                </div>
              </>
            )}
          </div>

        {/* Manuel çözüm */}
        <div className="cc2-modal-resolve">
          <h5>Manuel Çözüm</h5>
          <textarea
            value={resolution}
            onChange={e => setResolution(e.target.value)}
            placeholder="Çözüm notu yazın..."
            className="cc2-input cc2-modal-textarea"
            rows={2}
            disabled={loading}
          />
          <button
            className="cc2-modal-btn cc2-modal-btn-resolve"
            onClick={handleResolve}
            disabled={loading || !resolution.trim()}
          >
            {loading ? <Loader2 size={14} className="cc2-spin" /> : <CheckCircle size={14} />}
            Çözüldü Olarak İşaretle
          </button>
        </div>
      </div>

      {retroactiveOpen && (
        <RetroactiveExitModal
          branchId={alert.branchId}
          initialPlate={alert.plateNumber}
          onClose={() => setRetroactiveOpen(false)}
          onDone={() => {
            setRetroactiveOpen(false);
            // Alert'i otomatik çöz
            api.resolveAlert(alert.id, `Geriye dönük çıkış yapıldı: ${alert.plateNumber}`).catch(() => {});
            onResolved(alert.id);
          }}
        />
      )}
    </div>
  );
}
