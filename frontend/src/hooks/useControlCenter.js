import { useState, useEffect, useCallback, useRef } from 'react';
import { useSocket } from './useSocket';
import api from '../utils/api';

const MAX_EVENTS = 200;

export function useControlCenter() {
  const { socket, connected, joinControlCenter, leaveControlCenter } = useSocket();
  const [branches, setBranches] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [events, setEvents] = useState([]);
  const [onlineOperators, setOnlineOperators] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastAlertEvent, setLastAlertEvent] = useState(null);
  const joinedRef = useRef(false);
  const branchesRef = useRef([]);

  // branchesRef'i güncel tut (socket handler'larında closure sorunu yaşamamak için)
  useEffect(() => { branchesRef.current = branches; }, [branches]);

  // Kontrol merkezi room'una katıl
  useEffect(() => {
    if (!socket || !connected) return;
    joinControlCenter();
    joinedRef.current = true;
    return () => {
      if (joinedRef.current) {
        leaveControlCenter();
        joinedRef.current = false;
      }
    };
  }, [socket, connected, joinControlCenter, leaveControlCenter]);

  // İlk veri yükleme
  useEffect(() => {
    async function load() {
      try {
        const [overviewData, alertsData] = await Promise.all([
          api.getControlCenterOverview(),
          api.getControlCenterAlerts(),
        ]);
        setBranches(overviewData);
        setAlerts(alertsData);
      } catch (err) {
        console.error('[KontrolMerkezi] Veri yükleme hatası:', err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  // Overview'ı periyodik yenile (60sn — kaçan event'ler için yedek)
  useEffect(() => {
    const iv = setInterval(async () => {
      try {
        const data = await api.getControlCenterOverview();
        setBranches(data);
      } catch (_) {}
    }, 60000);
    return () => clearInterval(iv);
  }, []);

  // Socket event'leri dinle
  useEffect(() => {
    if (!socket) return;

    const addEvent = (evt) => {
      setEvents(prev => [evt, ...prev].slice(0, MAX_EVENTS));
    };

    // branchId'den branchName bul (socket data'da yoksa fallback)
    const getBranchName = (data) => data.branchName || branchesRef.current.find(b => b.id === data.branchId)?.name || '';

    const onVehicleEntry = (data) => {
      addEvent({ id: `entry-${Date.now()}`, type: 'entry', plateNumber: data.plateNumber, branchId: data.branchId, branchName: data.branchName, time: new Date().toISOString() });
      // Doluluk güncelle
      setBranches(prev => prev.map(b => b.id === data.branchId ? { ...b, occupied: b.occupied + 1 } : b));
    };

    const onVehicleExit = (data) => {
      addEvent({ id: `exit-${Date.now()}`, type: 'exit', plateNumber: data.plateNumber, branchId: data.branchId, branchName: data.branchName, amount: data.amount, time: new Date().toISOString() });
      setBranches(prev => prev.map(b => b.id === data.branchId ? { ...b, occupied: Math.max(0, b.occupied - 1) } : b));
    };

    const onPaymentCompleted = (data) => {
      addEvent({ id: `payment-${Date.now()}`, type: 'payment', plateNumber: data.plateNumber, branchId: data.branchId, amount: data.amount, time: new Date().toISOString() });
    };

    const onPaymentFailed = (data) => {
      console.log('[DEBUG] onPaymentFailed data:', data);
      // Operatör müdahalesi ile iptal ise → alert/sound oluşturma
      if (data.paused) { console.log('[DEBUG] paused flag geldi, alert oluşturulmadı'); return; }
      addEvent({ id: `pay-fail-${Date.now()}`, type: 'payment-failed', plateNumber: data.plateNumber, branchId: data.branchId, amount: data.amount, error: data.error, time: new Date().toISOString() });
      // Ödeme başarısız → alert paneline de düşür (server-side alert oluşturma başarısız olsa bile operatör görsün)
      const fallbackAlert = {
        id: `pf-${Date.now()}`,
        branchId: data.branchId,
        branchName: data.branchName,
        type: 'PAYMENT_FAILED',
        severity: 'CRITICAL',
        title: `Ödeme başarısız: ${data.plateNumber || '?'} (₺${data.amount || 0})`,
        details: { error: data.error },
        plateNumber: data.plateNumber,
        status: 'OPEN',
        createdAt: new Date().toISOString(),
      };
      // Aynı plaka için zaten alert varsa güncelle (branchName, cameraId gibi yeni veriler)
      setAlerts(prev => {
        const existingIdx = prev.findIndex(a => a.type === 'PAYMENT_FAILED' && a.plateNumber === data.plateNumber && a.status === 'OPEN');
        if (existingIdx >= 0) {
          const updated = [...prev];
          updated[existingIdx] = { ...prev[existingIdx], ...fallbackAlert, id: prev[existingIdx].id };
          return updated;
        }
        return [fallbackAlert, ...prev];
      });
      // Her event'te ses tetikle (duplicate olsa bile)
      setLastAlertEvent({ alert: fallbackAlert, timestamp: Date.now() });
      setBranches(prev => prev.map(b => b.id === data.branchId ? { ...b, alertCount: (b.alertCount || 0) + 1 } : b));
    };

    const onBarrierError = (data) => {
      addEvent({ id: `barrier-${Date.now()}`, type: 'barrier-error', plateNumber: data.plateNumber, branchId: data.branchId, cameraName: data.cameraName, direction: data.direction, time: new Date().toISOString() });
      // Bariyer hatası → alert paneline de düşür
      const fallbackAlert = {
        id: `be-${Date.now()}`,
        branchId: data.branchId,
        branchName: getBranchName(data),
        type: 'BARRIER_ERROR',
        severity: 'CRITICAL',
        title: `Bariyer hatası: ${data.plateNumber || '?'} (${data.cameraName || '?'})`,
        details: { direction: data.direction, vehicleLogId: data.vehicleLogId },
        plateNumber: data.plateNumber,
        cameraId: data.cameraId,
        gateId: data.gateId,
        status: 'OPEN',
        createdAt: new Date().toISOString(),
      };
      setAlerts(prev => {
        const existingIdx = prev.findIndex(a => a.type === 'BARRIER_ERROR' && a.plateNumber === data.plateNumber && a.status === 'OPEN');
        if (existingIdx >= 0) {
          // Mevcut alert'i yeni verilerle güncelle (cameraId, gateId vs.)
          const updated = [...prev];
          updated[existingIdx] = { ...prev[existingIdx], ...fallbackAlert, id: prev[existingIdx].id };
          return updated;
        }
        return [fallbackAlert, ...prev];
      });
      setLastAlertEvent({ alert: fallbackAlert, timestamp: Date.now() });
      setBranches(prev => prev.map(b => b.id === data.branchId ? { ...b, alertCount: (b.alertCount || 0) + 1 } : b));
    };

    const onEntryDenied = (data) => {
      addEvent({ id: `denied-${Date.now()}`, type: 'denied', plateNumber: data.plateNumber, branchId: data.branchId, branchName: getBranchName(data), time: new Date().toISOString() });
      const fallbackAlert = {
        id: `ed-${Date.now()}`,
        branchId: data.branchId,
        branchName: getBranchName(data),
        type: 'ENTRY_DENIED',
        severity: 'WARNING',
        title: `Giriş reddedildi: ${data.plateNumber || '?'} (${getBranchName(data)})`,
        details: { reason: data.reason },
        plateNumber: data.plateNumber,
        status: 'OPEN',
        createdAt: new Date().toISOString(),
      };
      setAlerts(prev => {
        const existingIdx = prev.findIndex(a => a.type === 'ENTRY_DENIED' && a.plateNumber === data.plateNumber && a.status === 'OPEN');
        if (existingIdx >= 0) {
          const updated = [...prev];
          updated[existingIdx] = { ...prev[existingIdx], ...fallbackAlert, id: prev[existingIdx].id };
          return updated;
        }
        return [fallbackAlert, ...prev];
      });
      setLastAlertEvent({ alert: fallbackAlert, timestamp: Date.now() });
      setBranches(prev => prev.map(b => b.id === data.branchId ? { ...b, alertCount: (b.alertCount || 0) + 1 } : b));
    };

    const onPlateUnreadable = (data) => {
      addEvent({ id: `plate-${Date.now()}`, type: 'plate-unreadable', branchId: data.branchId, cameraName: data.cameraName, time: new Date().toISOString() });
    };

    const onOccupancyUpdate = (data) => {
      // Tam yenile
      api.getControlCenterOverview().then(d => setBranches(d)).catch(() => {});
    };

    // Alert event'leri
    const onOperatorAlert = (alert) => {
      let isNew = false;
      setAlerts(prev => {
        // Fallback alert zaten eklenmişse, onu DB kaydıyla değiştir (id güncelleme)
        const fallbackIdx = prev.findIndex(a =>
          a.type === alert.type && a.plateNumber === alert.plateNumber && a.status === 'OPEN' && (a.id.startsWith('pf-') || a.id.startsWith('be-') || a.id.startsWith('ed-'))
        );
        if (fallbackIdx >= 0) {
          const updated = [...prev];
          updated[fallbackIdx] = alert;
          return updated;
        }
        // Zaten aynı id ile listede varsa güncelleme — ses çalma
        const existingIdx = prev.findIndex(a => a.id === alert.id);
        if (existingIdx >= 0) {
          const updated = [...prev];
          updated[existingIdx] = alert;
          return updated;
        }
        isNew = true;
        return [alert, ...prev];
      });
      // Sadece gerçekten yeni alert ise ses tetikle (duplicate güncelleme değilse)
      if (isNew) {
        setLastAlertEvent({ alert, timestamp: Date.now() });
      }
      setBranches(prev => prev.map(b => b.id === alert.branchId ? { ...b, alertCount: (b.alertCount || 0) + 1 } : b));
    };

    const onAlertClaimed = ({ alertId, claimedBy, claimedByName }) => {
      setAlerts(prev => prev.map(a => a.id === alertId ? { ...a, status: 'CLAIMED', claimedBy, claimedByName } : a));
    };

    const onAlertResolved = ({ alertId, plateNumber }) => {
      setAlerts(prev => prev.filter(a => {
        if (a.id === alertId) return false;
        // Aynı plaka için fallback alert'leri de temizle
        if (plateNumber && a.plateNumber === plateNumber && a.status !== 'RESOLVED') return false;
        return true;
      }));
    };

    // Presence
    const onPresence = ({ userId, name, action }) => {
      if (action === 'joined') {
        setOnlineOperators(prev => {
          if (prev.some(o => o.userId === userId)) return prev;
          return [...prev, { userId, name, joinedAt: new Date().toISOString() }];
        });
      } else {
        setOnlineOperators(prev => prev.filter(o => o.userId !== userId));
      }
    };

    socket.on('vehicle-entry', onVehicleEntry);
    socket.on('vehicle-exit', onVehicleExit);
    socket.on('payment-completed', onPaymentCompleted);
    socket.on('payment-failed', onPaymentFailed);
    socket.on('barrier-error', onBarrierError);
    socket.on('entry-denied', onEntryDenied);
    socket.on('plate-unreadable', onPlateUnreadable);
    socket.on('occupancy-update', onOccupancyUpdate);
    socket.on('operator-alert', onOperatorAlert);
    socket.on('alert-claimed', onAlertClaimed);
    socket.on('alert-resolved', onAlertResolved);
    socket.on('control-center-presence', onPresence);

    return () => {
      socket.off('vehicle-entry', onVehicleEntry);
      socket.off('vehicle-exit', onVehicleExit);
      socket.off('payment-completed', onPaymentCompleted);
      socket.off('payment-failed', onPaymentFailed);
      socket.off('barrier-error', onBarrierError);
      socket.off('entry-denied', onEntryDenied);
      socket.off('plate-unreadable', onPlateUnreadable);
      socket.off('occupancy-update', onOccupancyUpdate);
      socket.off('operator-alert', onOperatorAlert);
      socket.off('alert-claimed', onAlertClaimed);
      socket.off('alert-resolved', onAlertResolved);
      socket.off('control-center-presence', onPresence);
    };
  }, [socket]);

  const claimAlert = useCallback(async (alertId) => {
    try {
      await api.claimAlert(alertId);
    } catch (err) {
      console.error('Alert sahiplenme hatası:', err);
    }
  }, []);

  const resolveAlert = useCallback(async (alertId, resolution) => {
    try {
      await api.resolveAlert(alertId, resolution);
    } catch (err) {
      console.error('Alert çözme hatası:', err);
    }
  }, []);

  const retryPayment = useCallback(async (vehicleLogId) => {
    return await api.retryPayment(vehicleLogId);
  }, []);

  // Alert'i lokal state'den kaldır (socket event gelmese bile — fallback alert'ler için)
  const removeAlert = useCallback((alertId) => {
    setAlerts(prev => prev.filter(a => a.id !== alertId));
  }, []);

  return {
    branches,
    alerts,
    events,
    onlineOperators,
    loading,
    connected,
    lastAlertEvent,
    claimAlert,
    resolveAlert,
    retryPayment,
    removeAlert,
  };
}
