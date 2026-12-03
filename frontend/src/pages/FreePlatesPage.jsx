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
  const [importBranch, setImportBranch] = useState('');
  const notify = useNotification();
  // Her izinli plaka bir şubeye aittir (şube seçimi zorunlu; kullanıcı yalnız atanmış şubelerini görür).
  const emptyForm = (br = branches) => ({ plateNumber: '', name: '', description: '', branchId: br.length === 1 ? br[0].id : '', institutionId: '', companyId: '', isActive: true });
  const [form, setForm] = useState(emptyForm([]));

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

  const openCreate = () => { setEditingId(null); setForm(emptyForm()); setShowModal(true); };
  const openEdit = (fp) => { setEditingId(fp.id); setForm({ plateNumber: fp.plateNumber, name: fp.name, description: fp.description || '', branchId: fp.branchId || '', institutionId: fp.institutionId || '', companyId: fp.companyId || '', isActive: fp.isActive }); setShowModal(true); };

  const handleSave = async () => {
    try {
      if (!form.branchId) return notify.error('Şube seçimi zorunlu');
      if (editingId) { await api.updateFreePlate(editingId, form); notify.success('İzinli plaka güncellendi'); }
      else { await api.createFreePlate(form); notify.success('İzinli plaka eklendi'); }
      setShowModal(false); setForm(emptyForm()); setEditingId(null); await loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu izinli plakayı silmek istediğinize emin misiniz?')) return;
    try { await api.deleteFreePlate(id); notify.success('İzinli plaka silindi'); await loadData(); } catch (err) { notify.error(err.message); }
  };

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
    { key: 'name', label: 'İsim', style: { fontWeight: 600 } },
    { key: 'institution', label: 'Kurum', render: (_, row) => row.institution?.name || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'company', label: 'Şirket', render: (_, row) => row.company?.name || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'branchName', label: 'Şube', render: (_, row) => row.branch?.name || <span style={{ color: 'var(--accent-red)', fontWeight: 600 }} title="Eski sistemden kalan şubesiz kayıt — düzenleyip bir şubeye atayın">Şube atanmamış</span> },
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
          <button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> Yeni İzinli Plaka</button>
        </div>
      </div>

      <div className="card">
        <DataTable columns={columns} data={filtered} loading={loading} searchPlaceholder="Plaka veya isim ara..." emptyMessage="Kayıt bulunamadı" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760 }}>
            <div className="modal-header">
              <h3>{editingId ? 'İzinli Plaka Düzenle' : 'Yeni İzinli Plaka'}</h3>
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
                <label>Şube <span style={{ color: 'var(--accent-red)' }}>*</span></label>
                <SearchableSelect
                  value={form.branchId}
                  onChange={(v) => setForm({ ...form, branchId: v })}
                  options={branches.map((b) => ({ value: b.id, label: b.name }))}
                  placeholder="Şube seçin"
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
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave} disabled={!form.branchId || !form.plateNumber || !form.name}>{editingId ? 'Güncelle' : 'Kaydet'}</button>
            </div>
          </div>
        </div>
      )}

      {showImport && (
        <BulkImportModal
          title="Toplu İzinli Plaka Import"
          description="Excel dosyasından seçili şubeye toplu izinli plaka ekleyin. İlk satır başlık olarak atlanır."
          templateColumns={[
            { header: 'Plaka', example: '25ABC123' },
            { header: 'Ad/Açıklama', example: 'Ahmet Yılmaz' },
            { header: 'Not', example: 'Kurum personeli (opsiyonel)' },
          ]}
          extraFields={
            <div style={{ marginBottom: 10 }}>
              <SearchableSelect
                value={importBranch}
                onChange={(v) => setImportBranch(v)}
                options={branches.map(b => ({ value: b.id, label: b.name }))}
                placeholder="Şube seçin (zorunlu)"
                searchPlaceholder="Şube ara..."
                style={{ fontSize: 11 }}
              />
            </div>
          }
          onUpload={(file) => {
            if (!importBranch) return Promise.reject(new Error('Önce şube seçin'));
            return api.bulkImportFreePlates(file, importBranch);
          }}
          onClose={() => { setShowImport(false); loadData(); }}
        />
      )}
    </div>
  );
}
