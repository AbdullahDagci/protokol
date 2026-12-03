import { useState, useEffect } from 'react';
import { Plus, X, Edit2, Trash2, Upload, Ban } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import { formatPlate } from '../utils/formatPlate';
import BulkImportModal from '../components/BulkImportModal';
import SearchableSelect from '../components/SearchableSelect';

export default function BlacklistPage() {
  const [items, setItems] = useState([]);
  const [branches, setBranches] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const notify = useNotification();
  const [form, setForm] = useState({ plateNumber: '', branchId: '', reason: '', notes: '' });

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const [list, br] = await Promise.all([api.getBlacklist(), api.getBranches()]);
      setItems(list);
      setBranches(br);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const filtered = items.filter((i) => !filterBranch || i.branchId === filterBranch || (filterBranch === '__GLOBAL__' && !i.branchId));

  const openCreate = () => { setEditingId(null); setForm({ plateNumber: '', branchId: '', reason: '', notes: '' }); setShowModal(true); };
  const openEdit = (item) => {
    setEditingId(item.id);
    setForm({ plateNumber: item.plateNumber, branchId: item.branchId || '', reason: item.reason, notes: item.notes || '' });
    setShowModal(true);
  };

  const handleSave = async () => {
    try {
      if (!form.plateNumber || !form.reason) { notify.error('Plaka ve sebep zorunludur'); return; }
      const payload = { ...form, branchId: form.branchId || null };
      if (editingId) { await api.updateBlacklistEntry(editingId, payload); notify.success('Kara liste güncellendi'); }
      else { await api.createBlacklistEntry(payload); notify.success('Kara listeye eklendi'); }
      setShowModal(false); setEditingId(null);
      setForm({ plateNumber: '', branchId: '', reason: '', notes: '' });
      await loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id, plate) => {
    if (!confirm(`${plate} plakasını kara listeden çıkarmak istediğinize emin misiniz?`)) return;
    try { await api.deleteBlacklistEntry(id); notify.success('Kara listeden çıkarıldı'); await loadData(); }
    catch (err) { notify.error(err.message); }
  };

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge" style={{ background: 'rgba(239,68,68,0.12)', color: 'var(--accent-red)', border: '1px solid var(--accent-red)' }}>{v}</span> },
    { key: 'branchName', label: 'Kapsam', render: (_, row) => row.branch?.name
        ? <span style={{ color: 'var(--accent-yellow)', fontWeight: 500 }}>{row.branch.name}</span>
        : <span style={{ color: 'var(--accent-red)', fontWeight: 600, fontSize: 11 }}>GLOBAL</span> },
    { key: 'reason', label: 'Sebep', style: { fontWeight: 600 } },
    { key: 'notes', label: 'Not', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'createdByName', label: 'Ekleyen', render: (v) => v || '-', style: { color: 'var(--text-muted)', fontSize: 11 } },
    { key: 'createdAt', label: 'Tarih', render: (v) => new Date(v).toLocaleString('tr-TR'), style: { color: 'var(--text-muted)', fontSize: 11 } },
    { key: '_actions', label: 'İşlem', render: (_, row) => (
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-sm btn-outline" onClick={() => openEdit(row)} title="Düzenle"><Edit2 size={12} /></button>
        <button className="btn btn-sm btn-danger" onClick={() => handleDelete(row.id, row.plateNumber)} title="Kara listeden çıkar"><Trash2 size={12} /></button>
      </div>
    )},
  ];

  return (
    <div className="fade-in">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <Ban size={20} style={{ color: 'var(--accent-red)' }} />
        <h2 style={{ margin: 0 }}>Kara Liste</h2>
        <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 8 }}>
          Bu listedeki plakalar giriş kamerasında engellenir, operatöre alarm gider.
        </span>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ width: 'auto', minWidth: 200 }}>
          <SearchableSelect
            value={filterBranch}
            onChange={(v) => setFilterBranch(v)}
            options={[
              { value: '', label: 'Tüm Kayıtlar' },
              { value: '__GLOBAL__', label: 'Sadece Global' },
              ...branches.map((b) => ({ value: b.id, label: b.name })),
            ]}
            placeholder="Tüm Kayıtlar"
            searchPlaceholder="Şube ara..."
          />
        </div>
        <div>
          <button className="btn btn-outline" onClick={() => setShowImport(true)} style={{ marginRight: 6 }}><Upload size={16} /> Toplu Import</button>
          <button className="btn btn-danger" onClick={openCreate}><Plus size={16} /> Kara Listeye Ekle</button>
        </div>
      </div>

      <div className="card">
        <DataTable columns={columns} data={filtered} loading={loading} searchPlaceholder="Plaka, sebep veya not ara..." emptyMessage="Kara listede kayıt yok" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header" style={{ background: 'rgba(239,68,68,0.08)', borderBottom: '1px solid var(--accent-red)' }}>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--accent-red)' }}>
                <Ban size={18} /> {editingId ? 'Kara Liste Düzenle' : 'Kara Listeye Ekle'}
              </h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Plaka *</label>
                  <input className="form-input" placeholder="25 ABC 123" value={form.plateNumber}
                    onChange={(e) => setForm({ ...form, plateNumber: formatPlate(e.target.value) })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Şube</label>
                  <SearchableSelect
                    value={form.branchId}
                    onChange={(v) => setForm({ ...form, branchId: v })}
                    options={[{ value: '', label: 'Tüm Şubeler (Global)' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
                    placeholder="Tüm Şubeler (Global)"
                    searchPlaceholder="Şube ara..."
                  />
                </div>
              </div>
              <div className="form-group">
                <label>Sebep *</label>
                <input className="form-input" placeholder="Ödeme problemi / güvenlik / vs." value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })} />
              </div>
              <div className="form-group">
                <label>Not (opsiyonel)</label>
                <textarea className="form-input" rows={3} placeholder="Detay..." value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-danger" onClick={handleSave}>{editingId ? 'Güncelle' : 'Kara Listeye Ekle'}</button>
            </div>
          </div>
        </div>
      )}

      {showImport && (
        <BulkImportModal
          title="Toplu Kara Liste Import"
          description="Excel dosyasından toplu plaka ekleyin. İlk satır başlık olarak atlanır."
          templateColumns={[
            { header: 'Plaka', example: '25ABC123' },
            { header: 'Sebep', example: 'Ödeme problemi' },
            { header: 'Not', example: 'Açıklama (opsiyonel)' },
          ]}
          extraFields={
            <div style={{ marginBottom: 10 }}>
              <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Şube (boş bırakırsan global)</label>
              <SearchableSelect
                value={filterBranch === '__GLOBAL__' ? '' : filterBranch}
                onChange={(v) => setFilterBranch(v)}
                options={[{ value: '', label: 'Global (tüm şubeler)' }, ...branches.map(b => ({ value: b.id, label: b.name }))]}
                placeholder="Global"
                searchPlaceholder="Şube ara..."
              />
            </div>
          }
          onUpload={(file) => api.bulkImportBlacklist(file, (filterBranch && filterBranch !== '__GLOBAL__') ? filterBranch : null)}
          onClose={() => { setShowImport(false); loadData(); }}
        />
      )}
    </div>
  );
}
