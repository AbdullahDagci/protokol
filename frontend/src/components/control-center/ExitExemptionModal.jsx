import { useEffect, useMemo, useState } from 'react';
import { X, LogOut, Loader2, AlertTriangle, Shield } from 'lucide-react';
import api from '../../utils/api';

/**
 * Manuel çıkışta operatörün istisnai ücret uygulaması için modal.
 * - Normal → mevcut tutar
 * - Gazi → tam ücretsiz
 * - Şehit Yakını → ilk 120 dk ücretsiz
 *
 * Çıkış sırasında vehicleLog.notes'a append yapar, Payment kaydı
 * oluşturur (ücret 0 ise FREE yöntemiyle). FreePlate tablosuna yazmaz.
 */
export default function ExitExemptionModal({ vehicle, onClose, onDone, onSubmit }) {
  const [exemptionType, setExemptionType] = useState('NONE');
  const [exemptionNote, setExemptionNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);
  const [preview, setPreview] = useState(null); // { durationMinutes, normalAmount, gaziAmount, sehitYakiniAmount, alreadyFree, ... }
  const [previewLoading, setPreviewLoading] = useState(true);

  const showMsg = (type, text) => setMessage({ type, text });

  useEffect(() => {
    if (!vehicle?.id) { setPreviewLoading(false); return; }
    let cancelled = false;
    setPreviewLoading(true);
    api.vehicleExitPreview(vehicle.id)
      .then(data => { if (!cancelled) setPreview(data); })
      .catch(() => { if (!cancelled) setPreview(null); })
      .finally(() => { if (!cancelled) setPreviewLoading(false); });
    return () => { cancelled = true; };
  }, [vehicle?.id]);

  const durationMinutes = preview?.durationMinutes ?? (vehicle?.entryTime
    ? Math.max(0, Math.ceil((Date.now() - new Date(vehicle.entryTime).getTime()) / 60000))
    : 0);

  const estimatedAmount = useMemo(() => {
    if (!preview) return 0;
    if (exemptionType === 'NONE') return preview.normalAmount ?? 0;
    return preview.amountsByCode?.[exemptionType] ?? 0;
  }, [exemptionType, preview]);

  const exemptionTypes = preview?.exemptionTypes || [];

  const baseAmount = preview?.normalAmount ?? 0;
  const alreadyFree = preview?.alreadyFree === true;

  const handleSubmit = async () => {
    if (!vehicle?.id) return showMsg('error', 'Araç bilgisi eksik');
    setLoading(true);
    try {
      const exemptionPayload = {
        exemptionType: exemptionType === 'NONE' ? undefined : exemptionType,
        exemptionNote: exemptionNote.trim() || undefined,
      };
      let result;
      if (typeof onSubmit === 'function') {
        result = await onSubmit(exemptionPayload);
      } else {
        result = await api.manualPlateAction({
          plateNumber: vehicle.plateNumber,
          action: 'exit',
          cameraId: vehicle.cameraId || null,
          ...exemptionPayload,
        });
      }
      if (result?.requiresPayment) {
        // Ödeme gerekli — hemen parent'a dön, validatör akışı başlasın
        onDone?.(result);
      } else {
        showMsg('success', result?.message || 'Çıkış tamamlandı');
        setTimeout(() => onDone?.(result), 900);
      }
    } catch (err) {
      showMsg('error', err.message || 'İşlem başarısız');
    } finally {
      setLoading(false);
    }
  };

  const formattedDuration = (() => {
    const h = Math.floor(durationMinutes / 60);
    const m = durationMinutes % 60;
    if (h === 0) return `${m} dk`;
    if (m === 0) return `${h} saat`;
    return `${h} saat ${m} dk`;
  })();

  return (
    <div className="cc2-modal-overlay" onClick={onClose}>
      <div className="cc2-modal cc2-modal-wide" onClick={e => e.stopPropagation()}>
        <div className="cc2-modal-header">
          <div className="cc2-modal-title">
            <LogOut size={18} />
            <span>Manuel Çıkış</span>
          </div>
          <button className="cc2-modal-close" onClick={onClose}><X size={18} /></button>
        </div>

        <div className="cc2-modal-scroll">
        <div className="cc2-modal-alert-info" style={{ textAlign: 'center' }}>
          <div className="cc2-plate-display" style={{ marginBottom: 10 }}>{vehicle?.plateNumber}</div>
          <div className="cc2-modal-alert-meta" style={{ justifyContent: 'center' }}>
            <span>Giriş: {vehicle?.entryTime ? new Date(vehicle.entryTime).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '-'}</span>
            <span>Süre: {previewLoading ? '...' : formattedDuration}</span>
            <span>Normal: {previewLoading ? '...' : `₺${baseAmount.toFixed(2)}`}</span>
          </div>
        </div>

        {alreadyFree && (
          <div className="cc2-modal-msg cc2-modal-msg-info" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            Bu araç zaten abone veya ücretsiz — istisna seçimi bilgisel.
          </div>
        )}

        {message && (
          <div className={`cc2-modal-msg cc2-modal-msg-${message.type}`}>{message.text}</div>
        )}

        <div className="cc2-modal-actions">
          <h5><Shield size={14} /> İstisna Seçimi</h5>
          <div className="cc2-exemption-options" style={{ gridTemplateColumns: `repeat(${Math.min(exemptionTypes.length + 1, 4)}, 1fr)` }}>
            <label className={`cc2-exemption-option ${exemptionType === 'NONE' ? 'selected' : ''}`}>
              <input type="radio" name="exemption" value="NONE" checked={exemptionType === 'NONE'} onChange={() => setExemptionType('NONE')} disabled={loading} />
              <div>
                <div className="cc2-exemption-label">Normal ücret</div>
                <div className="cc2-exemption-desc">Tarifeye göre</div>
              </div>
            </label>
            {exemptionTypes.map(et => (
              <label key={et.id} className={`cc2-exemption-option ${exemptionType === et.code ? 'selected' : ''}`}>
                <input
                  type="radio"
                  name="exemption"
                  value={et.code}
                  checked={exemptionType === et.code}
                  onChange={() => setExemptionType(et.code)}
                  disabled={loading}
                />
                <div>
                  <div className="cc2-exemption-label">{et.label}</div>
                  <div className="cc2-exemption-desc">
                    {et.freeMinutes === 0 ? 'Tam ücretsiz' : `İlk ${et.freeMinutes} dk ücretsiz`}
                  </div>
                </div>
              </label>
            ))}
          </div>

          <div style={{ marginTop: 10 }}>
            <label className="cc2-modal-label">Açıklama / belge notu (opsiyonel)</label>
            <textarea
              value={exemptionNote}
              onChange={e => setExemptionNote(e.target.value)}
              placeholder="Belge referansı, TC no, not..."
              className="cc2-input cc2-modal-textarea"
              rows={2}
              maxLength={500}
              disabled={loading}
            />
          </div>

        </div>
        </div>

        <div className="cc2-modal-footer-sticky">
          <div className="cc2-exemption-total" style={{ marginTop: 0 }}>
            <span>Ödenecek tutar:</span>
            <strong>{previewLoading ? '...' : `₺${Number(estimatedAmount).toFixed(2)}`}</strong>
          </div>
          <div className="cc2-modal-btn-row">
            <button className="cc2-modal-btn" onClick={onClose} disabled={loading}>İptal</button>
            <button
              className="cc2-modal-btn cc2-modal-btn-danger"
              onClick={handleSubmit}
              disabled={loading}
              style={{ background: 'var(--accent-red)', color: '#fff' }}
            >
              {loading ? <Loader2 size={14} className="cc2-spin" /> : <LogOut size={14} />}
              Çıkış Yap
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
