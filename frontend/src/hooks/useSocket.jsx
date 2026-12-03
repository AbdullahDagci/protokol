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

  useEffect(() => {
    const socket = getSocket();
    socketRef.current = socket;
    listenerCount++;

    // Yeniden bağlanınca daha önce katılınan odalara tekrar katıl (sunucu şube yetkisini yeniden denetler)
    const onConnect = () => {
      setConnected(true);
      joinedRoomsRef.current.forEach((roomKey) => {
        if (roomKey.startsWith('branch:')) socket.emit('join-branch', roomKey.slice(7));
        else if (roomKey.startsWith('gate:')) socket.emit('join-gate', roomKey.slice(5));
      });
    };
    const onDisconnect = () => setConnected(false);

    const emit = (type, data) => setLastEvent({ type, data, time: Date.now(), seq: ++eventSeq });
    const onVehicleEntry = (data) => emit('entry', data);
    const onVehicleExit = (data) => emit('exit', data);
    const onOccupancyUpdate = (data) => emit('occupancy', data);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('vehicle-entry', onVehicleEntry);
    socket.on('vehicle-exit', onVehicleExit);
    socket.on('occupancy-update', onOccupancyUpdate);

    // Zaten bağlıysa hemen state güncelle
    if (socket.connected) setConnected(true);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('vehicle-entry', onVehicleEntry);
      socket.off('vehicle-exit', onVehicleExit);
      socket.off('occupancy-update', onOccupancyUpdate);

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

  const value = {
    socket: socketRef.current,
    connected,
    lastEvent,
    joinBranch,
    leaveBranch,
    joinGate,
    leaveGate,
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
