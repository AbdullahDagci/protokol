import { useState, useEffect, useRef, useCallback } from 'react';

const RECONNECT_INTERVAL = 3000;

export function useSerialBridge(bridgeUrl) {
  const wsRef = useRef(null);
  const pendingRef = useRef({});
  const reconnectTimer = useRef(null);
  const urlRef = useRef(bridgeUrl);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState(null);

  // URL değişirse güncelle
  useEffect(() => {
    urlRef.current = bridgeUrl;
  }, [bridgeUrl]);

  const connect = useCallback(() => {
    const url = urlRef.current;
    if (!url) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) return;

    try {
      const ws = new WebSocket(url);

      ws.onopen = () => {
        setConnected(true);
        ws.send(JSON.stringify({ type: 'status' }));
      };

      ws.onclose = () => {
        setConnected(false);
        wsRef.current = null;
        if (urlRef.current) {
          reconnectTimer.current = setTimeout(connect, RECONNECT_INTERVAL);
        }
      };

      ws.onerror = () => {};

      ws.onmessage = (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; }

        if (msg.type === 'status' && msg.data) {
          setStatus(msg.data);
        }

        if (msg.requestId && pendingRef.current[msg.requestId]) {
          const { resolve, reject } = pendingRef.current[msg.requestId];
          delete pendingRef.current[msg.requestId];

          if (msg.success) {
            resolve(msg.data);
          } else {
            reject(new Error(msg.error || 'Bilinmeyen hata'));
          }
        }
      };

      wsRef.current = ws;
    } catch {
      reconnectTimer.current = setTimeout(connect, RECONNECT_INTERVAL);
    }
  }, []);

  useEffect(() => {
    // URL değişirse eski bağlantıyı kapat, yenisini aç
    clearTimeout(reconnectTimer.current);
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (bridgeUrl) {
      connect();
    } else {
      setConnected(false);
      setStatus(null);
    }
    return () => {
      clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [bridgeUrl, connect]);

  const sendRequest = useCallback((type, payload = {}, timeout = 15000) => {
    return new Promise((resolve, reject) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        reject(new Error('Validatör bağlantısı yok'));
        return;
      }

      const requestId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      pendingRef.current[requestId] = { resolve, reject };

      wsRef.current.send(JSON.stringify({ type, requestId, ...payload }));

      setTimeout(() => {
        if (pendingRef.current[requestId]) {
          delete pendingRef.current[requestId];
          reject(new Error('İstek zaman aşımına uğradı'));
        }
      }, timeout);
    });
  }, []);

  const debit = useCallback((amount) => sendRequest('debit', { amount }), [sendRequest]);
  const sendFile = useCallback(() => sendRequest('send-file'), [sendRequest]);
  const getStatus = useCallback(() => sendRequest('status'), [sendRequest]);

  const reconnect = useCallback(() => {
    clearTimeout(reconnectTimer.current);
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setConnected(false);
    setTimeout(connect, 100);
  }, [connect]);

  return { connected, status, debit, sendFile, getStatus, reconnect };
}
