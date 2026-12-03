import { CreditCard, X, RefreshCw } from 'lucide-react';

/**
 * Merkezi Ödeme Modal'ı — ANPR + Control Center BranchDetail ortak.
 *
 * Props:
 *   - exitResult: usePaymentFlow'dan gelen state
 *   - paymentElapsed: usePaymentFlow'dan
 *   - onClose: modal X
 *   - onRetry: "Tekrar Dene" — failed durumda
 *   - onIntervene: "Müdahale Et" — waiting durumda
 *   - formatDuration: (mins) => string (optional)
 */
export default function PaymentModal({ exitResult, paymentElapsed, onClose, onRetry, onIntervene, formatDuration }) {
  if (!exitResult?.vehicleLogId || !exitResult?.requiresPayment) return null;

  return (
    <div className="modal-overlay" style={{ zIndex: 100 }}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 420, textAlign: 'center' }}>
        <div className="modal-header" style={{ background: 'rgba(234,179,8,0.08)', borderBottom: '2px solid rgba(234,179,8,0.2)' }}>
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--accent-yellow)' }}>
            <CreditCard size={20} /> Ödeme
          </h3>
          <button className="modal-close" onClick={onClose} title="Kapat (ödeme arka planda devam eder)"><X size={18} /></button>
        </div>
        <div className="modal-body" style={{ padding: '24px 20px' }}>
          <div className="plate-badge" style={{ fontSize: 22, padding: '6px 20px', marginBottom: 12, display: 'inline-block' }}>
            {exitResult.plate}
          </div>
          <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 36, fontWeight: 800, color: 'var(--accent-yellow)', marginBottom: 4 }}>
            ₺{Number(exitResult.amount).toFixed(2)}
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 16 }}>
            {formatDuration && exitResult.duration ? formatDuration(exitResult.duration) : ''}
            {exitResult.entryTime && ` Giriş: ${new Date(exitResult.entryTime).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}`}
          </div>

          {exitResult.paymentStatus === 'waiting' && (
            <>
              <div style={{ padding: '16px', background: 'rgba(14,165,233,0.06)', borderRadius: 8, marginBottom: 12 }}>
                <CreditCard size={28} style={{ color: 'var(--accent-cyan)', marginBottom: 6 }} />
                <div style={{ color: 'var(--accent-cyan)', fontSize: 16, fontWeight: 700 }}>
                  Kartınızı Okutun...
                </div>
                {/* Deneme indicator (1/5, 2/5, ...) */}
                {exitResult.attempt && (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-cyan)' }}>
                      Deneme {exitResult.attempt.current} / {exitResult.attempt.total}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {Array.from({ length: exitResult.attempt.total }, (_, i) => (
                        <span
                          key={i}
                          style={{
                            width: 10, height: 10, borderRadius: '50%',
                            background: i < exitResult.attempt.current ? 'var(--accent-cyan)' : 'rgba(14,165,233,0.18)',
                            border: i === exitResult.attempt.current - 1 ? '2px solid var(--accent-cyan)' : '1px solid rgba(14,165,233,0.3)',
                            transition: 'all 0.2s',
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )}
                <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 20, fontWeight: 700, color: paymentElapsed >= 150 ? 'var(--accent-red)' : 'var(--text-secondary)', marginTop: 8 }}>
                  {Math.floor(paymentElapsed / 60)}:{String(paymentElapsed % 60).padStart(2, '0')}
                </div>
                {paymentElapsed >= 150 && <div style={{ fontSize: 10, color: 'var(--accent-red)', marginTop: 2 }}>Süre dolmak üzere</div>}
              </div>
              {!exitResult.hasExemption && onIntervene && (
                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button
                    type="button"
                    onClick={onIntervene}
                    style={{
                      padding: '8px 20px', fontSize: 13, fontWeight: 600,
                      background: 'rgba(100,116,139,0.1)', color: 'var(--text-secondary)',
                      border: '1px solid var(--border)', borderRadius: 6, cursor: 'pointer',
                      transition: 'all 0.15s', minWidth: 180,
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(100,116,139,0.18)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(100,116,139,0.1)'; }}
                  >
                    Müdahale Et
                  </button>
                </div>
              )}
              {exitResult.hasExemption && (
                <div style={{ fontSize: 11, color: '#a855f7', background: 'rgba(168,85,247,0.08)', padding: '6px 10px', borderRadius: 6, textAlign: 'center', marginTop: 6 }}>
                  İstisna uygulanmış — indirimli tutar
                </div>
              )}
            </>
          )}

          {exitResult.paymentStatus === 'completed' && (
            <div style={{ padding: '16px', background: 'rgba(34,197,94,0.08)', borderRadius: 8 }}>
              <div style={{ color: 'var(--accent-green)', fontSize: 20, fontWeight: 700 }}>Ödeme Başarılı ✓</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>Bariyer açılıyor...</div>
            </div>
          )}

          {exitResult.paymentStatus === 'failed' && (
            <div style={{ padding: '12px', background: 'rgba(248,113,113,0.08)', borderRadius: 8 }}>
              <div style={{ color: 'var(--accent-red)', fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                {exitResult.paymentError || 'Ödeme başarısız'}
              </div>
              {onRetry && (
                <button
                  className="btn btn-primary"
                  onClick={onRetry}
                  style={{ padding: '8px 16px', fontSize: 12, fontWeight: 600 }}
                >
                  <RefreshCw size={14} /> Tekrar Dene
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
