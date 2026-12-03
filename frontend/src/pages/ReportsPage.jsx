import { useState, useEffect, useMemo } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell, Legend, CartesianGrid, AreaChart, Area } from 'recharts';
import { FileBarChart, Download, Calendar, TrendingUp, Building2, CreditCard, RefreshCw, AlertCircle, LayoutDashboard, DollarSign, Receipt, Clock, ArrowUp, ArrowDown, Target, Users, Car } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../hooks/useAuth';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import SearchableSelect from '../components/SearchableSelect';

const TABS = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'daily', label: 'Günlük Rapor', icon: Calendar },
  { id: 'period', label: 'Dönemsel Rapor', icon: TrendingUp },
  { id: 'reconciliation', label: 'KentKart Mutabakat', icon: CreditCard },
  { id: 'branches', label: 'Şube Karşılaştırma', icon: Building2 },
];

const fmtCurrency = (v) => Number(v || 0).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' });
const fmtDate = (v) => v ? new Date(v).toLocaleDateString('tr-TR') : '-';
const fmtTime = (v) => v ? new Date(v).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '-';

const COLORS = ['#0ea5e9', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'];

export default function ReportsPage() {
  const { user } = useAuth();
  const notify = useNotification();
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState('');
  const [activeTab, setActiveTab] = useState('dashboard');
  const today = new Date().toISOString().split('T')[0];
  const firstOfMonth = `${today.slice(0, 7)}-01`;

  useEffect(() => {
    api.getBranches().then(setBranches).catch(console.error);
  }, []);

  return (
    <div className="fade-in" style={{ padding: 16 }}>
      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 16, borderBottom: '2px solid var(--border)', overflowX: 'auto' }}>
        {TABS.map(t => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '10px 18px', fontSize: 13, fontWeight: 600,
                background: activeTab === t.id ? 'var(--bg-card)' : 'transparent',
                color: activeTab === t.id ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                border: 'none', borderBottom: activeTab === t.id ? '2px solid var(--accent-cyan)' : '2px solid transparent',
                marginBottom: -2, cursor: 'pointer', whiteSpace: 'nowrap',
              }}
            >
              <Icon size={14} /> {t.label}
            </button>
          );
        })}
      </div>

      {/* Branch filter (global) */}
      {user?.role === 'ADMIN' && (
        <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
          <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Şube:</label>
          <div style={{ width: 'auto', minWidth: 200 }}>
            <SearchableSelect
              value={branchId}
              onChange={(v) => setBranchId(v)}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
              style={{ fontSize: 12 }}
            />
          </div>
        </div>
      )}

      {activeTab === 'dashboard' && <DashboardTab branchId={branchId} today={today} firstOfMonth={firstOfMonth} notify={notify} />}
      {activeTab === 'daily' && <DailyReportTab branchId={branchId} today={today} notify={notify} />}
      {activeTab === 'period' && <PeriodReportTab branchId={branchId} firstOfMonth={firstOfMonth} today={today} notify={notify} />}
      {activeTab === 'reconciliation' && <ReconciliationTab branchId={branchId} firstOfMonth={firstOfMonth} today={today} notify={notify} branches={branches} />}
      {activeTab === 'branches' && <BranchComparisonTab today={today} notify={notify} />}
    </div>
  );
}

// ========== GÜNLÜK RAPOR ==========
function DailyReportTab({ branchId, today, notify }) {
  const [date, setDate] = useState(today);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [type, setType] = useState('transit'); // transit | subscription | all

  const load = async () => {
    setLoading(true);
    try {
      const data = await api.getDailyReport(branchId, date, type);
      setReport(data);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [date, branchId, type]);

  const download = async (format) => {
    setDownloading(true);
    try {
      const params = { date };
      if (branchId) params.branchId = branchId;
      if (format === 'pdf') params.format = 'pdf';
      await api.downloadDailyReport(params);
      notify.success(`Rapor indirildi (${format.toUpperCase()})`);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setDownloading(false);
    }
  };

  const payments = report?.payments || [];
  const hourlyData = payments.reduce((acc, p) => {
    if (!p.paidAt) return acc;
    const h = new Date(p.paidAt).getHours();
    acc[h] = (acc[h] || 0) + Number(p.amount);
    return acc;
  }, {});
  const hourlyChart = Array.from({ length: 24 }, (_, h) => ({ hour: `${String(h).padStart(2, '0')}:00`, total: hourlyData[h] || 0 }));

  const methodData = payments.reduce((acc, p) => {
    acc[p.paymentMethod] = (acc[p.paymentMethod] || 0) + Number(p.amount);
    return acc;
  }, {});
  const methodChart = Object.entries(methodData).map(([name, value]) => ({ name, value }));

  const columns = [
    { key: 'paidAt', label: 'Saat', render: (v) => v ? new Date(v).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '-' },
    { key: 'plateNumber', label: 'Plaka', render: (_, r) => r.vehicleLog?.plateNumber || r.subscriber?.plateNumber || '-' },
    { key: '_type', label: 'Tür', render: (_, r) => {
      const isSub = !!r.subscriberId && !r.vehicleLogId;
      return (
        <span style={{ padding: '2px 8px', borderRadius: 4, fontSize: 10, fontWeight: 700, background: isSub ? 'rgba(168,85,247,0.15)' : 'rgba(14,165,233,0.15)', color: isSub ? 'var(--accent-purple,#a855f7)' : 'var(--accent-cyan)', border: `1px solid ${isSub ? 'rgba(168,85,247,0.3)' : 'rgba(14,165,233,0.3)'}` }}>
          {isSub ? 'Abonelik' : 'Geçiş'}
        </span>
      );
    }},
    { key: 'branchName', label: 'Şube', render: (_, r) => r.branch?.name || '-' },
    { key: 'duration', label: 'Süre (dk)', render: (_, r) => r.vehicleLog?.duration || '-' },
    { key: 'amount', label: 'Tutar', render: (v) => fmtCurrency(v), style: { fontWeight: 700, color: 'var(--accent-green)' } },
    { key: 'paymentMethod', label: 'Yöntem' },
  ];

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Tarih</label>
            <input className="form-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Tür</label>
            <div style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
              {[
                { v: 'transit', label: 'Geçiş' },
                { v: 'subscription', label: 'Abonelik' },
                { v: 'all', label: 'Tümü' },
              ].map(t => (
                <button
                  key={t.v}
                  type="button"
                  onClick={() => setType(t.v)}
                  style={{
                    padding: '7px 14px', fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer',
                    background: type === t.v ? 'var(--accent-cyan)' : 'transparent',
                    color: type === t.v ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <button className="btn btn-primary" onClick={load} disabled={loading}>
            <RefreshCw size={14} /> {loading ? 'Yükleniyor...' : 'Yenile'}
          </button>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button className="btn btn-outline" onClick={() => download('xlsx')} disabled={downloading || !report}>
              <Download size={14} /> Excel
            </button>
            <button className="btn btn-outline" onClick={() => download('pdf')} disabled={downloading || !report}>
              <Download size={14} /> PDF
            </button>
          </div>
        </div>
      </div>

      {report && (
        <>
          <div className="stats-grid" style={{ marginBottom: 16 }}>
            {(() => {
              const totalRevenue = report.summary?.totalRevenue ?? report.totalAmount ?? 0;
              const totalCount = report.summary?.totalTransactions ?? report.totalCount ?? (report.payments?.length || 0);
              const avg = totalCount > 0 ? totalRevenue / totalCount : 0;
              return (
                <>
                  <StatCard label="Toplam Gelir" value={fmtCurrency(totalRevenue)} color="var(--accent-green)" />
                  <StatCard label="İşlem Sayısı" value={totalCount} color="var(--accent-cyan)" />
                  <StatCard label="Ortalama" value={fmtCurrency(avg)} color="var(--accent-yellow)" />
                  <StatCard label="Araç Giriş" value={report.entries || totalCount} color="var(--accent-orange)" />
                </>
              );
            })()}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16, marginBottom: 16 }}>
            <div className="card">
              <div className="card-header"><h3>Saatlik Gelir Dağılımı</h3></div>
              <div className="card-body">
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={hourlyChart}>
                    <XAxis dataKey="hour" tick={{ fill: '#5c6a85', fontSize: 10 }} interval={2} />
                    <YAxis tick={{ fill: '#5c6a85', fontSize: 10 }} tickFormatter={(v) => `₺${v.toLocaleString('tr-TR')}`} />
                    <Tooltip contentStyle={{ background: '#1a2236', border: '1px solid #2a3550', borderRadius: 8 }} formatter={(v) => fmtCurrency(v)} />
                    <Bar dataKey="total" fill="#34d399" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="card">
              <div className="card-header"><h3>Ödeme Yöntemi</h3></div>
              <div className="card-body">
                <ResponsiveContainer width="100%" height={220}>
                  <PieChart>
                    <Pie data={methodChart} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={70} label>
                      {methodChart.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v) => fmtCurrency(v)} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header"><h3>Ödeme Detayları ({payments.length})</h3></div>
            <DataTable columns={columns} data={payments} loading={loading} searchPlaceholder="Plaka ara..." emptyMessage="Bu gün için ödeme kaydı yok" />
          </div>
        </>
      )}
    </div>
  );
}

// ========== DÖNEMSEL RAPOR ==========
function PeriodReportTab({ branchId, firstOfMonth, today, notify }) {
  const [startDate, setStartDate] = useState(firstOfMonth);
  const [endDate, setEndDate] = useState(today);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const params = { startDate, endDate };
      if (branchId) params.branchId = branchId;
      const data = await api.getMonthlyReport(params);
      setReport(data);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [startDate, endDate, branchId]);

  const dailyData = report?.dailyBreakdown
    ? Object.entries(report.dailyBreakdown)
        .map(([date, d]) => ({ date, label: new Date(date).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' }), total: d.total, count: d.count }))
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  const totals = dailyData.reduce((acc, d) => ({ total: acc.total + d.total, count: acc.count + d.count }), { total: 0, count: 0 });
  const avgDaily = dailyData.length ? totals.total / dailyData.length : 0;
  const maxDay = dailyData.reduce((m, d) => d.total > m.total ? d : m, { total: 0 });

  const columns = [
    { key: 'date', label: 'Tarih', render: (v) => fmtDate(v), style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 } },
    { key: 'count', label: 'İşlem', style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
    { key: 'total', label: 'Gelir', render: (v) => fmtCurrency(v), style: { textAlign: 'right', fontWeight: 700, color: 'var(--accent-green)' }, headerStyle: { textAlign: 'right' } },
    { key: 'avg', label: 'Ortalama', render: (_, r) => fmtCurrency(r.count ? r.total / r.count : 0), style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
  ];

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Başlangıç</label>
            <input className="form-input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Bitiş</label>
            <input className="form-input" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {[7, 30, 90].map(days => (
              <button key={days} className="btn btn-sm btn-outline" onClick={() => {
                const end = new Date(); const start = new Date(); start.setDate(start.getDate() - days);
                setStartDate(start.toISOString().split('T')[0]); setEndDate(end.toISOString().split('T')[0]);
              }}>Son {days} gün</button>
            ))}
          </div>
        </div>
      </div>

      {report && (
        <>
          <div className="stats-grid" style={{ marginBottom: 16 }}>
            <StatCard label="Toplam Gelir" value={fmtCurrency(totals.total)} color="var(--accent-green)" />
            <StatCard label="Toplam İşlem" value={totals.count} color="var(--accent-cyan)" />
            <StatCard label="Günlük Ortalama" value={fmtCurrency(avgDaily)} color="var(--accent-yellow)" />
            <StatCard label="En Yüksek Gün" value={fmtCurrency(maxDay.total)} subtitle={maxDay.date ? fmtDate(maxDay.date) : '-'} color="var(--accent-orange)" />
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-header"><h3>Günlük Gelir Trendi</h3></div>
            <div className="card-body">
              <ResponsiveContainer width="100%" height={300}>
                <LineChart data={dailyData}>
                  <XAxis dataKey="label" tick={{ fill: '#5c6a85', fontSize: 10 }} />
                  <YAxis tick={{ fill: '#5c6a85', fontSize: 10 }} tickFormatter={(v) => `₺${v.toLocaleString('tr-TR')}`} />
                  <Tooltip contentStyle={{ background: '#1a2236', border: '1px solid #2a3550', borderRadius: 8 }} formatter={(v) => fmtCurrency(v)} />
                  <Line type="monotone" dataKey="total" stroke="#34d399" strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="card">
            <div className="card-header"><h3>Günlük Detay ({dailyData.length} gün)</h3></div>
            <DataTable columns={columns} data={dailyData} loading={loading} searchPlaceholder="Tarih ara..." emptyMessage="Bu dönem için veri yok" />
          </div>
        </>
      )}
    </div>
  );
}

// ========== ŞUBE KARŞILAŞTIRMA ==========
function BranchComparisonTab({ today, notify }) {
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const result = await api.getBranchComparison({ startDate, endDate });
      setData(result);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [startDate, endDate]);

  const totals = data.reduce((acc, b) => ({
    revenue: acc.revenue + (b.revenue || 0),
    entries: acc.entries + (b.entries || 0),
    exits: acc.exits + (b.exits || 0),
    occupied: acc.occupied + (b.occupied || 0),
    capacity: acc.capacity + (b.capacity || 0),
  }), { revenue: 0, entries: 0, exits: 0, occupied: 0, capacity: 0 });

  const columns = [
    { key: 'branchName', label: 'Şube', style: { fontWeight: 600 } },
    { key: 'capacity', label: 'Kapasite', style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
    { key: 'occupied', label: 'Dolu', render: (v, r) => {
      const pct = r.capacity ? Math.round((v / r.capacity) * 100) : 0;
      const color = pct >= 90 ? 'var(--accent-red)' : pct >= 70 ? 'var(--accent-orange)' : 'var(--accent-green)';
      return <span style={{ color, fontWeight: 700 }}>{v} ({pct}%)</span>;
    }, style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
    { key: 'available', label: 'Boş', style: { textAlign: 'right', color: 'var(--accent-green)', fontWeight: 600 }, headerStyle: { textAlign: 'right' } },
    { key: 'entries', label: 'Giriş', style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
    { key: 'exits', label: 'Çıkış', style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
    { key: 'revenue', label: 'Gelir', render: (v) => fmtCurrency(v), style: { textAlign: 'right', fontWeight: 700, color: 'var(--accent-green)' }, headerStyle: { textAlign: 'right' } },
    { key: 'paymentCount', label: 'Ödeme', style: { textAlign: 'right' }, headerStyle: { textAlign: 'right' } },
  ];

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Başlangıç</label>
            <input className="form-input" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Bitiş</label>
            <input className="form-input" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          <button className="btn btn-primary" onClick={load} disabled={loading}>
            <RefreshCw size={14} /> Yenile
          </button>
        </div>
      </div>

      <div className="stats-grid" style={{ marginBottom: 16 }}>
        <StatCard label="Toplam Gelir" value={fmtCurrency(totals.revenue)} color="var(--accent-green)" />
        <StatCard label="Toplam Dolu" value={`${totals.occupied} / ${totals.capacity}`} color="var(--accent-cyan)" />
        <StatCard label="Toplam Giriş" value={totals.entries} color="var(--accent-yellow)" />
        <StatCard label="Toplam Çıkış" value={totals.exits} color="var(--accent-orange)" />
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-header"><h3>Şube Gelir Karşılaştırması</h3></div>
        <div className="card-body">
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={data}>
              <XAxis dataKey="branchName" tick={{ fill: '#5c6a85', fontSize: 11 }} />
              <YAxis tick={{ fill: '#5c6a85', fontSize: 10 }} tickFormatter={(v) => `₺${v.toLocaleString('tr-TR')}`} />
              <Tooltip contentStyle={{ background: '#1a2236', border: '1px solid #2a3550', borderRadius: 8 }} formatter={(v) => fmtCurrency(v)} />
              <Bar dataKey="revenue" fill="#34d399" radius={[4, 4, 0, 0]} name="Gelir" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="card">
        <div className="card-header"><h3>Şube Detayları ({data.length})</h3></div>
        <DataTable columns={columns} data={data} loading={loading} searchPlaceholder="Şube ara..." emptyMessage="Veri yok" />
      </div>
    </div>
  );
}

// ========== KENTKART MUTABAKAT ==========
function ReconciliationTab({ branchId, firstOfMonth, today, notify, branches }) {
  const MIN_DATE = '2026-04-25';
  const DEFAULT_START = '2026-04-28';
  const [startDate, setStartDate] = useState(DEFAULT_START);
  const [endDate, setEndDate] = useState(today);
  const [data, setData] = useState(null);
  const [dailyData, setDailyData] = useState(null);
  const [izibizData, setIzibizData] = useState(null);
  const [izibizLoading, setIzibizLoading] = useState(false);
  const [loading, setLoading] = useState(false);

  const [parknetInvoices, setParknetInvoices] = useState(null);

  const fetchIzibiz = async () => {
    setIzibizLoading(true);
    try {
      const [izibiz, parknet] = await Promise.all([
        api.getIzibizInvoiceList({ startDate, endDate }),
        api.getInvoices({ startDate, endDate, dateField: 'paidAt', limit: 5000 }),
      ]);
      setIzibizData(izibiz);
      setParknetInvoices(parknet.invoices || []);
      notify.success(`İzibiz: ${izibiz.totals.count} · ParkNet: ${parknet.invoices?.length || 0}`);
    } catch (err) {
      notify.error(err.message || 'İzibiz çekme hatası');
    } finally {
      setIzibizLoading(false);
    }
  };

  // Eşleştirme: invoice numarasına göre map oluştur
  const matchedRows = (() => {
    if (!izibizData || !parknetInvoices) return null;
    const map = new Map(); // invoiceNo -> { parknet, izibiz }
    for (const inv of (parknetInvoices || [])) {
      const no = inv.invoiceNumber;
      if (!no) continue;
      if (!map.has(no)) map.set(no, { invoiceNumber: no });
      map.get(no).parknet = parseFloat(inv.totalAmount || 0);
      map.get(no).parknetStatus = inv.status;
    }
    for (const inv of (izibizData.invoices || [])) {
      const no = inv.invoiceId;
      if (!no) continue;
      // Backend ±1 gün buffer ile çekiyor (geceyarısı kesim sınırı için).
      // Sadece ParkNet tarafında olan faturaları enrich et — İZİBİZ-only satır oluşturma.
      if (!map.has(no)) continue;
      map.get(no).izibiz = parseFloat(inv.payableAmount || 0);
      map.get(no).izibizStatus = inv.status;
    }
    return Array.from(map.values()).sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber));
  })();

  const load = async () => {
    setLoading(true);
    try {
      const params = { startDate, endDate };
      if (branchId) params.branchId = branchId;
      const [result, daily] = await Promise.all([
        api.getReconciliationReport(params),
        api.getKentkartDailyReconciliation(params),
      ]);
      setData(result);
      setDailyData(daily);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [startDate, endDate, branchId]);

  const columns = [
    { key: 'date', label: 'Tarih', render: (v) => fmtTime(v), style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 11 } },
    { key: 'plateNumber', label: 'Plaka', style: { fontWeight: 600 } },
    { key: 'branchName', label: 'Şube' },
    { key: 'transactionId', label: 'İşlem No', style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 10 } },
    { key: 'cardNumber', label: 'Kart', style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 10 } },
    { key: 'amount', label: 'Tutar', render: (v) => fmtCurrency(v), style: { textAlign: 'right', fontWeight: 700 }, headerStyle: { textAlign: 'right' } },
    { key: 'status', label: 'Durum', render: (v) => (
      <span style={{ fontSize: 10, padding: '2px 8px', borderRadius: 4, fontWeight: 600,
        background: v === 'COMPLETED' ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)',
        color: v === 'COMPLETED' ? 'var(--accent-green)' : 'var(--accent-red)' }}>
        {v === 'COMPLETED' ? 'Başarılı' : 'İade'}
      </span>
    )},
  ];

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body" style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Başlangıç</label>
            <input className="form-input" type="date" min={MIN_DATE} value={startDate}
              onChange={(e) => { const v = e.target.value < MIN_DATE ? MIN_DATE : e.target.value; setStartDate(v); }} />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ fontSize: 11 }}>Bitiş</label>
            <input className="form-input" type="date" min={MIN_DATE} value={endDate}
              onChange={(e) => { const v = e.target.value < MIN_DATE ? MIN_DATE : e.target.value; setEndDate(v); }} />
          </div>
          <button className="btn btn-primary" onClick={load} disabled={loading}>
            <RefreshCw size={14} /> Yenile
          </button>
          <button
            onClick={fetchIzibiz}
            disabled={izibizLoading}
            style={{
              padding: '8px 14px', fontSize: 12, fontWeight: 700,
              background: 'rgba(168,85,247,0.12)', color: '#a855f7',
              border: '1px solid #a855f7', borderRadius: 6, cursor: izibizLoading ? 'not-allowed' : 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 6,
              opacity: izibizLoading ? 0.6 : 1,
            }}
          >
            <Download size={14} /> {izibizLoading ? 'Çekiliyor...' : 'İzibiz\'den Çek'}
          </button>
          <div style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertCircle size={12} />
            KentKart hakediş raporu ile karşılaştırın
          </div>
        </div>
      </div>

      {matchedRows && (
        <div className="card" style={{ marginBottom: 16, border: '2px solid #a855f7' }}>
          <div className="card-header" style={{ background: 'rgba(168,85,247,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ color: '#a855f7' }}>İzibiz vs ParkNet — Fatura No Bazlı Eşleştirme</h3>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{startDate} → {endDate} · {matchedRows.length} fatura no</span>
          </div>
          <div style={{ overflowX: 'auto', maxHeight: '60vh' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-secondary)', zIndex: 1 }}>
                <tr style={{ borderBottom: '2px solid var(--border)' }}>
                  <th style={{ padding: '10px 12px', textAlign: 'left', fontFamily: "'JetBrains Mono',monospace" }}>Fatura No</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right', color: 'var(--accent-green)' }}>ParkNet Tutar</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right', color: '#a855f7' }}>İzibiz Tutar</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Fark</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Durum</th>
                </tr>
              </thead>
              <tbody>
                {matchedRows.map(row => {
                  const pa = row.parknet ?? null;
                  const ia = row.izibiz ?? null;
                  let status, statusColor, diff;
                  if (pa !== null && ia !== null) {
                    diff = ia - pa;
                    if (Math.abs(diff) < 0.01) { status = '✓ Eşleşiyor'; statusColor = 'var(--accent-green)'; }
                    else { status = '⚠ Tutar Farkı'; statusColor = 'var(--accent-orange)'; }
                  } else if (pa !== null) {
                    status = '❌ Sadece ParkNet'; statusColor = 'var(--accent-red)'; diff = -pa;
                  } else {
                    status = '❌ Sadece İzibiz'; statusColor = 'var(--accent-red)'; diff = ia;
                  }
                  return (
                    <tr key={row.invoiceNumber} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 12px', fontFamily: "'JetBrains Mono',monospace", fontWeight: 600 }}>{row.invoiceNumber}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: pa !== null ? 'var(--accent-green)' : 'var(--text-muted)' }}>{pa !== null ? fmtCurrency(pa) : '—'}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: ia !== null ? '#a855f7' : 'var(--text-muted)' }}>{ia !== null ? fmtCurrency(ia) : '—'}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: Math.abs(diff) < 0.01 ? 'var(--accent-green)' : 'var(--accent-red)' }}>{Math.abs(diff) < 0.01 ? '₺0,00' : fmtCurrency(diff)}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'center', fontSize: 11, fontWeight: 700, color: statusColor }}>{status}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot style={{ position: 'sticky', bottom: 0, background: 'var(--bg-secondary)' }}>
                {(() => {
                  const totals = matchedRows.reduce((acc, r) => {
                    if (r.parknet !== undefined) { acc.pn += r.parknet; acc.pnCnt++; }
                    if (r.izibiz !== undefined) { acc.iz += r.izibiz; acc.izCnt++; }
                    return acc;
                  }, { pn: 0, iz: 0, pnCnt: 0, izCnt: 0 });
                  const diff = totals.iz - totals.pn;
                  const ok = Math.abs(diff) < 0.01 && totals.pnCnt === totals.izCnt;
                  return (
                    <tr style={{ borderTop: '2px solid var(--border)', fontWeight: 800, fontSize: 14 }}>
                      <td style={{ padding: '12px', fontFamily: "'JetBrains Mono',monospace" }}>TOPLAM ({totals.pnCnt} ParkNet · {totals.izCnt} İzibiz)</td>
                      <td style={{ padding: '12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: 'var(--accent-green)' }}>{fmtCurrency(totals.pn)}</td>
                      <td style={{ padding: '12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: '#a855f7' }}>{fmtCurrency(totals.iz)}</td>
                      <td style={{ padding: '12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: ok ? 'var(--accent-green)' : 'var(--accent-red)' }}>{ok ? '✓ ' : ''}{fmtCurrency(diff)}</td>
                      <td style={{ padding: '12px', textAlign: 'center', color: ok ? 'var(--accent-green)' : 'var(--accent-red)' }}>{ok ? 'MUTABIK' : 'FARK VAR'}</td>
                    </tr>
                  );
                })()}
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {dailyData && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3>Günlük Mutabakat — Fatura vs Tahsilat</h3>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{dailyData.days.length} gün · TR günü 00:00-23:59</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border)' }}>
                  <th style={{ padding: '10px 12px', textAlign: 'left', fontFamily: "'JetBrains Mono',monospace" }}>Tarih</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Tahsilat Adet</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right', color: 'var(--accent-cyan)' }}>Tahsilat Tutar</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Fatura Adet</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right', color: 'var(--accent-green)' }}>Fatura Tutar</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Fark</th>
                </tr>
              </thead>
              <tbody>
                {dailyData.days.length === 0 ? (
                  <tr><td colSpan={6} style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>Bu dönemde KentKart kayıt yok</td></tr>
                ) : dailyData.days.map(d => {
                  const ok = Math.abs(d.difference) < 0.01;
                  return (
                    <tr key={d.date} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 12px', fontFamily: "'JetBrains Mono',monospace", fontWeight: 600 }}>{d.date}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right' }}>{d.kentkartCount}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-cyan)' }}>{fmtCurrency(d.kentkartAmount)}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right' }}>{d.invoiceCount}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-green)' }}>{fmtCurrency(d.invoiceAmount)}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: ok ? 'var(--accent-green)' : 'var(--accent-red)' }}>
                        {ok ? '✓ ' : ''}{fmtCurrency(d.difference)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {dailyData.days.length > 0 && (
                <tfoot>
                  <tr style={{ background: 'var(--bg-secondary)', borderTop: '2px solid var(--border)', fontWeight: 800 }}>
                    <td style={{ padding: '12px', fontFamily: "'JetBrains Mono',monospace" }}>TOPLAM</td>
                    <td style={{ padding: '12px', textAlign: 'right' }}>{dailyData.totals.kentkartCount}</td>
                    <td style={{ padding: '12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: 'var(--accent-cyan)' }}>{fmtCurrency(dailyData.totals.kentkartAmount)}</td>
                    <td style={{ padding: '12px', textAlign: 'right' }}>{dailyData.totals.invoiceCount}</td>
                    <td style={{ padding: '12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: 'var(--accent-green)' }}>{fmtCurrency(dailyData.totals.invoiceAmount)}</td>
                    <td style={{ padding: '12px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: Math.abs(dailyData.totals.difference) < 0.01 ? 'var(--accent-green)' : 'var(--accent-red)' }}>{fmtCurrency(dailyData.totals.difference)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

    </div>
  );
}

// ========== REUSABLE STAT CARD ==========
function StatCard({ label, value, subtitle, color }) {
  return (
    <div className="stat-card">
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={{ color }}>{value}</div>
      {subtitle && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{subtitle}</div>}
    </div>
  );
}

// ========== DASHBOARD TAB — Muhasebe özet paneli ==========
function DashboardTab({ branchId, today, firstOfMonth, notify }) {
  const [range, setRange] = useState('month'); // 'week' | 'month' | 'year' | 'custom'
  const [startDate, setStartDate] = useState(firstOfMonth);
  const [endDate, setEndDate] = useState(today);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);

  const applyRange = (r) => {
    setRange(r);
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    if (r === 'week') {
      const d = new Date(now); d.setDate(d.getDate() - 6);
      setStartDate(d.toISOString().slice(0, 10));
      setEndDate(todayStr);
    } else if (r === 'month') {
      setStartDate(`${todayStr.slice(0, 7)}-01`);
      setEndDate(todayStr);
    } else if (r === 'year') {
      setStartDate(`${now.getFullYear()}-01-01`);
      setEndDate(todayStr);
    }
  };

  useEffect(() => {
    let cancel = false;
    (async () => {
      setLoading(true);
      try {
        const params = { startDate, endDate };
        if (branchId) params.branchId = branchId;
        const d = await api.getDashboardSummary(params);
        if (!cancel) setData(d);
      } catch (err) {
        if (!cancel) notify.error(err.message);
      } finally {
        if (!cancel) setLoading(false);
      }
    })();
    return () => { cancel = true; };
  }, [startDate, endDate, branchId]);

  const summary = data?.summary || {};
  const prev = data?.previousSummary || {};
  const change = data?.changePercent || {};
  const uninvoiced = data?.uninvoiced || {};

  // Method breakdown → pie data
  const methodPieData = useMemo(() => {
    const m = data?.methodBreakdown || {};
    const labels = { KENTKART: 'KentKart', TEMASSIZ_KART: 'Temassız Kart', FREE: 'Ücretsiz', ONLINE_HALKBANK: 'Halkbank POS', ONLINE_IYZICO: 'iyzico' };
    return Object.entries(m)
      .map(([k, v]) => ({ name: labels[k] || k, value: v.total, count: v.count }))
      .filter(x => x.value > 0);
  }, [data]);

  // Gelir Tipi (Geçiş vs Abonelik) donut
  const typePieData = useMemo(() => {
    const tr = summary.transitRevenue || 0;
    const sub = summary.subscriptionRevenue || 0;
    const items = [];
    if (tr > 0) items.push({ name: 'Geçiş (Otopark)', value: tr, count: summary.transitCount || 0, color: '#0ea5e9' });
    if (sub > 0) items.push({ name: 'Abonelik', value: sub, count: summary.subscriptionCount || 0, color: '#a855f7' });
    return items;
  }, [summary]);

  const dailyData = useMemo(() => {
    if (!data?.dailyBreakdown) return [];
    return data.dailyBreakdown.map(d => ({
      ...d,
      label: new Date(d.date).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' }),
    }));
  }, [data]);

  const hourlyData = useMemo(() => {
    if (!data?.hourlyBreakdown) return [];
    return data.hourlyBreakdown.map(h => ({
      hour: `${String(h.hour).padStart(2, '0')}:00`,
      revenue: h.revenue,
      count: h.count,
    }));
  }, [data]);

  const branchData = useMemo(() => {
    if (!data?.branchBreakdown) return [];
    return data.branchBreakdown.slice(0, 8);
  }, [data]);

  return (
    <>
      {/* Dönem seçici */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ display: 'inline-flex', background: 'var(--bg-card)', borderRadius: 8, padding: 3, border: '1px solid var(--border)' }}>
          {[
            { k: 'week', l: 'Son 7 Gün' },
            { k: 'month', l: 'Bu Ay' },
            { k: 'year', l: 'Bu Yıl' },
            { k: 'custom', l: 'Özel' },
          ].map(({ k, l }) => (
            <button key={k} onClick={() => applyRange(k)}
              style={{
                padding: '6px 14px', fontSize: 12, fontWeight: 600, border: 'none', borderRadius: 6,
                background: range === k ? 'var(--accent-cyan)' : 'transparent',
                color: range === k ? '#fff' : 'var(--text-secondary)',
                cursor: 'pointer', transition: 'all 0.15s',
              }}>
              {l}
            </button>
          ))}
        </div>
        <input type="date" className="form-input" value={startDate}
          onChange={(e) => { setRange('custom'); setStartDate(e.target.value); }}
          style={{ width: 150, padding: '6px 10px', fontSize: 12, height: 32 }} />
        <span style={{ color: 'var(--text-muted)' }}>–</span>
        <input type="date" className="form-input" value={endDate}
          onChange={(e) => { setRange('custom'); setEndDate(e.target.value); }}
          style={{ width: 150, padding: '6px 10px', fontSize: 12, height: 32 }} />
        {loading && <RefreshCw size={14} className="spin" style={{ color: 'var(--text-muted)' }} />}
      </div>

      {/* KPI Kartları — 6 kart responsive grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12, marginBottom: 16 }}>
        <KpiCard
          icon={<DollarSign size={20} />}
          label="Toplam Gelir"
          value={fmtCurrency(summary.totalRevenue || 0)}
          change={change.revenue}
          subtitle={`Önceki: ${fmtCurrency(prev.totalRevenue || 0)}`}
          accent="#22c55e"
        />
        <KpiCard
          icon={<Car size={20} />}
          label="Geçiş Geliri"
          value={fmtCurrency(summary.transitRevenue || 0)}
          subtitle={`${(summary.transitCount || 0).toLocaleString('tr-TR')} geçiş · ort ${fmtCurrency(summary.transitCount ? summary.transitRevenue / summary.transitCount : 0)}`}
          accent="#0ea5e9"
        />
        <KpiCard
          icon={<Users size={20} />}
          label="Abonelik Geliri"
          value={fmtCurrency(summary.subscriptionRevenue || 0)}
          subtitle={`${summary.distinctSubscribers || 0} abone · ${summary.subscriptionCount || 0} yenileme`}
          accent="#a855f7"
        />
        <KpiCard
          icon={<Receipt size={20} />}
          label="İşlem Sayısı"
          value={(summary.totalTransactions || 0).toLocaleString('tr-TR')}
          change={change.transactions}
          subtitle={`Önceki: ${(prev.totalTransactions || 0).toLocaleString('tr-TR')}`}
          accent="#06b6d4"
        />
        <KpiCard
          icon={<Target size={20} />}
          label="Ortalama İşlem"
          value={fmtCurrency(summary.avgAmount || 0)}
          subtitle={`Günlük ort: ${fmtCurrency(summary.dailyAverage || 0)}`}
          accent="#3b82f6"
        />
        <KpiCard
          icon={<AlertCircle size={20} />}
          label="Faturasız"
          value={fmtCurrency(uninvoiced.amount || 0)}
          subtitle={`${uninvoiced.count || 0} ödeme bekliyor`}
          accent="#f59e0b"
        />
      </div>

      {/* Ana Grafikler — 2 kolon */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 12, marginBottom: 16 }}>
        {/* Günlük Gelir Trendi — Geçiş vs Abonelik (stacked) */}
        <div className="card" style={{ padding: 16 }}>
          <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <TrendingUp size={16} style={{ color: 'var(--accent-cyan)' }} />
            <strong style={{ fontSize: 14 }}>Günlük Gelir (Geçiş + Abonelik)</strong>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 'auto' }}>{dailyData.length} gün</span>
          </div>
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={dailyData}>
              <defs>
                <linearGradient id="transitGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.5} />
                  <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0.05} />
                </linearGradient>
                <linearGradient id="subsGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#a855f7" stopOpacity={0.5} />
                  <stop offset="95%" stopColor="#a855f7" stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} />
              <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} tickFormatter={(v) => `₺${(v / 1000).toFixed(0)}k`} />
              <Tooltip
                contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12 }}
                formatter={(v, n) => {
                  const labels = { transitRevenue: 'Geçiş', subscriptionRevenue: 'Abonelik' };
                  return [fmtCurrency(v), labels[n] || n];
                }}
                labelFormatter={(l) => `Tarih: ${l}`}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v) => ({ transitRevenue: 'Geçiş', subscriptionRevenue: 'Abonelik' }[v] || v)} />
              <Area type="monotone" dataKey="transitRevenue" stackId="1" stroke="#0ea5e9" strokeWidth={1.5} fill="url(#transitGrad)" />
              <Area type="monotone" dataKey="subscriptionRevenue" stackId="1" stroke="#a855f7" strokeWidth={1.5} fill="url(#subsGrad)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Gelir Tipi: Geçiş vs Abonelik */}
        <div className="card" style={{ padding: 16 }}>
          <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <TrendingUp size={16} style={{ color: '#a855f7' }} />
            <strong style={{ fontSize: 14 }}>Gelir Tipi (Geçiş vs Abonelik)</strong>
          </div>
          {typePieData.length === 0 ? (
            <div style={{ height: 260, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>Veri yok</div>
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <PieChart>
                <Pie data={typePieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={55} outerRadius={95} paddingAngle={2}>
                  {typePieData.map((d, i) => <Cell key={i} fill={d.color} />)}
                </Pie>
                <Tooltip
                  contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12 }}
                  formatter={(v, n, p) => [`${fmtCurrency(v)} (${p?.payload?.count || 0} işlem)`, n]}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Ödeme Metodu Dağılımı */}
        <div className="card" style={{ padding: 16 }}>
          <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <CreditCard size={16} style={{ color: 'var(--accent-cyan)' }} />
            <strong style={{ fontSize: 14 }}>Ödeme Metodu Dağılımı</strong>
          </div>
          {methodPieData.length === 0 ? (
            <div style={{ height: 260, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>Veri yok</div>
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <PieChart>
                <Pie data={methodPieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={55} outerRadius={95} paddingAngle={2}>
                  {methodPieData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip
                  contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12 }}
                  formatter={(v, n, p) => [`${fmtCurrency(v)} (${p?.payload?.count || 0} işlem)`, n]}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* Saatlik Yoğunluk */}
        <div className="card" style={{ padding: 16 }}>
          <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Clock size={16} style={{ color: 'var(--accent-orange, #f59e0b)' }} />
            <strong style={{ fontSize: 14 }}>Saatlik İşlem Yoğunluğu</strong>
          </div>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={hourlyData}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="hour" tick={{ fontSize: 9, fill: 'var(--text-muted)' }} interval={1} />
              <YAxis tick={{ fontSize: 10, fill: 'var(--text-muted)' }} />
              <Tooltip
                contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12 }}
                formatter={(v, n) => n === 'count' ? [v, 'İşlem Sayısı'] : [fmtCurrency(v), 'Gelir']}
              />
              <Bar dataKey="count" fill="#f59e0b" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* Şube Karşılaştırması (sadece branchId boşsa) */}
        {!branchId && branchData.length > 0 && (
          <div className="card" style={{ padding: 16 }}>
            <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Building2 size={16} style={{ color: 'var(--accent-green)' }} />
              <strong style={{ fontSize: 14 }}>Şube Karşılaştırması</strong>
            </div>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={branchData} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 10, fill: 'var(--text-muted)' }} tickFormatter={(v) => `₺${(v / 1000).toFixed(0)}k`} />
                <YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} width={120} />
                <Tooltip
                  contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12 }}
                  formatter={(v, n, p) => [`${fmtCurrency(v)} (${p?.payload?.count || 0} işlem)`, 'Gelir']}
                />
                <Bar dataKey="revenue" fill="#22c55e" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Son İşlemler */}
      <div className="card" style={{ padding: 16 }}>
        <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Receipt size={16} style={{ color: 'var(--accent-blue, #3b82f6)' }} />
          <strong style={{ fontSize: 14 }}>Son 10 İşlem</strong>
        </div>
        <DataTable
          data={data?.recentPayments || []}
          columns={[
            { key: 'paidAt', label: 'Tarih', render: (v) => (
              <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 11 }}>{fmtTime(v)}</span>
            )},
            { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
            { key: 'subscriberName', label: 'Müşteri', render: (v) => v || '-' },
            { key: 'branchName', label: 'Şube' },
            { key: 'paymentMethod', label: 'Metod', render: (v) => {
              const labels = { KENTKART: 'KentKart', TEMASSIZ_KART: 'Temassız', FREE: 'Ücretsiz', ONLINE_HALKBANK: 'POS', ONLINE_IYZICO: 'iyzico' };
              return <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{labels[v] || v}</span>;
            }},
            { key: 'amount', label: 'Tutar', render: (v) => (
              <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-green)' }}>
                {fmtCurrency(v)}
              </span>
            )},
          ]}
          searchable={false}
          emptyMessage="İşlem yok"
          defaultPageSize={10}
        />
      </div>
    </>
  );
}

function KpiCard({ icon, label, value, change, subtitle, accent = '#0ea5e9' }) {
  const up = typeof change === 'number' && change > 0;
  const down = typeof change === 'number' && change < 0;
  // Çok büyük değişim oranlarını gizle — önceki dönem boş/çok küçükse % anlamsız olur
  const showChange = typeof change === 'number' && Number.isFinite(change) && Math.abs(change) < 500;
  const rgb = hexToRgb(accent);
  return (
    <div style={{
      position: 'relative',
      padding: '16px 18px',
      display: 'flex', flexDirection: 'column', gap: 10,
      background: 'var(--bg-card)',
      border: '1px solid var(--border)',
      borderRadius: 12,
      overflow: 'hidden',
      boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
      minHeight: 118,
    }}>
      {/* Sol accent çubuk */}
      <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: accent }} />
      {/* Arka plan vurgu dairesi */}
      <div style={{
        position: 'absolute', right: -30, top: -30, width: 120, height: 120,
        borderRadius: '50%',
        background: `radial-gradient(circle, rgba(${rgb},0.12) 0%, rgba(${rgb},0) 70%)`,
        pointerEvents: 'none',
      }} />
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
        <div style={{
          width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: `rgba(${rgb},0.14)`, color: accent, borderRadius: 8,
        }}>{icon}</div>
        <span style={{
          fontSize: 11, fontWeight: 700, color: 'var(--text-muted)',
          textTransform: 'uppercase', letterSpacing: 0.6,
        }}>{label}</span>
      </div>
      {/* Value */}
      <div style={{
        fontSize: 22, fontWeight: 800, color: 'var(--text)',
        fontFamily: "'Outfit', sans-serif", letterSpacing: -0.5, lineHeight: 1.1,
        position: 'relative',
      }}>
        {value}
      </div>
      {/* Subtitle / change */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, flexWrap: 'wrap', position: 'relative' }}>
        {showChange && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 2,
            padding: '2px 7px', borderRadius: 6, fontWeight: 700,
            background: up ? 'rgba(34,197,94,0.14)' : 'rgba(239,68,68,0.14)',
            color: up ? '#16a34a' : '#dc2626',
          }}>
            {up ? <ArrowUp size={10} /> : <ArrowDown size={10} />}
            {Math.abs(change).toFixed(1)}%
          </span>
        )}
        {subtitle && <span style={{ color: 'var(--text-muted)' }}>{subtitle}</span>}
      </div>
    </div>
  );
}

// Accent hex → rgb string (radial gradient için)
function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return '14,165,233';
  return `${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)}`;
}
