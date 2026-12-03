import { useState, useEffect } from 'react';
import { AlertTriangle, Clock, DollarSign, CheckCircle, ShieldAlert, CreditCard, Eye, LogOut } from 'lucide-react';
import api from '../utils/api';
import DataTable from '../components/DataTable';

const TYPE_LABELS = {
  BARRIER_ERROR: 'Bariyer Hatası',
  PAYMENT_FAILED: 'Ödeme Hatası',
  PLATE_UNREADABLE: 'Plaka Okunamadı',
  FORCE_EXIT: 'Zorla Çıkış',
  ENTRY_DENIED: 'Giriş Reddedildi',
};
const TYPE_COLORS = {
  BARRIER_ERROR: 'var(--accent-red)',
  PAYMENT_FAILED: 'var(--accent-orange)',
  PLATE_UNREADABLE: 'var(--accent-yellow, #eab308)',
  FORCE_EXIT: 'var(--accent-purple, #a78bfa)',
  ENTRY_DENIED: 'var(--accent-red)',
};
const SEVERITY_COLORS = {
  CRITICAL: 'var(--accent-red)',
  WARNING: 'var(--accent-orange)',
  INFO: 'var(--accent-cyan)',
};

const PAGE_SIZE = 50;

export default function AlertHistoryPage() {
  const [data, setData] = useState({ alerts: [], total: 0, stats: null });
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [branches, setBranches] = useState([]);
  const [operators, setOperators] = useState([]);
  const [filters, setFilters] = useState({
    startDate: new Date().toISOString().split('T')[0],
    endDate: new Date().toISOString().split('T')[0],
    branchId: '',
    type: '',
    operatorId: '',
  });

  // Filtre seçeneklerini yükle
  useEffect(() => {
    api.getBranches().then(b => setBranches(b || [])).catch(() => {});
    api.getOperators().then(o => setOperators(o || [])).catch(() => {});
  }, []);

  const fetchHistory = () => {
    setLoading(true);
    const params = { limit: PAGE_SIZE, offset: page * PAGE_SIZE };
    if (filters.startDate) params.startDate = filters.startDate;
    if (filters.endDate) params.endDate = filters.endDate;
    if (filters.branchId) params.branchId = filters.branchId;
    if (filters.type) params.type = filters.type;
    if (filters.operatorId) params.operatorId = filters.operatorId;
    api.getAlertHistory(params)
      .then(setData)
      .catch(() => setData({ alerts: [], total: 0, stats: null }))
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchHistory(); }, [page, filters]);

  const handleFilter = (key, value) => {
    setPage(0);
    setFilters(f => ({ ...f, [key]: value }));
  };

  const stats = data.stats;
  const totalPages = Math.ceil(data.total / PAGE_SIZE);

  const columns = [
    {
      key: 'resolvedAt', label: 'Çözüm Tarihi',
      render: (v) => v ? new Date(v).toLocaleString('tr-TR') : '-',
      style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12, whiteSpace: 'nowrap' },
    },
    {
      key: 'branchName', label: 'Otopark',
      style: { fontWeight: 600, fontSize: 13 },
    },
    {
      key: 'type', label: 'Sorun Tipi',
      render: (v) => (
        <span style={{
          fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 4,
          background: `${TYPE_COLORS[v] || 'var(--text-muted)'}20`,
          color: TYPE_COLORS[v] || 'var(--text-muted)',
        }}>
          {TYPE_LABELS[v] || v}
        </span>
      ),
    },
    {
      key: 'severity', label: 'Seviye',
      render: (v) => (
        <span style={{
          fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 4,
          background: `${SEVERITY_COLORS[v] || 'var(--text-muted)'}20`,
          color: SEVERITY_COLORS[v] || 'var(--text-muted)',
        }}>
          {v}
        </span>
      ),
    },
    {
      key: 'plateNumber', label: 'Plaka',
      render: (v) => v ? <span className="plate-badge">{v}</span> : <span style={{ color: 'var(--text-muted)' }}>-</span>,
    },
    {
      key: 'resolvedByName', label: 'Çözen Operatör',
      style: { fontSize: 13 },
    },
    {
      key: 'resolution', label: 'Çözüm Notu',
      style: { fontSize: 12, maxWidth: 250, color: 'var(--text-secondary)' },
      render: (v) => v || '-',
    },
    {
      key: 'duration', label: 'Süre',
      render: (v) => {
        if (v == null) return '-';
        if (v < 1) return '<1dk';
        if (v < 60) return `${v}dk`;
        return `${Math.floor(v / 60)}sa ${v % 60}dk`;
      },
      style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12, whiteSpace: 'nowrap' },
    },
    {
      key: 'lostAmount', label: 'Kayıp (₺)',
      render: (v, row) => {
        if (row.type !== 'FORCE_EXIT') return '-';
        return <span style={{ color: 'var(--accent-red)', fontWeight: 600 }}>₺{(v || 0).toFixed(2)}</span>;
      },
      style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 13, whiteSpace: 'nowrap', textAlign: 'right' },
    },
    {
      key: 'details', label: 'Detay',
      render: (v, row) => {
        if (!v || Object.keys(v).length === 0) return '-';
        const items = [];
        if (v.reason) items.push(`Sebep: ${v.reason}`);
        if (v.operatorName) items.push(`Operatör: ${v.operatorName}`);
        if (v.direction) items.push(`Yön: ${v.direction === 'entry' ? 'Giriş' : 'Çıkış'}`);
        if (items.length === 0) return (
          <details>
            <summary style={{ cursor: 'pointer', fontSize: 11 }}>Detay</summary>
            <pre style={{ margin: '4px 0', whiteSpace: 'pre-wrap', fontSize: 11 }}>{JSON.stringify(v, null, 2)}</pre>
          </details>
        );
        return <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{items.join(' | ')}</span>;
      },
      style: { fontSize: 12, maxWidth: 280 },
    },
  ];

  const filterStyle = {
    padding: '6px 10px', borderRadius: 6,
    border: '1px solid var(--border)', background: 'var(--bg-card)',
    color: 'var(--text-primary)', fontSize: 13,
  };

  return (
    <div className="fade-in">
      {/* İstatistik Kartları */}
      {stats && (
        <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)', marginBottom: 16 }}>
          <div className="stat-card">
            <div className="stat-bar" style={{ background: 'linear-gradient(90deg, var(--accent-cyan), var(--accent-blue))' }} />
            <div className="stat-icon"><CheckCircle size={20} /></div>
            <div className="stat-value">{stats.totalResolved}</div>
            <div className="stat-label">Toplam Çözülen</div>
          </div>
          <div className="stat-card">
            <div className="stat-bar" style={{ background: 'linear-gradient(90deg, var(--accent-purple, #a78bfa), var(--accent-blue))' }} />
            <div className="stat-icon"><LogOut size={20} /></div>
            <div className="stat-value">{stats.totalForceExit}</div>
            <div className="stat-label">Zorla Çıkış</div>
          </div>
          <div className="stat-card">
            <div className="stat-bar" style={{ background: 'linear-gradient(90deg, var(--accent-red), var(--accent-orange))' }} />
            <div className="stat-icon"><DollarSign size={20} /></div>
            <div className="stat-value">₺{stats.totalLostAmount.toFixed(2)}</div>
            <div className="stat-label">Toplam Maddi Kayıp</div>
          </div>
          <div className="stat-card">
            <div className="stat-bar" style={{ background: 'linear-gradient(90deg, var(--accent-orange), var(--accent-yellow, #eab308))' }} />
            <div className="stat-icon"><AlertTriangle size={20} /></div>
            <div className="stat-value">
              {stats.typeCounts ? Object.entries(stats.typeCounts).sort((a, b) => b[1] - a[1]).map(([t, c]) => (
                <span key={t} style={{ display: 'inline-block', fontSize: 12, marginRight: 8, color: TYPE_COLORS[t] }}>
                  {TYPE_LABELS[t]?.split(' ')[0] || t}: {c}
                </span>
              )) : '0'}
            </div>
            <div className="stat-label">Sorun Dağılımı</div>
          </div>
        </div>
      )}

      {/* Filtreler */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-header" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="date" value={filters.startDate} onChange={e => handleFilter('startDate', e.target.value)} style={filterStyle} />
          <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>-</span>
          <input type="date" value={filters.endDate} onChange={e => handleFilter('endDate', e.target.value)} style={filterStyle} />
          <select value={filters.branchId} onChange={e => handleFilter('branchId', e.target.value)} style={filterStyle}>
            <option value="">Tüm Otoparklar</option>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <select value={filters.type} onChange={e => handleFilter('type', e.target.value)} style={filterStyle}>
            <option value="">Tüm Sorun Tipleri</option>
            {Object.entries(TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={filters.operatorId} onChange={e => handleFilter('operatorId', e.target.value)} style={filterStyle}>
            <option value="">Tüm Operatörler</option>
            {operators.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 'auto' }}>{data.total} kayıt</span>
        </div>
      </div>

      {/* Tablo */}
      <div className="card">
        <DataTable
          columns={columns}
          data={data.alerts}
          loading={loading}
          searchable={false}
          defaultPageSize={PAGE_SIZE}
          emptyMessage="Çözülmüş uyarı bulunamadı"
        />
        {totalPages > 1 && (
          <div className="datatable-footer">
            <div className="datatable-info">
              {data.total} kayıttan {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, data.total)} arası
            </div>
            <div className="datatable-pagination">
              <button onClick={() => setPage(0)} disabled={page === 0}>1</button>
              <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}>Önceki</button>
              <button className="active">{page + 1}</button>
              <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}>Sonraki</button>
              <button onClick={() => setPage(totalPages - 1)} disabled={page >= totalPages - 1}>{totalPages}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
