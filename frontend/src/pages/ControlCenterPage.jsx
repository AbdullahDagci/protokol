import { useState, useEffect } from 'react';
import { useControlCenter } from '../hooks/useControlCenter';
import { useAuth } from '../hooks/useAuth';
import BranchGrid from '../components/control-center/BranchGrid';
import BranchDetail from '../components/control-center/BranchDetail';
import AlertPanel from '../components/control-center/AlertPanel';
import OnlineOperators from '../components/control-center/OnlineOperators';
import { Loader2, Building2, Car, TrendingUp, LogIn, Banknote, ShieldAlert } from 'lucide-react';

export default function ControlCenterPage() {
  const {
    branches,
    alerts,
    events,
    onlineOperators,
    loading,
    connected,
    claimAlert,
    resolveAlert,
    retryPayment,
    removeAlert,
    lastAlertEvent,
  } = useControlCenter();
  const { user } = useAuth();

  const [focusBranch, setFocusBranch] = useState(null);
  const [time, setTime] = useState(new Date());

  useEffect(() => {
    const iv = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);

  // ESC ile geri don
  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape' && focusBranch) setFocusBranch(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [focusBranch]);

  // focusBranch verisi guncelleme
  useEffect(() => {
    if (focusBranch) {
      const updated = branches.find(b => b.id === focusBranch.id);
      if (updated) setFocusBranch(updated);
    }
  }, [branches]);

  if (loading) {
    return (
      <div className="cc2-loading">
        <Loader2 size={32} className="cc2-spin" />
        <span>Kontrol Merkezi yükleniyor...</span>
      </div>
    );
  }

  // İstatistikler
  const totalCapacity = branches.reduce((s, b) => s + b.capacity, 0);
  const totalOccupied = branches.reduce((s, b) => s + b.occupied, 0);
  const avgOccupancy = totalCapacity > 0 ? Math.round((totalOccupied / totalCapacity) * 100) : 0;
  const todayEntries = events.filter(e => e.type === 'entry').length;
  const todayRevenue = events.filter(e => e.type === 'payment' && e.amount).reduce((s, e) => s + (e.amount || 0), 0);
  const alertCount = alerts.length;

  return (
    <div className="cc2-root">
      {/* HEADER — sadece şube listesi görünümünde */}
      {!focusBranch && (
        <div className="cc2-header">
          <div className="cc2-header-left">
            <span className="cc2-title"><span className="cc2-title-accent">ParkNet</span> Kontrol Merkezi</span>
            <div className="cc2-live-badge">
              <span className="cc2-live-dot" />
              CANLI İZLEME
            </div>
          </div>
          <div className="cc2-header-right">
            <OnlineOperators operators={onlineOperators} currentUser={user} />
            <span className="cc2-clock">{time.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</span>
          </div>
        </div>
      )}

      {/* MAIN CONTENT */}
      <div className="cc2-main">
        {/* LEFT: GRID + EVENT FEED */}
        <div className="cc2-grid-area">
          {focusBranch ? (
            <BranchDetail
              branch={focusBranch}
              events={events}
              onBack={() => setFocusBranch(null)}
            />
          ) : (
            <>
              <div className="cc2-grid-header">
                <h3>Şube Durumu</h3>
              </div>
              <BranchGrid branches={branches} onSelectBranch={setFocusBranch} />
              <div style={{ marginTop: 14 }}>
                <AlertPanel alerts={alerts} onClaim={claimAlert} onRemoveAlert={removeAlert} lastAlertEvent={lastAlertEvent} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
