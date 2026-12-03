import { useEffect, useState, useCallback } from 'react';
import { Search, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import api from '../../utils/api';

const PAGE_SIZE = 30;

const typeLabel = (status, payment) => {
  if (status === 'PARKED') return { text: 'Giriş', color: 'var(--accent-cyan)' };
  if (status === 'EXITED') return { text: payment ? `Çıkış — ₺${payment.amount}` : 'Çıkış', color: 'var(--accent-green)' };
  if (status === 'PAYMENT_PENDING') return { text: 'Ödeme Bekliyor', color: 'var(--accent-orange)' };
  if (status === 'EXITING') return { text: 'Çıkış İşlemi', color: 'var(--accent-orange)' };
  if (status === 'ENTRY_PENDING') return { text: 'Giriş Bekliyor', color: 'var(--accent-yellow, #eab308)' };
  if (status === 'CANCELLED') return { text: 'İptal', color: 'var(--accent-red)' };
  return { text: status, color: 'var(--text-muted)' };
};

const methodLabel = (m) => {
  if (m === 'KENTKART') return 'Kentkart';
  if (m === 'TEMASSIZ_KART') return 'Kart';
  if (m === 'FREE') return 'Ücretsiz';
  return m || '';
};

export default function EventFeed({ branches = [] }) {
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [filterBranch, setFilterBranch] = useState('');
  const [loading, setLoading] = useState(false);

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page, limit: PAGE_SIZE });
      if (search) params.append('search', search);
      if (filterBranch) params.append('branchId', filterBranch);
      const res = await api.get(`/control-center/events/recent?${params}`);
      setEvents(res.data);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      console.error('Event yükleme hatası:', err);
    } finally {
      setLoading(false);
    }
  }, [page, search, filterBranch]);

  useEffect(() => { fetchEvents(); }, [fetchEvents]);

  // 30sn'de bir otomatik yenile (sayfa 1'deyse)
  useEffect(() => {
    if (page !== 1) return;
    const iv = setInterval(fetchEvents, 30000);
    return () => clearInterval(iv);
  }, [page, fetchEvents]);

  const handleSearch = (e) => {
    e.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  };

  const clearSearch = () => {
    setSearchInput('');
    setSearch('');
    setPage(1);
  };

  return (
    <div className="cc2-panel-box" style={{ flex: 'none', maxHeight: 500 }}>
      <div className="cc2-panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h4>Günlük İşlemler <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-muted)' }}>({total})</span></h4>
        <button
          onClick={() => { setPage(1); fetchEvents(); }}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}
          title="Yenile"
        >
          <RefreshCw size={14} className={loading ? 'cc2-spin' : ''} />
        </button>
      </div>

      {/* Filtreler */}
      <div style={{ padding: '8px 12px', display: 'flex', gap: 6, borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <form onSubmit={handleSearch} style={{ display: 'flex', gap: 4, flex: 1, minWidth: 140 }}>
          <input
            className="form-input"
            placeholder="Plaka ara..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            style={{ padding: '4px 8px', fontSize: 12, height: 28 }}
          />
          <button type="submit" className="btn btn-sm btn-outline" style={{ height: 28, padding: '0 8px' }}>
            <Search size={12} />
          </button>
          {search && (
            <button type="button" className="btn btn-sm btn-outline" onClick={clearSearch} style={{ height: 28, padding: '0 6px', fontSize: 11 }}>
              Temizle
            </button>
          )}
        </form>
        <select
          className="form-select"
          value={filterBranch}
          onChange={(e) => { setFilterBranch(e.target.value); setPage(1); }}
          style={{ padding: '4px 6px', fontSize: 11, height: 28, width: 'auto', minWidth: 100 }}
        >
          <option value="">Tüm Şubeler</option>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </div>

      {/* Liste */}
      <div className="cc2-timeline" style={{ flex: 1, overflowY: 'auto' }}>
        {loading && events.length === 0 ? (
          <div className="cc2-empty-sm">Yükleniyor...</div>
        ) : events.length === 0 ? (
          <div className="cc2-empty-sm">{search ? 'Sonuç bulunamadı' : 'Bugün henüz işlem yok'}</div>
        ) : (
          events.map(evt => {
            const info = typeLabel(evt.status, evt.payment);
            return (
              <div key={evt.id} className="cc2-tl-item" style={{ padding: '8px 12px' }}>
                <span className="cc2-tl-dot" style={{ background: info.color, flexShrink: 0 }} />
                <div className="cc2-tl-content" style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <div className="cc2-tl-text">
                      <span className="cc2-mono" style={{ fontWeight: 600 }}>{evt.plateNumber}</span>
                      {evt.isSubscriber && <span style={{ marginLeft: 4, fontSize: 9, padding: '1px 4px', borderRadius: 4, background: 'rgba(59,130,246,0.12)', color: 'var(--accent-cyan)', fontWeight: 600 }}>ABN</span>}
                    </div>
                    <span style={{ fontSize: 11, color: info.color, fontWeight: 600, whiteSpace: 'nowrap' }}>{info.text}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {evt.branchName}
                      {evt.duration ? ` · ${evt.duration}dk` : ''}
                      {evt.payment ? ` · ${methodLabel(evt.payment.method)}` : ''}
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono',monospace" }}>
                      {new Date(evt.time).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Sayfalama */}
      {totalPages > 1 && (
        <div style={{ padding: '6px 12px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--text-muted)' }}>
          <span>{total} kayıt · Sayfa {page}/{totalPages}</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className="btn btn-sm btn-outline"
              disabled={page <= 1}
              onClick={() => setPage(p => p - 1)}
              style={{ height: 24, padding: '0 6px' }}
            >
              <ChevronLeft size={12} />
            </button>
            <button
              className="btn btn-sm btn-outline"
              disabled={page >= totalPages}
              onClick={() => setPage(p => p + 1)}
              style={{ height: 24, padding: '0 6px' }}
            >
              <ChevronRight size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
