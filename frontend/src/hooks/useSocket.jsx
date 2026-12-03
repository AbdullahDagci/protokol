import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';

const WS_URL = import.meta.env.VITE_WS_URL || window.location.origin;

// Singleton socket — tüm uygulama tek bir bağlantı kullanır
let sharedSocket = null;
let listenerCount = 0;
let eventSeq = 0;

function getSocket() {
  if (!sharedSocket) {
    const token = localStorage.getItem('parknet_token');
    sharedSocket = io(WS_URL, {
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      auth: { token },
    });

    // Debug loglar sadece development'da
    if (import.meta.env.DEV) {
      sharedSocket.on('connect', () => console.log('[Socket] Baglanildi:', sharedSocket.id));
      sharedSocket.on('disconnect', (reason) => console.log('[Socket] Baglanti kesildi:', reason));
    }
  }
  return sharedSocket;
}

// SocketContext — state paylaşımı için
const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const socketRef = useRef(null);
  const joinedRoomsRef = useRef(new Set());
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState(null);
  const [lastAnprDebug, setLastAnprDebug] = useState(null);
  // Modal-açma için ayrı state slot — lastEvent batching'de overwrite olmasın
  const [lastAnprDetection, setLastAnprDetection] = useState(null);
  // Ödeme modal lifecycle — batching'de kaybolmasın
  const [lastPaymentCompleted, setLastPaymentCompleted] = useState(null);
  const [lastPaymentFailed, setLastPaymentFailed] = useState(null);

  useEffect(() => {
    const socket = getSocket();
    socketRef.current = socket;
    listenerCount++;

    const onConnect = () => {
      setConnected(true);
      joinedRoomsRef.current.forEach((roomKey) => {
        if (roomKey.startsWith('branch:')) socket.emit('join-branch', roomKey.slice(7));
        else if (roomKey.startsWith('gate:')) socket.emit('join-gate', roomKey.slice(5));
        else if (roomKey === 'control-center') socket.emit('join-control-center');
      });
    };
    const onDisconnect = () => setConnected(false);

    const emit = (type, data) => setLastEvent({ type, data, time: Date.now(), seq: ++eventSeq });
    const onAnprDetection = (data) => {
      console.log('[SOCKET] anpr-detection', data?.plateNumber, data?.direction, data?.vehicleLogId);
      setLastAnprDetection({ data, time: Date.now(), seq: ++eventSeq });
      emit('anpr', data);
    };
    const onVehicleEntry = (data) => { console.log('[SOCKET] vehicle-entry', data?.plateNumber, data?.id); emit('entry', data); };
    const onVehicleExit = (data) => { console.log('[SOCKET] vehicle-exit', data?.plateNumber, data?.id); emit('exit', data); };
    const onPlateUnreadable = (data) => emit('plate-unreadable', data);
    const onPaymentRequired = (data) => emit('payment-required', data);
    const onPaymentCompleted = (data) => {
      setLastPaymentCompleted({ data, time: Date.now(), seq: ++eventSeq });
      emit('payment', data);
    };
    const onPaymentFailed = (data) => {
      setLastPaymentFailed({ data, time: Date.now(), seq: ++eventSeq });
      emit('payment-failed', data);
    };
    const onPaymentAttempt = (data) => emit('payment-attempt', data);
    const onOccupancyUpdate = (data) => emit('occupancy', data);
    const onAnprDebug = (data) => setLastAnprDebug({ ...data, _receivedAt: Date.now(), seq: ++eventSeq });
    const onNoEntryRecord = (data) => emit('no-entry-record', data);
    const onBlacklistAlert = (data) => { console.log('[SOCKET] blacklist-alert', data?.plateNumber, data?.branchId); emit('blacklist-alert', data); };
    const onBlacklistExitAlert = (data) => { console.log('[SOCKET] blacklist-exit-alert', data?.plateNumber, data?.amount); emit('blacklist-exit-alert', data); };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('anpr-detection', onAnprDetection);
    socket.on('vehicle-entry', onVehicleEntry);
    socket.on('vehicle-exit', onVehicleExit);
    socket.on('plate-unreadable', onPlateUnreadable);
    socket.on('payment-required', onPaymentRequired);
    socket.on('payment-completed', onPaymentCompleted);
    socket.on('payment-failed', onPaymentFailed);
    socket.on('payment-attempt', onPaymentAttempt);
    socket.on('occupancy-update', onOccupancyUpdate);
    socket.on('anpr-debug', onAnprDebug);
    socket.on('no-entry-record', onNoEntryRecord);
    socket.on('blacklist-alert', onBlacklistAlert);
    socket.on('blacklist-exit-alert', onBlacklistExitAlert);

    // Zaten bağlıysa hemen state güncelle
    if (socket.connected) setConnected(true);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('anpr-detection', onAnprDetection);
      socket.off('vehicle-entry', onVehicleEntry);
      socket.off('vehicle-exit', onVehicleExit);
      socket.off('plate-unreadable', onPlateUnreadable);
      socket.off('payment-required', onPaymentRequired);
      socket.off('payment-completed', onPaymentCompleted);
      socket.off('payment-failed', onPaymentFailed);
      socket.off('payment-attempt', onPaymentAttempt);
      socket.off('occupancy-update', onOccupancyUpdate);
      socket.off('anpr-debug', onAnprDebug);
      socket.off('no-entry-record', onNoEntryRecord);
      socket.off('blacklist-alert', onBlacklistAlert);
      socket.off('blacklist-exit-alert', onBlacklistExitAlert);

      listenerCount--;
      if (listenerCount === 0 && sharedSocket) {
        sharedSocket.disconnect();
        sharedSocket = null;
      }
    };
  }, []);

  const joinBranch = useCallback((branchId) => {
    joinedRoomsRef.current.add(`branch:${branchId}`);
    socketRef.current?.emit('join-branch', branchId);
  }, []);

  const leaveBranch = useCallback((branchId) => {
    joinedRoomsRef.current.delete(`branch:${branchId}`);
    socketRef.current?.emit('leave-branch', branchId);
  }, []);

  const joinGate = useCallback((gateId) => {
    joinedRoomsRef.current.add(`gate:${gateId}`);
    socketRef.current?.emit('join-gate', gateId);
  }, []);

  const leaveGate = useCallback((gateId) => {
    joinedRoomsRef.current.delete(`gate:${gateId}`);
    socketRef.current?.emit('leave-gate', gateId);
  }, []);

  const joinControlCenter = useCallback(() => {
    joinedRoomsRef.current.add('control-center');
    socketRef.current?.emit('join-control-center');
  }, []);

  const leaveControlCenter = useCallback(() => {
    joinedRoomsRef.current.delete('control-center');
    socketRef.current?.emit('leave-control-center');
  }, []);

  const value = {
    socket: socketRef.current,
    connected,
    lastEvent,
    lastAnprDebug,
    lastAnprDetection,
    lastPaymentCompleted,
    lastPaymentFailed,
    joinBranch,
    leaveBranch,
    joinGate,
    leaveGate,
    joinControlCenter,
    leaveControlCenter,
  };

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket() {
  const ctx = useContext(SocketContext);
  if (!ctx) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return ctx;
}
