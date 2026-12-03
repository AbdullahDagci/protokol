import { useEffect, useRef } from 'react';
import { Ban, X, ShieldAlert, ShieldCheck } from 'lucide-react';

/**
 * Kara liste alarm modali — giris kamerasinda kara listedeki plaka algilandiginda acilir.
 *
 * Props:
 *  - alert: { plateNumber, branchName, gateName, cameraName, photoUrl, reason, notes, isGlobal, blacklistId, cameraId, timestamp }
 *  - canSeeReason: boolean — sadece ADMIN/MANAGER true (operator gormez)
 *  - onOverride: () => Promise — "Manuel Ac" butonu
 *  - onReject: () => void — "Reddet" butonu (modali kapat)
 */
export default function BlacklistAlertModal({ alert, canSeeReason, onOverride, onReject, overrideLabel = 'Manuel Aç (kayda geçer)', rejectLabel = 'Reddet (kapalı tut)', headerText = 'KARA LİSTEDEKİ ARAÇ' }) {
  const audioRef = useRef(null);

  useEffect(() => {
    // Browser bell — sade WebAudio bip
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const playBeep = (freq, dur, delay) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'square';
        o.frequency.value = freq;
        o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.18, ctx.currentTime + delay);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + dur);
        o.start(ctx.currentTime + delay);
        o.stop(ctx.currentTime + delay + dur);
      };
      // 3 hizli bip
      playBeep(880, 0.18, 0);
      playBeep(880, 0.18, 0.25);
      playBeep(880, 0.35, 0.5);
    } catch (_) {}
  }, [alert?.blacklistId]);

  if (!alert) return null;

  const photoUrl = alert.photoUrl ? (alert.photoUrl.startsWith('http') ? alert.photoUrl : alert.photoUrl) : null;

  return (
    <div className="modal-overlay" style={{ zIndex: 2000, background: 'rgba(0,0,0,0.7)', animation: 'fadeIn 0.15s' }}>
      <audio ref={audioRef} />
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--bg-card)',
          border: '3px solid var(--accent-red)',
          borderRadius: 12,
          width: '94vw', maxWidth: 720,
          boxShadow: '0 0 40px rgba(239,68,68,0.5)',
          overflow: 'hidden',
        }}
      >
        <div style={{ background: 'linear-gradient(90deg, #b91c1c, #ef4444)', padding: '14px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Ban size={28} color="white" />
            <div>
              <div style={{ color: 'white', fontWeight: 800, fontSize: 18, letterSpacing: 0.5 }}>{headerText}</div>
              <div style={{ color: 'rgba(255,255,255,0.9)', fontSize: 12, fontWeight: 600 }}>
                {alert.branchName}{alert.gateName ? ` — ${alert.gateName}` : ''}{alert.cameraName ? ` (${alert.cameraName})` : ''}
              </div>
            </div>
          </div>
          <button onClick={onReject} title="Kapat (bariyer kapali kalir)" style={{ background: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: 6, padding: 6, cursor: 'pointer' }}>
            <X size={18} color="white" />
          </button>
        </div>

        <div style={{ padding: 20 }}>
          <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
            {photoUrl && (
              <div style={{ flexShrink: 0 }}>
                <img src={photoUrl} alt="Plaka" style={{ width: 240, height: 180, objectFit: 'cover', borderRadius: 8, border: '2px solid var(--border)' }} />
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4, textAlign: 'center' }}>Anlık kamera görüntüsü</div>
              </div>
            )}
            <div style={{ flex: 1 }}>
              <div style={{ display: 'inline-block', background: 'rgba(239,68,68,0.15)', border: '2px solid var(--accent-red)', borderRadius: 8, padding: '8px 18px', marginBottom: 12 }}>
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 28, fontWeight: 800, color: 'var(--accent-red)', letterSpacing: 1 }}>
                  {alert.plateNumber}
                </span>
              </div>

              <div style={{ marginBottom: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Kapsam:</span>{' '}
                {alert.isGlobal
                  ? <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-red)' }}>GLOBAL (tüm şubeler)</span>
                  : <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-yellow)' }}>{alert.branchName}</span>
                }
              </div>

              {alert.reason && (
                <div style={{ marginBottom: 10, padding: '10px 12px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.35)', borderLeft: '4px solid var(--accent-red)', borderRadius: 6 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-red)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>SEBEP</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.3 }}>{alert.reason}</div>
                </div>
              )}
              {alert.notes && (
                <div style={{ marginBottom: 8, padding: '10px 12px', background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.35)', borderLeft: '4px solid var(--accent-yellow)', borderRadius: 6 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent-yellow)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>NOT</div>
                  <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', lineHeight: 1.4 }}>{alert.notes}</div>
                </div>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
            <button
              onClick={onReject}
              style={{
                padding: '10px 18px', fontSize: 13, fontWeight: 600,
                background: 'rgba(100,116,139,0.15)', color: 'var(--text-primary)',
                border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 6,
              }}
            >
              <ShieldCheck size={14} /> {rejectLabel}
            </button>
            <button
              onClick={onOverride}
              style={{
                padding: '10px 18px', fontSize: 13, fontWeight: 700,
                background: 'rgba(234,179,8,0.18)', color: 'var(--accent-yellow)',
                border: '2px solid var(--accent-yellow)', borderRadius: 6, cursor: 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 6,
              }}
            >
              <ShieldAlert size={14} /> {overrideLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
