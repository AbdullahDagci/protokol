import { useState, useEffect } from 'react';
import api from '../utils/api';
import DataTable from '../components/DataTable';

const CATEGORY_LABELS = {
  VEHICLE: 'Araç', BLACKLIST: 'Kara Liste', SYSTEM: 'Sistem', AUDIT: 'Denetim',
};
const CATEGORY_COLORS = {
  VEHICLE: 'var(--accent-cyan)', BLACKLIST: 'var(--accent-red)', SYSTEM: 'var(--text-muted)', AUDIT: 'var(--accent-orange)',
};
const LEVEL_COLORS = { INFO: 'var(--accent-cyan)', WARN: 'var(--accent-orange)', ERROR: 'var(--accent-red)' };

const PAGE_SIZE = 50;

export default function LogsPage() {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [filters, setFilters] = useState({ category: '', level: '', startDate: '', endDate: '' });

  const fetchLogs = () => {
    setLoading(true);
    const params = { limit: PAGE_SIZE, offset: page * PAGE_SIZE };
    if (filters.category) params.category = filters.category;
    if (filters.level) params.level = filters.level;
    if (filters.startDate) params.startDate = filters.startDate;
    if (filters.endDate) params.endDate = filters.endDate;
    api.getLogs(params)
      .then((data) => { setLogs(data.logs || []); setTotal(data.total || 0); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchLogs(); }, [page, filters]);

  const totalPages = Math.ceil(total / PAGE_SIZE);
  const handleFilter = (key, value) => { setPage(0); setFilters((f) => ({ ...f, [key]: value })); };

  const columns = [
    { key: 'createdAt', label: 'Tarih', render: (v) => new Date(v).toLocaleString('tr-TR'),
      style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12, whiteSpace: 'nowrap' } },
    { key: 'category', label: 'Kategori', render: (v) => (
      <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 4,
        background: `${CATEGORY_COLORS[v] || 'var(--text-muted)'}20`, color: CATEGORY_COLORS[v] || 'var(--text-muted)' }}>
        {CATEGORY_LABELS[v] || v}
      </span>
    )},
    { key: 'userName', label: 'Kullanıcı', render: (v) => v || '-', style: { fontSize: 12, whiteSpace: 'nowrap', fontWeight: 600 } },
    { key: 'level', label: 'Seviye', render: (v) => (
      <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 6px', borderRadius: 4,
        background: `${LEVEL_COLORS[v] || 'var(--text-muted)'}20`, color: LEVEL_COLORS[v] || 'var(--text-muted)' }}>
        {v}
      </span>
    )},
    { key: 'message', label: 'Mesaj', style: { fontSize: 13, maxWidth: 400 } },
    { key: 'details', label: 'Detaylar', render: (v) => v ? (
      <details>
        <summary style={{ cursor: 'pointer' }}>Detay</summary>
        <pre style={{ margin: '4px 0', whiteSpace: 'pre-wrap', fontSize: 11 }}>{JSON.stringify(v, null, 2)}</pre>
      </details>
    ) : '-', style: { fontSize: 12, fontFamily: "'JetBrains Mono',monospace", color: 'var(--text-muted)', maxWidth: 300 } },
  ];

  return (
    <div className="fade-in">
      {/* Filtreler */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-header" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <select value={filters.category} onChange={(e) => handleFilter('category', e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 13 }}>
            <option value="">Tüm Kategoriler</option>
            {Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select value={filters.level} onChange={(e) => handleFilter('level', e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 13 }}>
            <option value="">Tüm Seviyeler</option>
            <option value="INFO">INFO</option><option value="WARN">WARN</option><option value="ERROR">ERROR</option>
          </select>
          <input type="date" value={filters.startDate} onChange={(e) => handleFilter('startDate', e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 13 }} />
          <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>-</span>
          <input type="date" value={filters.endDate} onChange={(e) => handleFilter('endDate', e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 13 }} />
          <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 'auto' }}>{total} kayıt</span>
        </div>
      </div>

      {/* Tablo — server-side pagination, DataTable search kapalı */}
      <div className="card">
        <DataTable columns={columns} data={logs} loading={loading} searchable={false} defaultPageSize={PAGE_SIZE} emptyMessage="Log kaydı bulunamadı" />

        {/* Server-side pagination */}
        {totalPages > 1 && (
          <div className="datatable-footer">
            <div className="datatable-info">
              {total} kayıttan {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} arası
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
