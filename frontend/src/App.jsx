import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useState, useEffect, lazy, Suspense } from 'react';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { NotificationProvider } from './hooks/useNotification';
import { useSocket, SocketProvider } from './hooks/useSocket';
import { LayoutDashboard, Building2, Camera, Users, Tag, FileBarChart, UsersRound, Menu, LogOut, ChevronLeft, ChevronRight, Sun, Moon, ShieldCheck, FileText, Zap, DoorOpen, Droplets, Monitor, ClipboardList, MessageSquare, Receipt, Ban } from 'lucide-react';

import ErrorBoundary from './components/ErrorBoundary';

// Lazy loaded pages — code splitting ile her sayfa ayri bundle olarak yuklenir
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const SubscriptionRegisterPage = lazy(() => import('./pages/SubscriptionRegisterPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const BranchesPage = lazy(() => import('./pages/BranchesPage'));
const AnprPage = lazy(() => import('./pages/AnprPage'));
const SubscribersPage = lazy(() => import('./pages/SubscribersPage'));
const TariffsPage = lazy(() => import('./pages/TariffsPage'));
const CamerasPage = lazy(() => import('./pages/CamerasPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const FreePlatesPage = lazy(() => import('./pages/FreePlatesPage'));
const BlacklistPage = lazy(() => import('./pages/BlacklistPage'));
const ExemptionTypesPage = lazy(() => import('./pages/ExemptionTypesPage'));
const GatesPage = lazy(() => import('./pages/GatesPage'));
const CarWashPage = lazy(() => import('./pages/CarWashPage'));
const LogsPage = lazy(() => import('./pages/LogsPage'));
const AnprTestPage = lazy(() => import('./pages/AnprTestPage'));
const ControlCenterPage = lazy(() => import('./pages/ControlCenterPage'));
const AlertHistoryPage = lazy(() => import('./pages/AlertHistoryPage'));
const PaymentResultPage = lazy(() => import('./pages/PaymentResultPage'));
const BulkSmsPage = lazy(() => import('./pages/BulkSmsPage'));
const InvoicesPage = lazy(() => import('./pages/InvoicesPage'));
const OperatorInvoicePage = lazy(() => import('./pages/OperatorInvoicePage'));
const InstitutionsPage = lazy(() => import('./pages/InstitutionsPage'));
const PassageReportPage = lazy(() => import('./pages/PassageReportPage'));

function PageLoader() {
  return <div style={{ display:'flex',alignItems:'center',justifyContent:'center',height:'40vh',color:'var(--text-muted)' }}>Yukleniyor...</div>;
}

// Kapsam: yalnizca izinli (ucretsiz) plaka gecisi + kullanici/sistem tanimlari.
// Diger otopark/ucretlendirme ekranlari menuden gizlendi (sayfa dosyalari + route
// tanimlari kaldirildi; geri acmak icin ilgili nav ve <Route> satirlarini geri ekleyin).
const NAV_ITEMS = [
  { section: 'GENEL', items: [
    { path: '/free-plates', label: 'Ücretsiz Plakalar', icon: ShieldCheck, roles: ['ADMIN', 'MANAGER', 'OPERATOR'] },
    { path: '/passage-report', label: 'Geçiş Raporu', icon: FileBarChart, roles: ['ADMIN', 'MANAGER'] },
    { path: '/branches', label: 'Şubeler', icon: Building2, roles: ['ADMIN', 'MANAGER'] },
  ]},
  { section: 'SİSTEM', items: [
    { path: '/institutions', label: 'Kurum / Şirket', icon: Building2, roles: ['ADMIN', 'MANAGER'] },
    { path: '/gates', label: 'Kapılar', icon: DoorOpen, roles: ['ADMIN', 'MANAGER'] },
    { path: '/cameras', label: 'Kameralar', icon: Camera, roles: ['ADMIN', 'MANAGER'] },
    { path: '/users', label: 'Kullanıcılar', icon: UsersRound, roles: ['ADMIN', 'MANAGER'] },
    { path: '/logs', label: 'Sistem Logları', icon: FileText, roles: ['ADMIN'] },
  ]},
];

function RoleRoute({ roles, children }) {
  const { user } = useAuth();
  if (!roles || roles.includes(user?.role)) return children;
  return <Navigate to="/" replace />;
}

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div style={{ display:'flex',alignItems:'center',justifyContent:'center',height:'100vh',color:'var(--text-muted)' }}>Yükleniyor...</div>;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

function DefaultRedirect() {
  const { user } = useAuth();
  // Kapsam daraltildi: acilis her zaman izinli plakalar ekranina gider.
  if (['ADMIN', 'MANAGER', 'OPERATOR'].includes(user?.role)) {
    return <Navigate to="/free-plates" replace />;
  }
  // Bu rolun erisebilecegi aktif ekran yok (VEZNE/YIKAMA/MUHASEBE gibi eski roller).
  return (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>
      Bu hesap için görüntülenecek ekran bulunmuyor. Lütfen yönetici ile görüşün.
    </div>
  );
}

function AppLayout() {
  const { user, logout } = useAuth();
  const { connected, lastEvent } = useSocket();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('parknet_sidebar') === 'collapsed');
  const [sidebarHidden, setSidebarHidden] = useState(() => localStorage.getItem('parknet_sidebar_hidden') === '1');
  const [time, setTime] = useState(new Date());
  const [toasts, setToasts] = useState([]);
  const [theme, setTheme] = useState(() => localStorage.getItem('parknet_theme') || 'dark');

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('parknet_theme', theme);
  }, [theme]);

  const toggleSidebar = () => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      localStorage.setItem('parknet_sidebar', next ? 'collapsed' : 'expanded');
      return next;
    });
  };

  const toggleSidebarHidden = () => {
    setSidebarHidden(prev => {
      const next = !prev;
      localStorage.setItem('parknet_sidebar_hidden', next ? '1' : '0');
      return next;
    });
  };

  useEffect(() => {
    const iv = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);

  // Realtime bildirimler
  useEffect(() => {
    if (!lastEvent) return;
    const { type, data } = lastEvent;
    let msg = '';
    if (type === 'entry') msg = `🚗 Giriş: ${data.plateNumber} → ${data.branchName || ''}`;
    if (type === 'exit') msg = `🚗 Çıkış: ${data.plateNumber} ← ${data.branchName || ''}`;
    if (type === 'anpr') msg = `📷 Plaka algılandı: ${data.plateNumber}`;
    if (type === 'payment') msg = `💰 Ödeme: ₺${data.amount}`;
    if (msg) {
      const id = lastEvent.seq || Date.now();
      setToasts((t) => [...t, { id, msg, type }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
    }
  }, [lastEvent]);

  const currentLabel = NAV_ITEMS.flatMap(s => s.items).find(i => i.path === location.pathname)?.label || 'ParkNet';

  return (
    <div className="app-layout">
      {sidebarOpen && <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''} ${sidebarHidden ? 'hidden' : ''}`}>
        <div className="sidebar-brand">
          <img src="/ebb-logo.png" alt="EBB" style={{ width: sidebarCollapsed ? 36 : 72, height: sidebarCollapsed ? 36 : 72, objectFit: 'contain', transition: 'all 0.2s' }} />
          {!sidebarCollapsed && (
            <div>
              <h1>ParkNet</h1>
              <span>Otopark Yönetim Sistemi</span>
            </div>
          )}
        </div>

        <nav className="sidebar-nav">
          {NAV_ITEMS.map((section) => {
            const visibleItems = section.items.filter((item) => !item.roles || item.roles.includes(user?.role));
            if (visibleItems.length === 0) return null;
            return (
              <div key={section.section}>
                {!sidebarCollapsed && (
                  <div className="sidebar-section" style={{ userSelect: 'none' }}>
                    {section.section}
                  </div>
                )}
                {visibleItems.map((item) => (
                  <div
                    key={item.path}
                    className={`sidebar-item ${location.pathname === item.path ? 'active' : ''}`}
                    onClick={() => { navigate(item.path); setSidebarOpen(false); }}
                    title={sidebarCollapsed ? item.label : undefined}
                  >
                    <item.icon size={20} />
                    {!sidebarCollapsed && item.label}
                  </div>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          {!sidebarCollapsed && (
            <div className="sidebar-user">
              <div className="sidebar-avatar" style={{ background: 'var(--accent-cyan)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, borderRadius: '50%', width: 34, height: 34, letterSpacing: 0.5 }}>
                {user?.name ? user.name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) : '?'}
              </div>
              <div style={{ flex: 1 }}>
                <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{user?.name}</span>
                <small style={{ fontSize: 11, color: 'var(--text-muted)' }}>{user?.email}</small>
              </div>
              {theme === 'dark'
                ? <Sun size={18} style={{ cursor: 'pointer', color: 'var(--text-muted)' }} onClick={() => setTheme('light')} title="Açık Tema" />
                : <Moon size={18} style={{ cursor: 'pointer', color: 'var(--text-muted)' }} onClick={() => setTheme('dark')} title="Koyu Tema" />
              }
              <LogOut size={18} style={{ cursor: 'pointer', color: 'var(--text-muted)' }} onClick={logout} />
            </div>
          )}
          {sidebarCollapsed && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
              <div className="sidebar-avatar" style={{ background: 'var(--accent-cyan)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, borderRadius: '50%', width: 32, height: 32 }}>
                {user?.name ? user.name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) : '?'}
              </div>
              <LogOut size={16} style={{ cursor: 'pointer', color: 'var(--text-muted)' }} onClick={logout} title="Çıkış" />
            </div>
          )}
          <button className="sidebar-toggle" onClick={toggleSidebar} title={sidebarCollapsed ? 'Menüyü Genişlet' : 'Menüyü Daralt'}>
            {sidebarCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>
      </aside>

      <main className="main-content">
        <header className="main-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <button
              onClick={() => {
                // Mobil ekranda drawer aç/kapat, desktop'ta sidebar gizle/göster
                if (window.innerWidth < 900) {
                  setSidebarOpen(prev => !prev);
                } else {
                  toggleSidebarHidden();
                }
              }}
              title={sidebarHidden || !sidebarOpen ? 'Menüyü Aç' : 'Menüyü Kapat'}
              style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--text)', width: 36, height: 36, borderRadius: 8, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', transition: 'all 0.15s' }}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-secondary)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <Menu size={20} />
            </button>
            <h2>{currentLabel}</h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            {/* Sayfalara özel header slot (örn. ANPR'de şube/kapı select'leri) */}
            <div id="header-slot" style={{ display: 'flex', alignItems: 'center', gap: 8 }} />
            <div className="live-badge">
              <div className="live-dot" style={{ background: connected ? 'var(--accent-cyan)' : 'var(--accent-red)' }} />
              {connected ? 'CANLI' : 'BAĞLANTI YOK'}
            </div>
            <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, color: 'var(--text-secondary)' }}>
              {time.toLocaleTimeString('tr-TR')}
            </span>
          </div>
        </header>

        <div className="page-content">
          <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<DefaultRedirect />} />
            <Route path="/free-plates" element={<RoleRoute roles={['ADMIN', 'MANAGER', 'OPERATOR']}><FreePlatesPage /></RoleRoute>} />
            <Route path="/passage-report" element={<RoleRoute roles={['ADMIN', 'MANAGER']}><PassageReportPage /></RoleRoute>} />
            <Route path="/institutions" element={<RoleRoute roles={['ADMIN', 'MANAGER']}><InstitutionsPage /></RoleRoute>} />
            <Route path="/branches" element={<RoleRoute roles={['ADMIN', 'MANAGER']}><BranchesPage /></RoleRoute>} />
            <Route path="/gates" element={<RoleRoute roles={['ADMIN', 'MANAGER']}><GatesPage /></RoleRoute>} />
            <Route path="/cameras" element={<RoleRoute roles={['ADMIN', 'MANAGER']}><CamerasPage /></RoleRoute>} />
            <Route path="/users" element={<RoleRoute roles={['ADMIN', 'MANAGER']}><UsersPage /></RoleRoute>} />
            <Route path="/logs" element={<RoleRoute roles={['ADMIN']}><LogsPage /></RoleRoute>} />
            {/* Kapsam disi ekranlar gizlendi (control-center, alert-history, anpr,
                subscribers, blacklist, exemption-types, car-wash, tariffs, reports,
                invoices, operator-invoice, bulk-sms, anpr-test). Sayfa dosyalari duruyor;
                geri acmak icin ilgili <Route> ve NAV_ITEMS satirlarini geri ekleyin. */}
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
          </Suspense>
        </div>
      </main>

      {/* Toast bildirimleri */}
      <div className="toast-container">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.type === 'entry' || t.type === 'anpr' ? 'info' : t.type === 'exit' ? 'success' : 'info'}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <NotificationProvider>
          <BrowserRouter>
            <Suspense fallback={<PageLoader />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              {/* Kapsam disi public sayfalar gizlendi: /abone-kayit, /abone-odeme-sonuc */}
              <Route path="/*" element={<ProtectedRoute><SocketProvider><AppLayout /></SocketProvider></ProtectedRoute>} />
            </Routes>
            </Suspense>
          </BrowserRouter>
        </NotificationProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
