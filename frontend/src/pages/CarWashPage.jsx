import { useState, useEffect } from 'react';
import { Plus, X, Trash2 } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import { formatPlate } from '../utils/formatPlate';
import SearchableSelect from '../components/SearchableSelect';

const STATUS_LABELS = {
  ACTIVE: { label: 'Aktif', className: 'status-active' },
  USED: { label: 'Kullanıldı', className: 'status-completed' },
  EXPIRED: { label: 'Süresi Doldu', className: 'status-expired' },
  CANCELLED: { label: 'İptal', className: 'status-cancelled' },
};

export default function CarWashPage() {
  const [discounts, setDiscounts] = useState([]);
  const [branches, setBranches] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const notify = useNotification();
  const [form, setForm] = useState({ plateNumber: '', branchId: '', notes: '' });

  useEffect(() => { loadData(); }, [filterBranch, filterStatus]);

  const loadData = async () => {
    try {
      const params = {};
      if (filterBranch) params.branchId = filterBranch;
      if (filterStatus) params.status = filterStatus;
      const [result, br] = await Promise.all([api.getCarWashDiscounts(params), api.getBranches()]);
      setDiscounts(result.data || []);
      setBranches(br);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const handleCreate = async () => {
    if (!form.plateNumber || !form.branchId) {
      notify.error('Plaka ve şube zorunludur');
      return;
    }
    try {
      await api.createCarWashDiscount(form);
      notify.success('Araç yıkama indirimi oluşturuldu');
      setShowModal(false);
      setForm({ plateNumber: '', branchId: '', notes: '' });
      loadData();
    } catch (err) {
      notify.error(err.message || 'Kayıt oluşturulamadı');
    }
  };

  const handleCancel = async (id) => {
    if (!confirm('Bu indirimi iptal etmek istediğinize emin misiniz?')) return;
    try {
      await api.cancelCarWashDiscount(id);
      notify.success('İndirim iptal edildi');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const formatDate = (d) => d ? new Date(d).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
    { key: 'branchName', label: 'Şube', render: (_, row) => row.branch?.name || '-' },
    { key: 'freeMinutes', label: 'Ücretsiz Süre', render: (v) => `${v} dk (${Math.floor(v / 60)} saat)` },
    { key: 'status', label: 'Durum', render: (v) => {
      const s = STATUS_LABELS[v] || { label: v, className: '' };
      return <span className={`status-badge ${s.className}`}>{s.label}</span>;
    }},
    { key: 'createdBy', label: 'Oluşturan', render: (v) => v || '-', style: { color: 'var(--text-secondary)' } },
    { key: 'createdAt', label: 'Oluşturulma', render: (v) => formatDate(v) },
    { key: 'usedAt', label: 'Kullanılma', render: (v) => formatDate(v) },
    { key: 'notes', label: 'Not', render: (v) => v || '-', style: { color: 'var(--text-secondary)' } },
    { key: '_actions', label: 'İşlem', render: (_, row) => row.status === 'ACTIVE' ? (
      <button className="btn btn-sm btn-danger" onClick={() => handleCancel(row.id)} title="İptal Et"><Trash2 size={12} /></button>
    ) : null },
  ];

  return (
    <div className="fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ width: 'auto', minWidth: 160 }}>
            <SearchableSelect
              value={filterBranch}
              onChange={(v) => setFilterBranch(v)}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
            />
          </div>
          <select className="form-select" style={{ width: 'auto', minWidth: 130 }} value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">Tüm Durumlar</option>
            <option value="ACTIVE">Aktif</option>
            <option value="USED">Kullanıldı</option>
            <option value="EXPIRED">Süresi Doldu</option>
            <option value="CANCELLED">İptal</option>
          </select>
        </div>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}><Plus size={16} /> Yeni Yıkama Kaydı</button>
      </div>

      <div className="card">
        <DataTable columns={columns} data={discounts} loading={loading} searchPlaceholder="Plaka ara..." emptyMessage="Kayıt bulunamadı" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Yeni Araç Yıkama İndirimi</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Plaka</label>
                  <input className="form-input" placeholder="25 ABC 123" value={form.plateNumber} onChange={(e) => setForm({ ...form, plateNumber: formatPlate(e.target.value) })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Şube</label>
                  <SearchableSelect
                    value={form.branchId}
                    onChange={(v) => setForm({ ...form, branchId: v })}
                    options={branches.map((b) => ({ value: b.id, label: b.name }))}
                    placeholder="Şube Seçin"
                    searchPlaceholder="Şube ara..."
                  />
                </div>
              </div>
              <div className="form-group">
                <label>Not (Opsiyonel)</label>
                <input className="form-input" placeholder="Açıklama" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
              <div style={{ padding: '8px 12px', background: 'var(--bg-tertiary)', borderRadius: 6, fontSize: 13, color: 'var(--text-secondary)', marginTop: 8 }}>
                2 saat (120 dakika) ücretsiz park hakkı verilecektir. İndirim 24 saat içinde kullanılmazsa otomatik olarak geçersiz olur.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleCreate}>Kaydet</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
