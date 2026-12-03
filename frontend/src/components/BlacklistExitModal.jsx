import { useEffect, useMemo, useState } from 'react';
import { Ban, X, ShieldAlert, ShieldCheck, CreditCard, AlertCircle } from 'lucide-react';

/**
 * Kara liste cikis alarmi modali — operator borc ekleyip odeme baslatir.
 *
 * Props:
 *  - alert: { vehicleLogId, plateNumber, branchName, gateName, cameraName, cameraId,
 *             amount (orijinal ucret), duration, entryTime,
 *             reason, notes, isGlobal, blacklistId,
 *             pastDebts: [{id, amount, entryTime, exitTime, duration, notes}],
 *             pastDebtTotal }
 *  - onSubmit: ({ pastDebtIds, extraDebt, debtReason }) => Promise
 *  - onCancel: () => void
 */
export default function BlacklistExitModal({ alert, onSubmit, onCancel }) {
  const [selectedDebts, setSelectedDebts] = useState(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const playBeep = (freq, dur, delay) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'square'; o.frequency.value = freq;
        o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.18, ctx.currentTime + delay);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + dur);
        o.start(ctx.currentTime + delay); o.stop(ctx.currentTime + delay + dur);
      };
      playBeep(880, 0.18, 0);
      playBeep(880, 0.18, 0.25);
      playBeep(880, 0.35, 0.5);
    } catch (_) {}
  }, [alert?.vehicleLogId]);

  const selectedDebtSum = useMemo(() => {
    return (alert?.pastDebts || [])
      .filter(d => selectedDebts.has(d.id))
      .reduce((s, d) => s + Number(d.amount || 0), 0);
  }, [alert, selectedDebts]);

  const total = Number(alert?.amount || 0) + selectedDebtSum;

  if (!alert) return null;

  const toggleDebt = (id) => {
    const next = new Set(selectedDebts);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelectedDebts(next);
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSubmit({
        pastDebtIds: Array.from(selectedDebts),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-overlay" style={{ zIndex: 2000, background: 'rgba(0,0,0,0.7)' }}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--bg-card)',
          border: '3px solid var(--accent-red)',
          borderRadius: 12,
          width: '94vw', maxWidth: 720,
          maxHeight: '92vh',
          overflow: 'auto',
          boxShadow: '0 0 40px rgba(239,68,68,0.5)',
        }}
      >
        <div style={{ background: 'linear-gradient(90deg, #b91c1c, #ef4444)', padding: '14px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'sticky', top: 0, zIndex: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Ban size={28} color="white" />
            <div>
              <div style={{ color: 'white', fontWeight: 800, fontSize: 18, letterSpacing: 0.5 }}>KARA LİSTE — ÇIKIŞ</div>
              <div style={{ color: 'rgba(255,255,255,0.9)', fontSize: 12, fontWeight: 600 }}>
                {alert.branchName}{alert.gateName ? ` — ${alert.gateName}` : ''}{alert.cameraName ? ` (${alert.cameraName})` : ''}
              </div>
            </div>
          </div>
          <button onClick={onCancel} title="Kapat" style={{ background: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: 6, padding: 6, cursor: 'pointer' }}>
            <X size={18} color="white" />
          </button>
        </div>

        <div style={{ padding: 20 }}>
          <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', marginBottom: 14 }}>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'inline-block', background: 'rgba(239,68,68,0.15)', border: '2px solid var(--accent-red)', borderRadius: 8, padding: '8px 18px', marginBottom: 12 }}>
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 28, fontWeight: 800, color: 'var(--accent-red)', letterSpacing: 1 }}>
                  {alert.plateNumber}
                </span>
              </div>

              <div style={{ marginBottom: 6 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Kapsam:</span>{' '}
                {alert.isGlobal
                  ? <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-red)' }}>GLOBAL</span>
                  : <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-yellow)' }}>{alert.branchName}</span>
                }
              </div>
            </div>
          </div>

          {/* Sebep + Not — belirgin */}
          {alert.reason && (
            <div style={{ marginBottom: 10, padding: '10px 12px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.35)', borderLeft: '4px solid var(--accent-red)', borderRadius: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-red)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>SEBEP</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.3 }}>{alert.reason}</div>
            </div>
          )}
          {alert.notes && (
            <div style={{ marginBottom: 14, padding: '10px 12px', background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.35)', borderLeft: '4px solid var(--accent-yellow)', borderRadius: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-yellow)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>NOT</div>
              <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', lineHeight: 1.4 }}>{alert.notes}</div>
            </div>
          )}

          {/* Mevcut çıkış ücreti */}
          <div style={{ padding: '14px 18px', background: 'rgba(14,165,233,0.08)', border: '2px solid rgba(14,165,233,0.4)', borderRadius: 10, marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent-cyan)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>Bu çıkış için ücret</div>
              <div style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 600 }}>
                {alert.duration ? <>{alert.duration} dk</> : '—'}
                {alert.entryTime && <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}> · Giriş: {new Date(alert.entryTime).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}</span>}
              </div>
            </div>
            <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 28, fontWeight: 800, color: 'var(--accent-cyan)' }}>
              ₺{Number(alert.amount || 0).toFixed(2)}
            </div>
          </div>

          {/* Geçmiş borçlar listesi */}
          {alert.pastDebts && alert.pastDebts.length > 0 && (
            <div style={{ marginBottom: 14, padding: '14px 16px', background: 'rgba(234,179,8,0.08)', border: '2px solid rgba(234,179,8,0.45)', borderRadius: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, color: 'var(--accent-yellow)', fontWeight: 800, fontSize: 16, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                <AlertCircle size={20} /> GEÇMİŞ BORÇLAR ({alert.pastDebts.length} kayıt · toplam ₺{Number(alert.pastDebtTotal || 0).toFixed(2)})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {alert.pastDebts.map(d => {
                  const checked = selectedDebts.has(d.id);
                  return (
                    <label key={d.id} style={{
                      display: 'flex', alignItems: 'center', gap: 14,
                      padding: '12px 14px', borderRadius: 8, cursor: 'pointer',
                      background: checked ? 'rgba(234,179,8,0.18)' : 'var(--bg-card)',
                      border: `2px solid ${checked ? 'var(--accent-yellow)' : 'var(--border)'}`,
                      transition: 'all 0.15s',
                    }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleDebt(d.id)} style={{ accentColor: 'var(--accent-yellow)', width: 22, height: 22, flexShrink: 0 }} />
                      <div style={{ flex: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                        <div style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 600 }}>
                          {d.exitTime ? new Date(d.exitTime).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                          {d.duration ? <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}> · {d.duration} dk</span> : ''}
                        </div>
                        <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 22, fontWeight: 800, color: checked ? 'var(--accent-yellow)' : 'var(--text-muted)' }}>
                          ₺{Number(d.amount || 0).toFixed(2)}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Toplam */}
          <div style={{
            padding: '18px 22px', background: 'rgba(14,165,233,0.12)', border: '3px solid var(--accent-cyan)', borderRadius: 12,
            display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18,
            boxShadow: '0 0 20px rgba(14,165,233,0.15)',
          }}>
            <div>
              <div style={{ fontSize: 14, color: 'var(--accent-cyan)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 }}>TOPLAM TUTAR</div>
              <div style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 600 }}>
                ₺{Number(alert.amount || 0).toFixed(2)}<span style={{ color: 'var(--text-muted)', fontWeight: 500 }}> (bu çıkış)</span>
                {selectedDebtSum > 0 && <> + ₺{selectedDebtSum.toFixed(2)}<span style={{ color: 'var(--text-muted)', fontWeight: 500 }}> (geçmiş borç)</span></>}
              </div>
            </div>
            <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 42, fontWeight: 900, color: 'var(--accent-cyan)', lineHeight: 1 }}>
              ₺{total.toFixed(2)}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            <button
              onClick={onCancel}
              disabled={submitting}
              style={{
                padding: '10px 18px', fontSize: 13, fontWeight: 600,
                background: 'rgba(100,116,139,0.15)', color: 'var(--text-primary)',
                border: '1px solid var(--border)', borderRadius: 6, cursor: submitting ? 'not-allowed' : 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 6, opacity: submitting ? 0.5 : 1,
              }}
            >
              <ShieldCheck size={14} /> İptal
            </button>
            <button
              onClick={handleSubmit}
              disabled={submitting || total <= 0}
              style={{
                padding: '10px 22px', fontSize: 14, fontWeight: 700,
                background: 'rgba(14,165,233,0.18)', color: 'var(--accent-cyan)',
                border: '2px solid var(--accent-cyan)', borderRadius: 6,
                cursor: submitting ? 'not-allowed' : 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 6,
                opacity: (submitting || total <= 0) ? 0.5 : 1,
              }}
            >
              <CreditCard size={16} /> {submitting ? 'Gönderiliyor...' : `Ödeme Gönder ₺${total.toFixed(2)}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
