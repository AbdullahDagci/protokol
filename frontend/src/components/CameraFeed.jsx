import { useEffect, useRef, useState, useCallback } from 'react';
import { Camera, WifiOff } from 'lucide-react';
import api from '../utils/api';

export default function CameraFeed({ cameraId, label, refreshInterval = 2000, style, initialMode = 'snapshot' }) {
  const [error, setError] = useState(false);
  const [mode, setMode] = useState(initialMode); // 'stream' | 'snapshot' — stream başarısız olursa otomatik snapshot'a düşer
  const imgRef = useRef(null);
  const timerRef = useRef(null);
  const failCount = useRef(0);

  // Stream mode — tarayıcı MJPEG'i <img> üzerinde native destekler
  const streamUrl = cameraId && mode === 'stream' ? api.getCameraStreamUrl(cameraId) : null;

  const handleStreamError = useCallback(() => {
    failCount.current++;
    if (failCount.current >= 2) {
      // Stream çalışmıyor, snapshot fallback'e geç
      setMode('snapshot');
      failCount.current = 0;
    }
  }, []);

  // Stream mode değiştiğinde hata durumunu sıfırla
  useEffect(() => {
    setError(false);
    failCount.current = 0;
  }, [cameraId, mode]);

  // Snapshot fallback
  const refresh = useCallback(() => {
    if (!cameraId) return;
    const url = api.getCameraSnapshotUrl(cameraId);
    const img = new Image();
    img.onload = () => {
      failCount.current = 0;
      setError(false);
      if (imgRef.current) imgRef.current.src = img.src;
    };
    img.onerror = () => {
      failCount.current++;
      if (failCount.current >= 3) setError(true);
    };
    img.src = url;
  }, [cameraId]);

  useEffect(() => {
    if (!cameraId || mode !== 'snapshot') return;
    refresh();
    timerRef.current = setInterval(refresh, refreshInterval);
    return () => clearInterval(timerRef.current);
  }, [cameraId, refreshInterval, mode, refresh]);

  if (!cameraId) {
    return (
      <div className="camera-feed camera-feed-empty" style={style}>
        <Camera size={24} style={{ opacity: 0.3 }} />
        <span>Kamera atanmamış</span>
      </div>
    );
  }

  return (
    <div className="camera-feed" style={style}>
      {label && <div className="camera-feed-label">{label}</div>}
      {mode === 'stream' ? (
        <img
          src={streamUrl}
          alt={label || 'Kamera'}
          className="camera-feed-img"
          draggable={false}
          style={{ display: error ? 'none' : 'block' }}
          onError={handleStreamError}
          onLoad={() => { failCount.current = 0; setError(false); }}
        />
      ) : (
        <img
          ref={imgRef}
          alt={label || 'Kamera'}
          className="camera-feed-img"
          draggable={false}
          style={{ display: error ? 'none' : 'block' }}
        />
      )}
      {error && (
        <div className="camera-feed-error">
          <WifiOff size={24} />
          <span>Görüntü alınamıyor</span>
        </div>
      )}
    </div>
  );
}
