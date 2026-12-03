import { useState, useEffect } from 'react';
import { Plus, X, Edit2, Trash2, Upload } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import { formatPlate } from '../utils/formatPlate';
import BulkImportModal from '../components/BulkImportModal';
import SearchableSelect from '../components/SearchableSelect';

export default function FreePlatesPage() {
  const [freePlates, setFreePlates] = useState([]);
  const [branches, setBranches] = useState([]);
  const [institutions, setInstitutions] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [filterInstitution, setFilterInstitution] = useState('');
  const [filterCompany, setFilterCompany] = useState('');
  const [filterStatus, setFilterStatus] = useState('active'); // active | passive | all
  const [showModal, setShowModal] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const notify = useNotification();
  // İzinli plakalar her zaman TAM MUAFİYET — sebep/istisna tipi formdan kaldırıldı.
  const [form, setForm] = useState({ plateNumber: '', name: '', description: '', branchId: '', institutionId: '', companyId: '', isActive: true });

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const [plates, br, insts] = await Promise.all([
        api.getFreePlates({ includeInactive: 1 }), api.getBranches(), api.getInstitutions(true),
      ]);
      setFreePlates(plates);
      setBranches(br);
      setInstitutions(insts || []);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  // Seçili kuruma ait şirketler (kademeli seçim — form)
  const companyOptions = institutions.find((i) => i.id === form.institutionId)?.companies || [];
  // Filtre için seçili kuruma ait şirketler (kademeli filtre)
  const filterCompanyOptions = institutions.find((i) => i.id === filterInstitution)?.companies || [];

  const filtered = freePlates.filter((fp) => {
    if (filterBranch && fp.branchId !== filterBranch) return false;
    if (filterInstitution && fp.institutionId !== filterInstitution) return false;
    if (filterCompany && fp.companyId !== filterCompany) return false;
    if (filterStatus === 'active' && !fp.isActive) return false;
    if (filterStatus === 'passive' && fp.isActive) return false;
    return true;
  });

  const openCreate = () => { setEditingId(null); setForm({ plateNumber: '', name: '', description: '', branchId: '', institutionId: '', companyId: '', isActive: true }); setShowModal(true); };
  const openEdit = (fp) => { setEditingId(fp.id); setForm({ plateNumber: fp.plateNumber, name: fp.name, description: fp.description || '', branchId: fp.branchId || '', institutionId: fp.institutionId || '', companyId: fp.companyId || '', isActive: fp.isActive }); setShowModal(true); };

  const handleSave = async () => {
    try {
      // Her zaman tam muafiyet: type FREE, sebep ve istisna tipi yok.
      const payload = { ...form, type: 'FREE', reason: null, exemptionTypeId: null };
      if (editingId) { await api.updateFreePlate(editingId, payload); notify.success('Ücretsiz plaka güncellendi'); }
      else { await api.createFreePlate(payload); notify.success('Ücretsiz plaka eklendi'); }
      setShowModal(false); setForm({ plateNumber: '', name: '', description: '', branchId: '', institutionId: '', companyId: '', isActive: true }); setEditingId(null); await loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu ücretsiz plakayı silmek istediğinize emin misiniz?')) return;
    try { await api.deleteFreePlate(id); notify.success('Ücretsiz plaka silindi'); await loadData(); } catch (err) { notify.error(err.message); }
  };

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
    { key: 'name', label: 'İsim', style: { fontWeight: 600 } },
    { key: 'institution', label: 'Kurum', render: (_, row) => row.institution?.name || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'company', label: 'Şirket', render: (_, row) => row.company?.name || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'branchName', label: 'Şube', render: (_, row) => row.branch?.name || <span style={{ color: 'var(--accent-cyan)', fontWeight: 500 }}>Tüm Şubeler</span> },
    { key: 'isActive', label: 'Durum', render: (v) => (
      <span className={`status-badge status-${v ? 'active' : 'expired'}`}>{v ? 'Aktif' : 'Pasif'}</span>
    )},
    { key: '_actions', label: 'İşlem', render: (_, row) => (
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-sm btn-outline" onClick={() => openEdit(row)} title="Düzenle"><Edit2 size={12} /></button>
        <button className="btn btn-sm btn-danger" onClick={() => handleDelete(row.id)} title="Sil"><Trash2 size={12} /></button>
      </div>
    )},
  ];

  return (
    <div className="fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ minWidth: 150 }}>
            <SearchableSelect
              value={filterBranch}
              onChange={(v) => setFilterBranch(v)}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
            />
          </div>
          <div style={{ minWidth: 190 }}>
            <SearchableSelect
              value={filterInstitution}
              onChange={(v) => { setFilterInstitution(v); setFilterCompany(''); }}
              options={[{ value: '', label: 'Tüm Kurumlar' }, ...institutions.map((i) => ({ value: i.id, label: i.name }))]}
              placeholder="Tüm Kurumlar"
              searchPlaceholder="Kurum ara..."
            />
          </div>
          <div style={{ minWidth: 190 }}>
            <SearchableSelect
              value={filterCompany}
              onChange={(v) => setFilterCompany(v)}
              options={[{ value: '', label: filterInstitution ? 'Tüm Şirketler' : 'Önce kurum seçin' }, ...filterCompanyOptions.map((c) => ({ value: c.id, label: c.name }))]}
              placeholder={filterInstitution ? 'Tüm Şirketler' : 'Önce kurum seçin'}
              searchPlaceholder="Şirket ara..."
            />
          </div>
          <select className="form-select" style={{ minWidth: 120, height: 40 }} value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="active">Aktif</option>
            <option value="passive">Pasif</option>
            <option value="all">Tümü</option>
          </select>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-outline" onClick={() => setShowImport(true)}><Upload size={16} /> Toplu Import</button>
          <button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> Yeni Muaf Plaka</button>
        </div>
      </div>

      <div className="card">
        <DataTable columns={columns} data={filtered} loading={loading} searchPlaceholder="Plaka veya isim ara..." emptyMessage="Kayıt bulunamadı" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760 }}>
            <div className="modal-header">
              <h3>{editingId ? 'Muaf Plaka Düzenle' : 'Yeni Muaf Plaka'}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Plaka</label>
                  <input className="form-input" placeholder="25 ABC 123" value={form.plateNumber} onChange={(e) => setForm({ ...form, plateNumber: formatPlate(e.target.value) })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>İsim / Açıklama</label>
                  <input className="form-input" placeholder="Personel adı veya açıklama" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Kurum</label>
                  <SearchableSelect
                    value={form.institutionId}
                    onChange={(v) => setForm({ ...form, institutionId: v, companyId: '' })}
                    options={[{ value: '', label: 'Seçin (Opsiyonel)' }, ...institutions.map((i) => ({ value: i.id, label: i.name }))]}
                    placeholder="Kurum seçin"
                    searchPlaceholder="Kurum ara..."
                  />
                </div>
                <div className="form-group">
                  <label>Şirket</label>
                  <SearchableSelect
                    value={form.companyId}
                    onChange={(v) => setForm({ ...form, companyId: v })}
                    options={[
                      { value: '', label: form.institutionId ? 'Seçin (Opsiyonel)' : 'Önce kurum seçin' },
                      ...companyOptions.map((c) => ({ value: c.id, label: c.name })),
                    ]}
                    placeholder={form.institutionId ? 'Şirket seçin' : 'Önce kurum seçin'}
                    searchPlaceholder="Şirket ara..."
                  />
                </div>
              </div>
              <div className="form-group">
                <label>Açıklama <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 400 }}>(ek not — opsiyonel)</span></label>
                <input
                  className="form-input"
                  placeholder="Ek açıklama"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Şube</label>
                <SearchableSelect
                  value={form.branchId}
                  onChange={(v) => setForm({ ...form, branchId: v })}
                  options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
                  placeholder="Tüm Şubeler"
                  searchPlaceholder="Şube ara..."
                />
              </div>
              <div className="form-group">
                <label>Durum</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className={`btn ${form.isActive ? 'btn-primary' : 'btn-outline'}`} style={{ flex: 1 }} onClick={() => setForm({ ...form, isActive: true })}>Aktif</button>
                  <button type="button" className={`btn ${!form.isActive ? 'btn-danger' : 'btn-outline'}`} style={{ flex: 1 }} onClick={() => setForm({ ...form, isActive: false })}>Pasif</button>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 5, display: 'block' }}>
                  Pasif plakalar geçiş izni almaz ve cihazlara senkronlanmaz.
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--accent-green)', fontWeight: 600 }}>
                ✓ Bu plaka tam muafiyetli (ücretsiz geçiş) olarak eklenir.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>{editingId ? 'Güncelle' : 'Kaydet'}</button>
            </div>
          </div>
        </div>
      )}

      {showImport && (
        <BulkImportModal
          title="Toplu Muaf Plaka Import"
          description="Excel dosyasından toplu muaf plaka ekleyin. İlk satır başlık olarak atlanır."
          templateColumns={[
            { header: 'Plaka', example: '25ABC123' },
            { header: 'Ad/Açıklama', example: 'Ahmet Yılmaz' },
            { header: 'Sebep', example: 'Kurum personeli' },
            { header: 'Tip', example: 'FREE / GAZI / SEHIT_YAKINI' },
            { header: 'İstisna Kodu', example: 'ENGELLI / GAZI / ...' },
          ]}
          extraFields={
            <div style={{ marginBottom: 10 }}>
              <SearchableSelect
                value={filterBranch}
                onChange={(v) => setFilterBranch(v)}
                options={[{ value: '', label: 'Tüm şubeler (genel)' }, ...branches.map(b => ({ value: b.id, label: b.name }))]}
                placeholder="Tüm şubeler (genel)"
                searchPlaceholder="Şube ara..."
                style={{ fontSize: 11 }}
              />
            </div>
          }
          onUpload={(file) => api.bulkImportFreePlates(file, filterBranch || null)}
          onClose={() => { setShowImport(false); loadData(); }}
        />
      )}
    </div>
  );
}
