import { useState, useEffect } from 'react';
import { RefreshCw, Eye, Send, XCircle, FileText, Search, Building2, X, CreditCard, Download } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import SearchableSelect from '../components/SearchableSelect';

const STATUS_LABELS = {
  QUEUED: 'Kuyrukta', SENT: 'Gönderildi', PROCESSING: 'İşleniyor',
  SIGNED: 'İmzalandı', SUCCEEDED: 'Başarılı', FAILED: 'Başarısız', CANCELLED: 'İptal',
};
const STATUS_CLASS = {
  SUCCEEDED: 'var(--accent-green)', FAILED: 'var(--accent-red)', CANCELLED: 'var(--text-muted)',
  QUEUED: 'var(--accent-orange)', SENT: 'var(--accent-blue)', PROCESSING: 'var(--accent-blue)', SIGNED: 'var(--accent-cyan)',
};

export default function InvoicesPage() {
  const notify = useNotification();
  // Rol JWT'den (sayfada auth context yok) — yalnız ADMIN İZİBİZ ayarını değiştirebilir.
  const isAdmin = (() => {
    try { return JSON.parse(atob((api.getToken() || '').split('.')[1] || '')).role === 'ADMIN'; }
    catch { return false; }
  })();
  const [izibizEnabled, setIzibizEnabled] = useState(null);
  const [izibizSaving, setIzibizSaving] = useState(false);
  const [invoices, setInvoices] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState(null);
  // Default: bu ay aralığı (Dashboard ile aynı default).
  const _today = new Date().toISOString().slice(0, 10);
  const _firstOfMonth = `${_today.slice(0, 7)}-01`;
  const [filter, setFilter] = useState({ status: '', branchId: '', startDate: _firstOfMonth, endDate: _today });
  const [branches, setBranches] = useState([]);
  // Server-side pagination
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [search, setSearch] = useState('');

  // Faturasız ödemeler
  const [uninvoiced, setUninvoiced] = useState([]);
  const [uninvoicedTotal, setUninvoicedTotal] = useState(0);
  const [uninvoicedTotalAmount, setUninvoicedTotalAmount] = useState(0);

  // Plaka sorgulama
  const [searchPlate, setSearchPlate] = useState('');
  const [plateInvoices, setPlateInvoices] = useState(null);
  const [plateSearching, setPlateSearching] = useState(false);

  // Önizleme modal
  const [previewInvoice, setPreviewInvoice] = useState(null);

  // Kurumsal fatura modal
  const [corpModal, setCorpModal] = useState(null); // invoice object
  const [corpForm, setCorpForm] = useState({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' });
  const [corpSubmitting, setCorpSubmitting] = useState(false);

  // Fatura kes modal (münferit/kurumsal seçim)
  const [invoiceModal, setInvoiceModal] = useState(null); // payment object
  const [invoiceType, setInvoiceType] = useState('munferit'); // munferit | kurumsal
  const [invoiceCorpForm, setInvoiceCorpForm] = useState({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' });
  const [invoiceSubmitting, setInvoiceSubmitting] = useState(false);

  // Kurumsal fatura düzenle & tekrar gönder modal
  const [corpRetryModal, setCorpRetryModal] = useState(null);
  const [corpRetryForm, setCorpRetryForm] = useState({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' });
  const [corpRetrySubmitting, setCorpRetrySubmitting] = useState(false);

  // SMS Gönder modal
  const [smsModal, setSmsModal] = useState(null); // invoice row
  const [smsPhone, setSmsPhone] = useState('');
  const [smsSubmitting, setSmsSubmitting] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const params = { limit: pageSize, offset: page * pageSize };
      if (filter.status) params.status = filter.status;
      if (filter.branchId) params.branchId = filter.branchId;
      if (filter.startDate) params.startDate = filter.startDate;
      if (filter.endDate) params.endDate = filter.endDate;
      if (search.trim()) params.search = search.trim();
      // Tarih filtresi ödeme tarihi (payment.paidAt) üzerinden
      params.dateField = 'paidAt';
      const [inv, st, br, unInv] = await Promise.all([
        api.getInvoices(params),
        api.getInvoiceStats({ branchId: filter.branchId, startDate: filter.startDate, endDate: filter.endDate }),
        branches.length ? Promise.resolve(branches) : api.getBranches(),
        api.getUninvoicedPayments({
          branchId: filter.branchId,
          startDate: filter.startDate,
          endDate: filter.endDate,
          limit: 1000,
          offset: 0,
          paginated: true,
        }),
      ]);
      setInvoices(inv.invoices || []);
      setTotal(inv.total || 0);
      setStats(st);
      setUninvoiced(unInv.payments || []);
      setUninvoicedTotal(unInv.total || 0);
      setUninvoicedTotalAmount(unInv.totalAmount || 0);
      if (!branches.length) setBranches(br);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, [filter.status, filter.branchId, filter.startDate, filter.endDate, page, pageSize, search]);
  useEffect(() => { setPage(0); }, [filter.status, filter.branchId, filter.startDate, filter.endDate, search]);

  // İZİBİZ entegrasyonu durumu
  useEffect(() => {
    api.getInvoiceSettings().then(s => setIzibizEnabled(!!s.izibizEnabled)).catch(() => {});
  }, []);

  const toggleIzibiz = async () => {
    if (!isAdmin || izibizSaving) return;
    const next = !izibizEnabled;
    setIzibizSaving(true);
    try {
      const r = await api.setInvoiceSettings({ izibizEnabled: next });
      setIzibizEnabled(!!r.izibizEnabled);
      notify.success(`İZİBİZ entegrasyonu ${next ? 'açıldı' : 'kapatıldı'}`);
    } catch (e) {
      notify.error(e.message || 'Ayar güncellenemedi');
    } finally {
      setIzibizSaving(false);
    }
  };

  const handleRetry = async (id) => {
    try {
      await api.retryInvoice(id);
      notify.success('Fatura tekrar gönderildi');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleCancel = async (id) => {
    if (!confirm('Bu faturayı iptal etmek istediğinizden emin misiniz?')) return;
    try {
      await api.cancelInvoice(id);
      notify.success('Fatura iptal edildi');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDeliver = async (id) => {
    try {
      await api.deliverInvoice(id);
      notify.success('SMS gönderildi');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const openSmsModal = (row) => {
    setSmsModal(row);
    setSmsPhone(row.buyerPhone || '');
  };

  const handleSendSms = async () => {
    if (!smsPhone.trim()) { notify.error('Telefon numarası zorunludur'); return; }
    setSmsSubmitting(true);
    try {
      await api.deliverInvoiceSms(smsModal.id, smsPhone.trim());
      notify.success('SMS gönderildi');
      setSmsModal(null);
      setSmsPhone('');
      loadData();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setSmsSubmitting(false);
    }
  };

  // Plaka ile sorgula
  const handlePlateSearch = async (e) => {
    e.preventDefault();
    if (!searchPlate.trim()) return;
    setPlateSearching(true);
    setPlateInvoices(null);
    try {
      const result = await api.getInvoicesByPlate(searchPlate.replace(/\s/g, ''));
      setPlateInvoices(result);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setPlateSearching(false);
    }
  };

  // Fatura kes (münferit veya kurumsal)
  const handleCreateInvoice = async () => {
    setInvoiceSubmitting(true);
    try {
      const body = {};
      if (invoiceType === 'kurumsal') {
        if (!invoiceCorpForm.companyName || !invoiceCorpForm.taxNo) { notify.error('Şirket unvanı ve VKN zorunludur'); setInvoiceSubmitting(false); return; }
        body.corporate = invoiceCorpForm;
      }
      await api.createInvoiceForPayment(invoiceModal.id, body);
      notify.success(invoiceType === 'kurumsal' ? 'Kurumsal fatura oluşturuldu' : 'Münferit fatura oluşturuldu');
      setInvoiceModal(null);
      loadData();
    } catch (e) { notify.error(e.message); }
    finally { setInvoiceSubmitting(false); }
  };

  // Kurumsal fatura düzenle & tekrar gönder
  const handleCorpRetry = async () => {
    if (!corpRetryForm.companyName || !corpRetryForm.taxNo) { notify.error('Şirket unvanı ve VKN zorunludur'); return; }
    setCorpRetrySubmitting(true);
    try {
      await api.updateAndRetryInvoice(corpRetryModal.id, corpRetryForm);
      notify.success('Fatura güncellendi ve tekrar gönderildi');
      setCorpRetryModal(null);
      loadData();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setCorpRetrySubmitting(false);
    }
  };

  // Kurumsal fatura kes
  const handleCorporateReissue = async () => {
    if (!corpForm.companyName || !corpForm.taxNo) { notify.error('Şirket unvanı ve VKN zorunludur'); return; }
    setCorpSubmitting(true);
    try {
      await api.reissueCorporateInvoice(corpModal.id, corpForm);
      notify.success('Kurumsal fatura kesildi');
      setCorpModal(null);
      setCorpForm({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' });
      loadData();
      if (plateInvoices) handlePlateSearch({ preventDefault: () => {} });
    } catch (err) {
      notify.error(err.message);
    } finally {
      setCorpSubmitting(false);
    }
  };

  const getPlate = (row) =>
    row.plateNumber || row.payment?.vehicleLog?.plateNumber || row.payment?.subscriber?.plateNumber || '-';

  const columns = [
    { key: 'invoiceNumber', label: 'Fatura No', render: (v) => (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, fontWeight: 600 }}>{v || '-'}</span>
    )},
    { key: 'plate', label: 'Plaka', render: (_, row) => <span className="plate-badge">{getPlate(row)}</span> },
    { key: 'documentType', label: 'Tip', render: (v) => {
      const isEFatura = v === 'EFATURA';
      return (
        <span style={{
          padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 700,
          color: isEFatura ? '#a855f7' : 'var(--accent-cyan)',
          background: isEFatura ? 'rgba(168,85,247,0.12)' : 'rgba(14,165,233,0.12)',
          border: `1px solid ${isEFatura ? 'rgba(168,85,247,0.3)' : 'rgba(14,165,233,0.3)'}`,
          whiteSpace: 'nowrap',
        }}>
          {isEFatura ? 'e-Fatura' : 'e-Arşiv'}
        </span>
      );
    }},
    { key: 'buyerName', label: 'Alıcı', render: (v) => v || '-' },
    { key: 'branchName', label: 'Şube', render: (_, row) => row.branch?.name || '-' },
    { key: 'totalAmount', label: 'Tutar', render: (v) => (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-green)' }}>
        ₺{parseFloat(v).toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
      </span>
    )},
    { key: 'status', label: 'Durum', render: (v) => (
      <span style={{
        padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700,
        color: STATUS_CLASS[v] || 'var(--text-muted)',
        background: `color-mix(in srgb, ${STATUS_CLASS[v] || 'var(--text-muted)'} 12%, transparent)`,
      }}>
        {STATUS_LABELS[v] || v}
      </span>
    )},
    { key: 'createdAt', label: 'Tarih', render: (v) => v ? new Date(v).toLocaleString('tr-TR') : '-',
      style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 },
    },
    { key: 'actions', label: '', render: (_, row) => (
      <div style={{ display: 'flex', gap: 4 }}>
        {row.ublXml && (
          <button onClick={() => setPreviewInvoice(row)} title="Fatura Önizle"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-blue)', cursor: 'pointer' }}>
            <Eye size={14} />
          </button>
        )}
        {row.status === 'FAILED' && !row.buyerTaxNo && (
          <button onClick={() => handleRetry(row.id)} title="Tekrar Dene"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-orange)', cursor: 'pointer' }}>
            <RefreshCw size={14} />
          </button>
        )}
        {row.status === 'FAILED' && row.buyerTaxNo && (
          <button onClick={() => { setCorpRetryModal(row); setCorpRetryForm({ companyName: row.buyerName || '', taxNo: row.buyerTaxNo || '', taxOffice: '', address: '', email: row.buyerEmail || '', phone: row.buyerPhone || '' }); }}
            title="Düzenle ve Tekrar Gönder"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-orange)', cursor: 'pointer' }}>
            <RefreshCw size={14} />
          </button>
        )}
        {row.status === 'SUCCEEDED' && (
          <button onClick={() => openSmsModal(row)} title="SMS Gönder"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-blue)', cursor: 'pointer' }}>
            <Send size={14} />
          </button>
        )}
        {row.status !== 'CANCELLED' && row.status !== 'SUCCEEDED' && (
          <button onClick={() => handleCancel(row.id)} title="İptal Et"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-red)', cursor: 'pointer' }}>
            <XCircle size={14} />
          </button>
        )}
        {(row.status === 'SUCCEEDED' || row.status === 'QUEUED' || row.status === 'SENT') && !row.buyerTaxNo && (
          <button onClick={() => { setCorpModal(row); setCorpForm({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' }); }}
            title="Kurumsal Fatura Kes"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-cyan)', cursor: 'pointer' }}>
            <Building2 size={14} />
          </button>
        )}
      </div>
    )},
  ];

  return (
    <div className="fade-in">
      {/* İZİBİZ entegrasyonu aç/kapa (e-Arşiv/e-Fatura kill-switch) */}
      {izibizEnabled !== null && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', flexWrap: 'wrap' }}>
            <FileText size={16} style={{ color: izibizEnabled ? 'var(--accent-green)' : 'var(--text-muted)' }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>e-Arşiv / e-Fatura (İZİBİZ) Entegrasyonu</span>
            <span style={{
              fontSize: 12, fontWeight: 600, padding: '2px 10px', borderRadius: 12,
              background: izibizEnabled ? 'rgba(34,197,94,.15)' : 'rgba(239,68,68,.15)',
              color: izibizEnabled ? 'var(--accent-green)' : 'var(--accent-red)',
            }}>
              {izibizEnabled ? 'AÇIK' : 'KAPALI'}
            </span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {izibizEnabled
                ? 'Tahsil edilen (ödemesi alınmış) faturalara otomatik e-Arşiv/e-Fatura kesilir.'
                : 'Kapalı — fatura kesilmez/gönderilmez, hata da vermez.'}
            </span>
            <button
              className={`btn ${izibizEnabled ? 'btn-outline' : 'btn-primary'}`}
              disabled={!isAdmin || izibizSaving}
              onClick={toggleIzibiz}
              style={{ marginLeft: 'auto', padding: '6px 16px', fontSize: 13 }}
              title={isAdmin ? '' : 'Yalnız ADMIN değiştirebilir'}
            >
              {izibizSaving ? '...' : (izibizEnabled ? 'Kapat' : 'Aç')}
            </button>
          </div>
        </div>
      )}

      {/* İstatistikler */}
      {stats && (
        <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <div className="stat-card">
            <div className="stat-label">Toplam Fatura</div>
            <div className="stat-value">{stats.total}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Başarılı</div>
            <div className="stat-value" style={{ color: 'var(--accent-green)' }}>{stats.succeeded}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Başarısız</div>
            <div className="stat-value" style={{ color: 'var(--accent-red)' }}>{stats.failed}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Faturalanan Tutar</div>
            <div className="stat-value" style={{ color: 'var(--accent-green)' }}>
              ₺{stats.totalInvoicedAmount.toLocaleString('tr-TR', { minimumFractionDigits: 0 })}
            </div>
          </div>
        </div>
      )}

      {/* Plaka sorgu (üstte ayrı dursun) */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, padding: '12px 16px', alignItems: 'center', flexWrap: 'wrap' }}>
          <FileText size={16} style={{ color: 'var(--text-muted)' }} />
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Plaka ile fatura sorgu:</span>
          <form onSubmit={handlePlateSearch} style={{ display: 'flex', gap: 6 }}>
            <input className="form-input" placeholder="Plaka ile sorgula" value={searchPlate}
              onChange={(e) => setSearchPlate(e.target.value.toUpperCase())}
              style={{ width: 180, padding: '6px 10px', fontSize: 13 }} />
            <button type="submit" className="btn btn-primary" disabled={plateSearching}
              style={{ padding: '6px 12px', fontSize: 12 }}>
              <Search size={13} />
            </button>
            {plateInvoices && (
              <button type="button" className="btn btn-outline"
                onClick={() => { setPlateInvoices(null); setSearchPlate(''); }}
                style={{ padding: '6px 10px', fontSize: 12 }}>
                Temizle
              </button>
            )}
          </form>
          <span style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--text-muted)' }}>{total} fatura</span>
        </div>
      </div>

      {/* Faturasız Ödemeler */}
      {uninvoicedTotal > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <CreditCard size={14} style={{ color: 'var(--accent-orange)' }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>Faturasız Ödemeler</span>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              <strong style={{ color: 'var(--text)' }}>{uninvoicedTotal}</strong> ödeme
            </span>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>·</span>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              Toplam: <strong style={{ color: 'var(--accent-green)', fontFamily: "'JetBrains Mono',monospace" }}>
                ₺{uninvoicedTotalAmount.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </strong>
            </span>
            {(filter.startDate || filter.endDate || filter.branchId) && (
              <span style={{ fontSize: 11, color: 'var(--accent-orange)', padding: '2px 8px', background: 'rgba(249,115,22,0.08)', borderRadius: 10, fontWeight: 600 }}>filtre aktif</span>
            )}
          </div>
          <DataTable
            data={uninvoiced.map(p => ({
              ...p,
              _plate: p.vehicleLog?.plateNumber || p.subscriber?.plateNumber || '-',
              _branch: p.branch?.name || '-',
              _amount: parseFloat(p.amount),
              _paidAt: p.paidAt,
              _duration: p.vehicleLog?.duration,
            }))}
            columns={[
              { key: '_plate', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
              { key: '_branch', label: 'Şube' },
              { key: '_amount', label: 'Tutar', render: (v) => (
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-green)' }}>
                  ₺{v.toFixed(2)}
                </span>
              ) },
              { key: '_paidAt', label: 'Ödeme Tarihi', render: (v) => (
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12 }}>
                  {v ? new Date(v).toLocaleString('tr-TR') : '-'}
                </span>
              ) },
              { key: '_duration', label: 'Süre', render: (v) => (
                <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12 }}>
                  {v ? `${v} dk` : '-'}
                </span>
              ) },
              { key: 'id', label: 'İşlem', render: (_v, row) => (
                <button
                  className="btn btn-sm btn-primary"
                  style={{ padding: '4px 12px', fontSize: 11 }}
                  onClick={() => { setInvoiceModal(row); setInvoiceType('munferit'); setInvoiceCorpForm({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' }); }}
                >
                  <FileText size={12} /> Fatura Kes
                </button>
              ) },
            ]}
            searchPlaceholder="Plaka, şube ara..."
            defaultPageSize={20}
            emptyMessage="Faturası kesilecek ödeme yok"
          />
        </div>
      )}

      {/* Plaka sorgulama sonuçları */}
      {plateInvoices && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Search size={14} style={{ color: 'var(--accent-blue)' }} />
            <span style={{ fontWeight: 600, fontSize: 14 }}>
              Plaka Sorgulama: <span className="plate-badge">{searchPlate}</span>
            </span>
            <span style={{ fontSize: 13, color: 'var(--text-muted)', marginLeft: 8 }}>{plateInvoices.length} fatura</span>
          </div>
          {plateInvoices.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
              Bu plakaya ait fatura bulunamadı
            </div>
          ) : (
            <DataTable
              columns={columns}
              data={plateInvoices}
              loading={false}
              emptyMessage=""
            />
          )}
        </div>
      )}

      {/* Fatura Listesi */}
      <div className="card">
        {/* Liste başlığı: filtre satırı + Excel butonu */}
        <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, fontSize: 14, marginRight: 4 }}>Fatura Listesi</span>
          <select className="form-select ss-compact" style={{ width: 140, height: 30 }} value={filter.status}
            onChange={(e) => setFilter(f => ({ ...f, status: e.target.value }))}>
            <option value="">Tüm Durumlar</option>
            {Object.entries(STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <div style={{ width: 170 }}>
            <SearchableSelect
              value={filter.branchId}
              onChange={(v) => setFilter(f => ({ ...f, branchId: v }))}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map(b => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
              className="form-select ss-compact"
              portal
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} title="Ödeme tarihine göre filtre">
            <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Ödeme:</span>
            <input type="date" className="form-input" value={filter.startDate}
              onChange={(e) => setFilter(f => ({ ...f, startDate: e.target.value }))}
              style={{ width: 130, padding: '5px 8px', fontSize: 12, height: 30 }} />
            <span style={{ color: 'var(--text-muted)' }}>–</span>
            <input type="date" className="form-input" value={filter.endDate}
              onChange={(e) => setFilter(f => ({ ...f, endDate: e.target.value }))}
              style={{ width: 130, padding: '5px 8px', fontSize: 12, height: 30 }} />
            {(filter.startDate || filter.endDate) && (
              <button type="button"
                onClick={() => setFilter(f => ({ ...f, startDate: '', endDate: '' }))}
                title="Tarih filtresini temizle"
                style={{ padding: '4px 8px', fontSize: 11, background: 'transparent', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer', color: 'var(--text-muted)' }}>
                ✕
              </button>
            )}
          </div>
          <button
            type="button"
            title="Filtreye uyan faturaları Excel'e aktar"
            onClick={async () => {
              try {
                await api.exportInvoicesExcel({
                  branchId: filter.branchId,
                  status: filter.status,
                  startDate: filter.startDate,
                  endDate: filter.endDate,
                  dateField: 'paidAt',
                });
                notify.success('Excel indirildi');
              } catch (err) {
                notify.error(err.message || 'Excel indirme hatası');
              }
            }}
            style={{ marginLeft: 'auto', padding: '6px 12px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6, background: 'rgba(34,197,94,0.12)', color: '#16a34a', border: '1px solid rgba(34,197,94,0.3)', borderRadius: 6, cursor: 'pointer', height: 30 }}
          >
            <Download size={13} /> Excel'e Aktar
          </button>
        </div>
        <DataTable
          columns={columns}
          data={plateInvoices || invoices}
          loading={loading}
          searchPlaceholder="Fatura no ara..."
          emptyMessage="Fatura bulunamadı"
          serverSide={!plateInvoices}
          total={total}
          page={page}
          pageSize={pageSize}
          search={search}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          onSearchChange={setSearch}
        />
      </div>

      {/* Fatura Kes Modal (Münferit/Kurumsal Seçim) */}
      {invoiceModal && (
        <div className="modal-overlay" onClick={() => setInvoiceModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3>Fatura Oluştur</h3>
              <button className="modal-close" onClick={() => setInvoiceModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'rgba(14,165,233,0.08)', border: '1px solid rgba(14,165,233,0.2)', marginBottom: 16, fontSize: 13 }}>
                <strong>Plaka:</strong> <span className="plate-badge">{invoiceModal.vehicleLog?.plateNumber || invoiceModal.subscriber?.plateNumber || '-'}</span><br />
                <strong>Tutar:</strong> ₺{parseFloat(invoiceModal.amount).toFixed(2)}<br />
                <strong>Şube:</strong> {invoiceModal.branch?.name || '-'}
                {invoiceModal.vehicleLog?.duration && <><br /><strong>Süre:</strong> {invoiceModal.vehicleLog.duration} dk</>}
              </div>

              <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                <button
                  className={`btn ${invoiceType === 'munferit' ? 'btn-primary' : 'btn-outline'}`}
                  style={{ flex: 1, padding: '10px 16px' }}
                  onClick={() => setInvoiceType('munferit')}
                >
                  Münferit Fatura
                </button>
                <button
                  className={`btn ${invoiceType === 'kurumsal' ? 'btn-primary' : 'btn-outline'}`}
                  style={{ flex: 1, padding: '10px 16px' }}
                  onClick={() => setInvoiceType('kurumsal')}
                >
                  Kurumsal Fatura
                </button>
              </div>

              {invoiceType === 'munferit' && (
                <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-secondary)', fontSize: 13, color: 'var(--text-secondary)' }}>
                  Fatura <strong>PARKNET MÜŞTERİSİ</strong> adına münferit olarak kesilecektir.
                </div>
              )}

              {invoiceType === 'kurumsal' && (
                <>
                  <div className="form-group">
                    <label>Şirket Unvanı *</label>
                    <input className="form-input" placeholder="ABC Ltd. Şti." value={invoiceCorpForm.companyName}
                      onChange={(e) => setInvoiceCorpForm(f => ({ ...f, companyName: e.target.value }))} />
                  </div>
                  <div className="form-row">
                    <div className="form-group">
                      <label>Vergi Numarası (VKN) *</label>
                      <input className="form-input" placeholder="1234567890" value={invoiceCorpForm.taxNo}
                        onChange={(e) => setInvoiceCorpForm(f => ({ ...f, taxNo: e.target.value }))} maxLength={11} />
                    </div>
                    <div className="form-group">
                      <label>Vergi Dairesi</label>
                      <input className="form-input" placeholder="Yakutiye VD" value={invoiceCorpForm.taxOffice}
                        onChange={(e) => setInvoiceCorpForm(f => ({ ...f, taxOffice: e.target.value }))} />
                    </div>
                  </div>
                  <div className="form-group">
                    <label>Adres</label>
                    <input className="form-input" placeholder="Şirket adresi" value={invoiceCorpForm.address}
                      onChange={(e) => setInvoiceCorpForm(f => ({ ...f, address: e.target.value }))} />
                  </div>
                  <div className="form-row">
                    <div className="form-group">
                      <label>E-posta</label>
                      <input className="form-input" type="email" placeholder="info@firma.com" value={invoiceCorpForm.email}
                        onChange={(e) => setInvoiceCorpForm(f => ({ ...f, email: e.target.value }))} />
                    </div>
                    <div className="form-group">
                      <label>Telefon</label>
                      <input className="form-input" placeholder="0532..." value={invoiceCorpForm.phone}
                        onChange={(e) => setInvoiceCorpForm(f => ({ ...f, phone: e.target.value }))} />
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setInvoiceModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleCreateInvoice}
                disabled={invoiceSubmitting || (invoiceType === 'kurumsal' && (!invoiceCorpForm.companyName || !invoiceCorpForm.taxNo))}>
                <FileText size={15} />
                {invoiceSubmitting ? 'İşleniyor...' : invoiceType === 'kurumsal' ? 'Kurumsal Fatura Kes' : 'Münferit Fatura Kes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fatura Önizleme Modal */}
      {previewInvoice && (
        <div className="modal-overlay" onClick={() => setPreviewInvoice(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 900, width: '95vw', height: '90vh', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-header" style={{ flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0 }}>Fatura Önizleme</h3>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {previewInvoice.invoiceNumber} — ₺{parseFloat(previewInvoice.totalAmount).toFixed(2)}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="btn btn-primary" style={{ padding: '6px 16px', fontSize: 12 }}
                  onClick={() => {
                    const iframe = document.getElementById('invoice-preview-frame');
                    if (iframe) iframe.contentWindow.print();
                  }}>
                  Yazdır
                </button>
                <button className="modal-close" onClick={() => setPreviewInvoice(null)}><X size={18} /></button>
              </div>
            </div>
            <div style={{ flex: 1, overflow: 'hidden' }}>
              <iframe
                id="invoice-preview-frame"
                src={api.getInvoicePreviewUrl(previewInvoice.id)}
                style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
                title="Fatura Önizleme"
              />
            </div>
          </div>
        </div>
      )}

      {/* Kurumsal Fatura Modal */}
      {corpModal && (
        <div className="modal-overlay" onClick={() => setCorpModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3>Kurumsal Fatura Düzenle</h3>
              <button className="modal-close" onClick={() => setCorpModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'rgba(14,165,233,0.08)', border: '1px solid rgba(14,165,233,0.2)', marginBottom: 16, fontSize: 13 }}>
                <strong>Mevcut Fatura:</strong> {corpModal.invoiceNumber}<br />
                <strong>Tutar:</strong> ₺{parseFloat(corpModal.totalAmount).toFixed(2)}<br />
                <strong>Plaka:</strong> {getPlate(corpModal)}<br />
                <div style={{ marginTop: 8, color: 'var(--accent-orange)', fontWeight: 600, fontSize: 12 }}>
                  Muhtelif fatura iptal edilip kurumsal bilgilerle yeni fatura kesilecektir.
                </div>
              </div>
              <div className="form-group">
                <label>Şirket Unvanı *</label>
                <input className="form-input" placeholder="ABC Ltd. Şti." value={corpForm.companyName}
                  onChange={(e) => setCorpForm(f => ({ ...f, companyName: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Vergi Numarası (VKN) *</label>
                  <input className="form-input" placeholder="1234567890" value={corpForm.taxNo}
                    onChange={(e) => setCorpForm(f => ({ ...f, taxNo: e.target.value }))} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Vergi Dairesi</label>
                  <input className="form-input" placeholder="Yakutiye VD" value={corpForm.taxOffice}
                    onChange={(e) => setCorpForm(f => ({ ...f, taxOffice: e.target.value }))} />
                </div>
              </div>
              <div className="form-group">
                <label>Adres</label>
                <input className="form-input" placeholder="Şirket adresi" value={corpForm.address}
                  onChange={(e) => setCorpForm(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" type="email" placeholder="info@firma.com" value={corpForm.email}
                    onChange={(e) => setCorpForm(f => ({ ...f, email: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" placeholder="0532..." value={corpForm.phone}
                    onChange={(e) => setCorpForm(f => ({ ...f, phone: e.target.value }))} />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setCorpModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleCorporateReissue} disabled={corpSubmitting || !corpForm.companyName || !corpForm.taxNo}>
                <Building2 size={15} />
                {corpSubmitting ? 'İşleniyor...' : 'Kurumsal Fatura Kes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Kurumsal Fatura Düzenle & Tekrar Gönder Modal */}
      {corpRetryModal && (
        <div className="modal-overlay" onClick={() => setCorpRetryModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3>Kurumsal Fatura Düzenle</h3>
              <button className="modal-close" onClick={() => setCorpRetryModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', marginBottom: 16, fontSize: 13 }}>
                <strong>Fatura:</strong> {corpRetryModal.invoiceNumber}<br />
                <strong>Tutar:</strong> ₺{parseFloat(corpRetryModal.totalAmount).toFixed(2)}<br />
                <strong>Hata:</strong> <span style={{ color: 'var(--accent-red)' }}>{corpRetryModal.errorMessage || 'Bilinmeyen hata'}</span>
                <div style={{ marginTop: 8, color: 'var(--accent-orange)', fontWeight: 600, fontSize: 12 }}>
                  Bilgileri düzenleyip tekrar gönderebilirsiniz.
                </div>
              </div>
              <div className="form-group">
                <label>Şirket Unvanı *</label>
                <input className="form-input" placeholder="ABC Ltd. Şti." value={corpRetryForm.companyName}
                  onChange={(e) => setCorpRetryForm(f => ({ ...f, companyName: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Vergi Numarası (VKN) *</label>
                  <input className="form-input" placeholder="1234567890" value={corpRetryForm.taxNo}
                    onChange={(e) => setCorpRetryForm(f => ({ ...f, taxNo: e.target.value }))} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Vergi Dairesi</label>
                  <input className="form-input" placeholder="Yakutiye VD" value={corpRetryForm.taxOffice}
                    onChange={(e) => setCorpRetryForm(f => ({ ...f, taxOffice: e.target.value }))} />
                </div>
              </div>
              <div className="form-group">
                <label>Adres</label>
                <input className="form-input" placeholder="Şirket adresi" value={corpRetryForm.address}
                  onChange={(e) => setCorpRetryForm(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" type="email" placeholder="info@firma.com" value={corpRetryForm.email}
                    onChange={(e) => setCorpRetryForm(f => ({ ...f, email: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" placeholder="0532..." value={corpRetryForm.phone}
                    onChange={(e) => setCorpRetryForm(f => ({ ...f, phone: e.target.value }))} />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setCorpRetryModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleCorpRetry} disabled={corpRetrySubmitting || !corpRetryForm.companyName || !corpRetryForm.taxNo}>
                <RefreshCw size={15} />
                {corpRetrySubmitting ? 'Gönderiliyor...' : 'Düzenle ve Tekrar Gönder'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SMS Gönder Modal */}
      {smsModal && (
        <div className="modal-overlay" onClick={() => setSmsModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <div className="modal-header">
              <h3>Faturayı SMS ile Gönder</h3>
              <button className="modal-close" onClick={() => setSmsModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-secondary)', marginBottom: 16, fontSize: 13 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Fatura No:</span>
                  <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 600 }}>{smsModal.invoiceNumber}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Tutar:</span>
                  <span style={{ fontWeight: 700, color: 'var(--accent-green)' }}>₺{parseFloat(smsModal.totalAmount).toFixed(2)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>Telefon Numarası</label>
                <input
                  type="tel"
                  className="form-input"
                  placeholder="5XX XXX XX XX"
                  value={smsPhone}
                  onChange={(e) => setSmsPhone(e.target.value)}
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSendSms(); }}
                />
                <small style={{ color: 'var(--text-muted)', marginTop: 4, display: 'block' }}>
                  Fatura görüntüleme linki bu numaraya SMS olarak gönderilir.
                </small>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setSmsModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSendSms} disabled={smsSubmitting || !smsPhone.trim()}>
                <Send size={15} />
                {smsSubmitting ? 'Gönderiliyor...' : 'SMS Gönder'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
