import { useState, useMemo } from 'react';
import { Search, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

export default function DataTable({
  columns = [],
  data = [],
  loading = false,
  searchable = true,
  searchPlaceholder = 'Ara...',
  defaultPageSize = 20,
  emptyMessage = 'Kayıt bulunamadı',
  headerContent,
  rowStyle, // (row) => React.CSSProperties — satır bazlı style
  // Server-side pagination (opsiyonel)
  serverSide = false,
  total: externalTotal,
  page: externalPage,
  pageSize: externalPageSize,
  search: externalSearch,
  onPageChange,
  onPageSizeChange,
  onSearchChange,
}) {
  const [searchInternal, setSearchInternal] = useState('');
  const [pageInternal, setPageInternal] = useState(0);
  const [pageSizeInternal, setPageSizeInternal] = useState(defaultPageSize);

  const search = serverSide ? (externalSearch ?? '') : searchInternal;
  const setSearch = serverSide ? (onSearchChange || (() => {})) : setSearchInternal;
  const page = serverSide ? (externalPage ?? 0) : pageInternal;
  const setPage = serverSide ? (onPageChange || (() => {})) : setPageInternal;
  const pageSize = serverSide ? (externalPageSize ?? defaultPageSize) : pageSizeInternal;
  const setPageSize = serverSide ? (onPageSizeChange || (() => {})) : setPageSizeInternal;

  // Arama (sadece client-side modda): tüm sütunlardaki değerlerde text arama
  const filtered = useMemo(() => {
    if (serverSide) return data;
    if (!search.trim()) return data;
    const q = search.toLowerCase();
    return data.filter((row) =>
      columns.some(({ key }) => {
        const val = row[key];
        if (val == null) return false;
        return String(val).toLowerCase().includes(q);
      })
    );
  }, [data, search, columns, serverSide]);

  // Sayfa sıfırla: arama veya data değiştiğinde (sadece client-side)
  useMemo(() => { if (!serverSide) setPageInternal(0); }, [searchInternal, data.length, pageSizeInternal, serverSide]);

  const effectiveTotal = serverSide ? (externalTotal ?? 0) : filtered.length;
  const totalPages = Math.max(1, Math.ceil(effectiveTotal / pageSize));
  const start = page * pageSize;
  const paged = serverSide ? data : filtered.slice(start, start + pageSize);

  const goTo = (p) => setPage(Math.max(0, Math.min(p, totalPages - 1)));

  // Sayfa numaraları: max 5 buton göster
  const pageNumbers = useMemo(() => {
    const pages = [];
    let s = Math.max(0, page - 2);
    let e = Math.min(totalPages - 1, s + 4);
    s = Math.max(0, e - 4);
    for (let i = s; i <= e; i++) pages.push(i);
    return pages;
  }, [page, totalPages]);

  return (
    <div className="datatable">
      {/* Toolbar: arama + sayfa boyutu */}
      {(searchable || headerContent) && (
        <div className="datatable-toolbar">
          {headerContent && <div className="datatable-header-content">{headerContent}</div>}
          <div className="datatable-toolbar-right">
            {searchable && (
              <div className="datatable-search">
                <Search size={14} />
                <input
                  type="text"
                  placeholder={searchPlaceholder}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            )}
            <select
              className="datatable-pagesize"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
            </select>
          </div>
        </div>
      )}

      {/* Tablo */}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} style={col.headerStyle}>{col.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={columns.length} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>Yükleniyor...</td></tr>
            ) : paged.length === 0 ? (
              <tr><td colSpan={columns.length} style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>{emptyMessage}</td></tr>
            ) : (
              paged.map((row, idx) => (
                <tr key={row.id || start + idx} style={rowStyle ? rowStyle(row) : undefined}>
                  {columns.map((col) => (
                    <td key={col.key} style={col.style}>
                      {col.render ? col.render(row[col.key], row) : row[col.key]}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Footer: bilgi + pagination */}
      {!loading && effectiveTotal > 0 && (
        <div className="datatable-footer">
          <div className="datatable-info">
            {effectiveTotal} kayıttan {start + 1}–{Math.min(start + pageSize, effectiveTotal)} arası
          </div>
          <div className="datatable-pagination">
            <button onClick={() => goTo(0)} disabled={page === 0} title="İlk sayfa">
              <ChevronsLeft size={14} />
            </button>
            <button onClick={() => goTo(page - 1)} disabled={page === 0} title="Önceki">
              <ChevronLeft size={14} />
            </button>
            {pageNumbers.map((p) => (
              <button key={p} className={p === page ? 'active' : ''} onClick={() => goTo(p)}>
                {p + 1}
              </button>
            ))}
            <button onClick={() => goTo(page + 1)} disabled={page >= totalPages - 1} title="Sonraki">
              <ChevronRight size={14} />
            </button>
            <button onClick={() => goTo(totalPages - 1)} disabled={page >= totalPages - 1} title="Son sayfa">
              <ChevronsRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
