import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { X, AlertTriangle, CheckCircle, Info } from 'lucide-react';

const NotificationContext = createContext(null);

const ICONS = {
  error: AlertTriangle,
  success: CheckCircle,
  info: Info,
  warning: AlertTriangle,
};

const TITLES = {
  error: 'Hata',
  success: 'Ba\u015far\u0131l\u0131',
  info: 'Bilgi',
  warning: 'Uyar\u0131',
};

const COLORS = {
  error: 'var(--accent-red)',
  success: 'var(--accent-green)',
  info: 'var(--accent-cyan)',
  warning: 'var(--accent-yellow, #f59e0b)',
};

const BG_COLORS = {
  error: 'rgba(239,68,68,0.12)',
  success: 'rgba(34,197,94,0.12)',
  info: 'rgba(6,182,212,0.12)',
  warning: 'rgba(245,158,11,0.12)',
};

export function NotificationProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const counterRef = useRef(0);

  const addToast = useCallback((type, message) => {
    const id = ++counterRef.current;
    setToasts(prev => [...prev, { id, type, message }]);
    // Auto dismiss after 3 seconds (errors 5 seconds)
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, type === 'error' ? 5000 : 3000);
  }, []);

  const removeToast = useCallback((id) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const value = {
    error: (msg) => addToast('error', msg),
    success: (msg) => addToast('success', msg),
    info: (msg) => addToast('info', msg),
    warning: (msg) => addToast('warning', msg),
  };

  return (
    <NotificationContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div style={{
          position: 'fixed',
          top: 16,
          right: 16,
          zIndex: 10000,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          pointerEvents: 'none',
        }}>
          {toasts.map(t => {
            const Icon = ICONS[t.type];
            return (
              <div key={t.id} style={{
                pointerEvents: 'auto',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 16px',
                borderRadius: 8,
                background: 'var(--bg-card, #1e293b)',
                border: `1px solid ${COLORS[t.type]}40`,
                boxShadow: `0 4px 16px rgba(0,0,0,0.3), 0 0 0 1px ${COLORS[t.type]}20`,
                minWidth: 280,
                maxWidth: 420,
                animation: 'fadeInRight 0.25s ease-out',
              }}>
                {Icon && <Icon size={18} style={{ color: COLORS[t.type], flexShrink: 0 }} />}
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: COLORS[t.type], marginBottom: 1 }}>{TITLES[t.type]}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.4 }}>{t.message}</div>
                </div>
                <button onClick={() => removeToast(t.id)} style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  color: 'var(--text-muted)', padding: 2, flexShrink: 0,
                }}>
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <style>{`
        @keyframes fadeInRight {
          from { opacity: 0; transform: translateX(40px); }
          to { opacity: 1; transform: translateX(0); }
        }
      `}</style>
    </NotificationContext.Provider>
  );
}

export function useNotification() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotification must be used within NotificationProvider');
  return ctx;
}
