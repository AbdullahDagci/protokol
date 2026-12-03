import { Car, AlertTriangle, Eye, Wifi, WifiOff } from 'lucide-react';

export default function BranchCard({ branch, onClick }) {
  const occupancyPercent = branch.capacity > 0 ? Math.round((branch.occupied / branch.capacity) * 100) : 0;

  // Sadece progress bar rengi için doluluk seviyesi
  const progressColor = occupancyPercent > 85 ? '#ef4444'
    : occupancyPercent > 60 ? '#eab308'
    : occupancyPercent > 30 ? '#22c55e'
    : '#38bdf8';

  const hasAlert = (branch.alertCount || 0) > 0;

  // Kamera online durumu
  const onlineCameras = branch.cameras?.filter(c => c.isOnline === true).length || 0;
  const totalCameras = branch.cameras?.length || 0;
  const allOnline = totalCameras > 0 && onlineCameras === totalCameras;

  return (
    <div
      className={`cc2-card ${hasAlert ? 'has-alert' : ''}`}
      onClick={() => onClick?.(branch)}
    >
      {/* Header */}
      <div className="cc2-card-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Car size={15} style={{ color: 'var(--text-muted)' }} />
          <div className="cc2-card-name">{branch.name}</div>
        </div>
        <div className="cc2-card-status-dots">
          {totalCameras > 0 && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 3,
              fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 6,
              background: allOnline ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
              color: allOnline ? '#22c55e' : '#ef4444',
            }}>
              {allOnline ? <Wifi size={10} /> : <WifiOff size={10} />}
              {onlineCameras}/{totalCameras}
            </span>
          )}
          {hasAlert && (
            <span className="cc2-card-alert-tag">
              <AlertTriangle size={10} />
              {branch.alertCount}
            </span>
          )}
        </div>
      </div>

      {/* Body — Doluluk */}
      <div className="cc2-card-body">
        <div className="cc2-card-row">
          <span className="cc2-card-count">{branch.occupied} / {branch.capacity}</span>
          <span className="cc2-card-pct" style={{ color: progressColor }}>{occupancyPercent}%</span>
        </div>
        <div className="cc2-card-progress">
          <div className="cc2-card-progress-fill" style={{ width: `${Math.min(occupancyPercent, 100)}%`, background: progressColor }} />
        </div>
      </div>

      {/* Footer */}
      <div className="cc2-card-footer">
        <span className="cc2-card-last">
          {branch.lastEvent ? (
            <>
              <span className="cc2-mono" style={{ fontWeight: 600, fontSize: 11 }}>{branch.lastEvent.plateNumber}</span>
              {' '}
              <span style={{
                fontSize: 9, padding: '1px 4px', borderRadius: 3, fontWeight: 600,
                background: branch.lastEvent.status === 'PARKED' ? 'rgba(56,189,248,0.12)' : 'rgba(34,197,94,0.12)',
                color: branch.lastEvent.status === 'PARKED' ? '#38bdf8' : '#22c55e',
              }}>
                {branch.lastEvent.status === 'PARKED' ? 'GİRİŞ' : 'ÇIKIŞ'}
              </span>
            </>
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>--</span>
          )}
        </span>
        <div className="cc2-card-actions" onClick={e => e.stopPropagation()}>
          <button className="cc2-card-btn" title="Detay" onClick={() => onClick?.(branch)}>
            <Eye size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}
