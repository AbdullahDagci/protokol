import { useState, useEffect, useCallback, useRef } from 'react';
import { Download, Search, CalendarDays } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../hooks/useAuth';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import SearchableSelect from '../components/SearchableSelect';
import { formatPlate } from '../utils/formatPlate';

const STATUS_META = {
  PARKED: { label: 'Parkta', cls: 'active' },
  EXITED: { label: 'Çıktı', cls: 'expired' },
  CANCELLED: { label: 'İptal', cls: 'expired' },
  EXITING: { label: 'Çıkıyor', cls: 'active' },
  ENTRY_PENDING: { label: 'Giriş Bekliyor', cls: 'active' },
};

// YYYY-MM-DD (yerel) — tarih inputları için
function toInputDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function PassageReportPage() {
  const { user } = useAuth();
  const notify = useNotification();
  const isAdmin = user?.role === 'ADMIN';

  const today = new Date();
  const weekAgo = new Date(); weekAgo.setDate(today.getDate() - 6);

  const [startDate, setStartDate] = useState(toInputDate(weekAgo));
  const [endDate, setEndDate] = useState(toInputDate(today));
  const [branchId, setBranchId] = useState('');
  const [plate, setPlate] = useState('');
  const [status, setStatus] = useState('');
  const statusRef = useRef(''); // fetchData'nın güncel durumu okuması için
  const [branches, setBranches] = useState([]);

  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  useEffect(() => {
    if (isAdmin) api.getBranches().then((b) => setBranches(b || [])).catch(() => {});
  }, [isAdmin]);

  // Açık parametrelerle veri çek (stale-closure'dan kaçınmak için argüman tabanlı)
  const fetchData = useCallback(async (s, e, b, pl, p, ps) => {
    setLoading(true);
    try {
      const params = { startDate: s, endDate: e, limit: ps, offset: p * ps };
      if (b) params.branchId = b;
      if (pl && pl.trim()) params.plate = pl.trim();
      if (statusRef.current) params.status = statusRef.current;
      const res = await api.getPassageReport(params);
      setLogs(res.logs || []);
      setTotal(res.total || 0);
      setHasSearched(true);
    } catch (err) { notify.error(err.message); }
    finally { setLoading(false); }
  }, [notify]);

  // İlk yükleme
  useEffect(() => { fetchData(startDate, endDate, branchId, plate, 0, pageSize); /* eslint-disable-next-line */ }, []);

  // Plaka yazıldıkça canlı arama (debounce 350ms) — ilk render'ı atla
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    const t = setTimeout(() => {
      setPage(0);
      fetchData(startDate, endDate, branchId, plate, 0, pageSize);
    }, 350);
    return () => clearTimeout(t);
    /* eslint-disable-next-line */
  }, [plate]);

  const runSearch = () => { setPage(0); fetchData(startDate, endDate, branchId, plate, 0, pageSize); };
  const handlePageChange = (p) => { setPage(p); fetchData(startDate, endDate, branchId, plate, p, pageSize); };
  const handlePageSizeChange = (ps) => { setPageSize(ps); setPage(0); fetchData(startDate, endDate, branchId, plate, 0, ps); };

  // Hızlı tarih ön-ayarı (son N gün, bugün dahil)
  const applyPreset = (days) => {
    const end = new Date();
    const start = new Date(); start.setDate(end.getDate() - (days - 1));
    const s = toInputDate(start), e = toInputDate(end);
    setStartDate(s); setEndDate(e); setPage(0);
    fetchData(s, e, branchId, plate, 0, pageSize);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const params = { startDate, endDate };
      if (branchId) params.branchId = branchId;
      if (plate && plate.trim()) params.plate = plate.trim();
      if (statusRef.current) params.status = statusRef.current;
      await api.exportPassageReport(params);
    } catch (err) { notify.error(err.message); }
    finally { setExporting(false); }
  };

  const fmt = (v) => (v ? new Date(v).toLocaleString('tr-TR') : '-');

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{formatPlate(v)}</span> },
    { key: 'branchName', label: 'Şube', render: (_, row) => row.branch?.name || '-' },
    { key: 'vehicleType', label: 'Araç Tipi', render: (v) => (v === 'BINEK' ? 'Binek' : v || '-') },
    { key: 'entryTime', label: 'Giriş', render: (v) => fmt(v) },
    { key: 'exitTime', label: 'Çıkış', render: (v) => fmt(v) },
    { key: 'duration', label: 'Süre', render: (v) => (v != null ? `${v} dk` : '-') },
    { key: 'status', label: 'Durum', render: (v) => { const m = STATUS_META[v] || { label: v, cls: 'active' }; return <span className={`status-badge status-${m.cls}`}>{m.label}</span>; } },
    { key: 'freePlateName', label: 'İzinli Kişi', render: (v) => v || '-', style: { fontSize: 12 } },
    { key: 'institution', label: 'Kurum', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'company', label: 'Şirket', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
  ];

  return (
    <div className="fade-in report-page">
      {/* Filtre çubuğu */}
      <div className="card report-toolbar">
        <div className="report-fields">
          <div className="report-field">
            <label>Başlangıç</label>
            <input type="date" className="form-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} max={endDate} />
          </div>
          <div className="report-field">
            <label>Bitiş</label>
            <input type="date" className="form-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} min={startDate} />
          </div>
          <div className="report-presets">
            <button type="button" onClick={() => applyPreset(1)}>Bugün</button>
            <button type="button" onClick={() => applyPreset(7)}>7 Gün</button>
            <button type="button" onClick={() => applyPreset(30)}>30 Gün</button>
          </div>
          {isAdmin && (
            <div className="report-field" style={{ minWidth: 180 }}>
              <label>Şube</label>
              <SearchableSelect
                value={branchId}
                onChange={(v) => setBranchId(v)}
                options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
                placeholder="Tüm Şubeler"
                searchPlaceholder="Şube ara..."
              />
            </div>
          )}
          <div className="report-field" style={{ minWidth: 150 }}>
            <label>Plaka</label>
            <input
              type="text"
              className="form-input"
              value={plate}
              onChange={(e) => setPlate(e.target.value.toUpperCase())}
              onKeyDown={(e) => { if (e.key === 'Enter') runSearch(); }}
              placeholder="Plaka ara..."
              style={{ fontFamily: "'JetBrains Mono',monospace" }}
            />
          </div>
          <div className="report-field" style={{ minWidth: 160 }}>
            <label>Durum</label>
            <SearchableSelect
              value={status}
              onChange={(v) => { statusRef.current = v; setStatus(v); setPage(0); fetchData(startDate, endDate, branchId, plate, 0, pageSize); }}
              options={[{ value: '', label: 'Tüm Durumlar' }, ...Object.entries(STATUS_META).map(([value, m]) => ({ value, label: m.label }))]}
              placeholder="Tüm Durumlar"
              searchPlaceholder="Durum ara..."
            />
          </div>
          <button className="btn btn-primary" onClick={runSearch} disabled={loading}><Search size={16} /> Listele</button>
        </div>

        <div className="report-actions">
          {hasSearched && (
            <span className="report-count"><CalendarDays size={14} /> {total.toLocaleString('tr-TR')} geçiş</span>
          )}
          <button className="btn btn-outline" onClick={handleExport} disabled={exporting || total === 0}>
            <Download size={16} /> {exporting ? 'Hazırlanıyor...' : 'Excel İndir'}
          </button>
        </div>
      </div>

      <div className="card">
        <DataTable
          columns={columns}
          data={logs}
          loading={loading}
          searchable={false}
          serverSide
          total={total}
          page={page}
          pageSize={pageSize}
          onPageChange={handlePageChange}
          onPageSizeChange={handlePageSizeChange}
          emptyMessage="Seçilen tarih aralığında geçiş kaydı bulunamadı"
        />
      </div>
    </div>
  );
}
