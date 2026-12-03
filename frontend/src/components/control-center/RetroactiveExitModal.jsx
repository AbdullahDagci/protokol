import { useEffect, useMemo, useState } from 'react';
import { X, LogOut, Loader2, AlertTriangle, Clock, Shield } from 'lucide-react';
import api from '../../utils/api';

/**
 * Giriş kaydı olmayan araç için geriye dönük giriş + çıkış modalı.
 */
export default function RetroactiveExitModal({ branchId, initialPlate, onClose, onDone }) {
  const [plate, setPlate] = useState((initialPlate || '').toUpperCase());
  // preset: quick option (dk), custom: { hours, minutes }
  const [mode, setMode] = useState('preset');
  const [presetMinutes, setPresetMinutes] = useState(null); // operatör seçene kadar null
  const [customHours, setCustomHours] = useState(0);
  const [customMinutes, setCustomMinutes] = useState(30);
  const [exemptionType, setExemptionType] = useState('NONE');
  const [exemptionNote, setExemptionNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);

  const showMsg = (type, text) => setMessage({ type, text });

  // Tarife bracket'leriyle uyumlu aralıklar — seçilen değer, aralığın üst sınırıdır
  const quickOptions = [
    { v: 15, label: '0–15 dk' },
    { v: 60, label: '15 dk–1 saat' },
    { v: 180, label: '1–3 saat' },
    { v: 360, label: '3–6 saat' },
    { v: 720, label: '6–12 saat' },
    { v: 1440, label: '12–24 saat' },
  ];

  const effectiveMinutes = mode === 'custom'
    ? Math.max(1, (parseInt(customHours, 10) || 0) * 60 + (parseInt(customMinutes, 10) || 0))
    : presetMinutes;

  const formattedDuration = useMemo(() => {
    const m = effectiveMinutes;
    if (!m || m < 1) return 'Süre seçilmedi';
    const h = Math.floor(m / 60);
    const mm = m % 60;
    if (h === 0) return `${mm} dk`;
    if (mm === 0) return `${h} saat`;
    return `${h} saat ${mm} dk`;
  }, [effectiveMinutes]);

  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    if (!branchId || !plate || plate.length < 3 || !effectiveMinutes) { setPreview(null); return; }
    let cancelled = false;
    setPreviewLoading(true);
    const handle = setTimeout(() => {
      api.vehicleRetroactivePreview({ branchId, plateNumber: plate, minutesBack: effectiveMinutes })
        .then(data => { if (!cancelled) setPreview(data); })
        .catch(() => { if (!cancelled) setPreview(null); })
        .finally(() => { if (!cancelled) setPreviewLoading(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [branchId, plate, effectiveMinutes]);

  const estimatedAmount = useMemo(() => {
    if (!preview) return 0;
    if (exemptionType === 'NONE') return preview.normalAmount ?? 0;
    return preview.amountsByCode?.[exemptionType] ?? 0;
  }, [exemptionType, preview]);

  const exemptionTypes = preview?.exemptionTypes || [];

  const handleSubmit = async () => {
    if (!plate || plate.trim().length < 3) return showMsg('error', 'Geçerli plaka giriniz');
    if (!effectiveMinutes || effectiveMinutes < 1) return showMsg('error', 'Süre seçiniz');
    if (effectiveMinutes > 48 * 60) return showMsg('error', 'Maksimum 48 saat geriye gidilebilir');

    setLoading(true);
    try {
      const cameras = await api.getCameras();
      const cam = (cameras || []).find(c => c.branchId === branchId && c.isActive);
      if (!cam) {
        setLoading(false);
        return showMsg('error', 'Şubenin aktif kamerası bulunamadı');
      }

      const payload = {
        plateNumber: plate.trim().toUpperCase(),
        action: 'retroactive-exit',
        cameraId: cam.id,
        entryAgeMinutes: effectiveMinutes,
        exemptionType: exemptionType === 'NONE' ? undefined : exemptionType,
        exemptionNote: exemptionNote.trim() || undefined,
      };
      const result = await api.manualPlateAction(payload);
      if (result?.requiresPayment) {
        onDone?.(result);
      } else {
        showMsg('success', result.message || 'Çıkış tamamlandı');
        setTimeout(() => onDone?.(result), 900);
      }
    } catch (err) {
      showMsg('error', err.message || 'İşlem başarısız');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="cc2-modal-overlay" onClick={onClose}>
      <div className="cc2-modal cc2-modal-wide" onClick={e => e.stopPropagation()}>
        <div className="cc2-modal-header">
          <div className="cc2-modal-title">
            <Clock size={18} />
            <span>Geriye Dönük Çıkış</span>
          </div>
          <button className="cc2-modal-close" onClick={onClose}><X size={18} /></button>
        </div>

        <div className="cc2-modal-scroll">
          {message && (
            <div className={`cc2-modal-msg cc2-modal-msg-${message.type}`}>{message.text}</div>
          )}

          <div className="cc2-modal-actions">
            {initialPlate ? (
              <div className="cc2-modal-alert-info" style={{ textAlign: 'center' }}>
                <div className="cc2-plate-display" style={{ marginBottom: 8 }}>{plate}</div>
                <div className="cc2-modal-alert-meta" style={{ justifyContent: 'center' }}>
                  <span>Bu plaka için giriş kaydı yok — geriye dönük oluşturulacak</span>
                </div>
              </div>
            ) : (
              <>
                <label className="cc2-modal-label">Plaka</label>
                <input
                  type="text"
                  value={plate}
                  onChange={e => setPlate(e.target.value.toUpperCase())}
                  placeholder="25 AAA 001"
                  className="cc2-input"
                  disabled={loading}
                />
              </>
            )}

            <h5 style={{ marginTop: 10 }}><Clock size={14} /> Tahmini Giriş Süresi</h5>

            {/* Mode toggle */}
            <div className="cc2-toggle-row">
              <button
                type="button"
                className={`cc2-toggle-btn ${mode === 'preset' ? 'active' : ''}`}
                onClick={() => setMode('preset')}
                disabled={loading}
              >
                Hazır süreler
              </button>
              <button
                type="button"
                className={`cc2-toggle-btn ${mode === 'custom' ? 'active' : ''}`}
                onClick={() => setMode('custom')}
                disabled={loading}
              >
                Özel süre
              </button>
            </div>

            {mode === 'preset' ? (
              <div className="cc2-quick-time-grid">
                {quickOptions.map(opt => (
                  <button
                    key={opt.v}
                    type="button"
                    className={`cc2-quick-time ${presetMinutes === opt.v ? 'selected' : ''}`}
                    onClick={() => setPresetMinutes(opt.v)}
                    disabled={loading}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="cc2-time-inputs">
                <div className="cc2-time-input-group">
                  <input
                    type="number"
                    min={0}
                    max={48}
                    value={customHours}
                    onChange={e => setCustomHours(e.target.value)}
                    className="cc2-input cc2-time-input"
                    disabled={loading}
                  />
                  <span className="cc2-time-suffix">saat</span>
                </div>
                <div className="cc2-time-input-group">
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={customMinutes}
                    onChange={e => setCustomMinutes(e.target.value)}
                    className="cc2-input cc2-time-input"
                    disabled={loading}
                  />
                  <span className="cc2-time-suffix">dakika</span>
                </div>
              </div>
            )}

            <div className="cc2-time-summary">
              Seçilen süre: <strong>{formattedDuration}</strong>
            </div>

            <h5 style={{ marginTop: 10 }}><Shield size={14} /> İstisna Seçimi</h5>
            <div className="cc2-exemption-options" style={{ gridTemplateColumns: `repeat(${Math.min(exemptionTypes.length + 1, 4)}, 1fr)` }}>
              <label className={`cc2-exemption-option ${exemptionType === 'NONE' ? 'selected' : ''}`}>
                <input type="radio" name="retro-exemption" value="NONE" checked={exemptionType === 'NONE'} onChange={() => setExemptionType('NONE')} disabled={loading} />
                <div>
                  <div className="cc2-exemption-label">Normal</div>
                  <div className="cc2-exemption-desc">Tarifeye göre</div>
                </div>
              </label>
              {exemptionTypes.map(et => (
                <label key={et.id} className={`cc2-exemption-option ${exemptionType === et.code ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name="retro-exemption"
                    value={et.code}
                    checked={exemptionType === et.code}
                    onChange={() => setExemptionType(et.code)}
                    disabled={loading}
                  />
                  <div>
                    <div className="cc2-exemption-label">{et.label}</div>
                    <div className="cc2-exemption-desc">
                      {et.freeMinutes === 0 ? 'Tam ücretsiz' : `İlk ${et.freeMinutes} dk`}
                    </div>
                  </div>
                </label>
              ))}
            </div>

            <label className="cc2-modal-label" style={{ marginTop: 10 }}>Açıklama (opsiyonel)</label>
            <textarea
              value={exemptionNote}
              onChange={e => setExemptionNote(e.target.value)}
              placeholder="Belge referansı veya not..."
              className="cc2-input cc2-modal-textarea"
              rows={1}
              maxLength={500}
              disabled={loading}
              style={{ minHeight: 36 }}
            />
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
              disabled={loading || plate.trim().length < 3}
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
