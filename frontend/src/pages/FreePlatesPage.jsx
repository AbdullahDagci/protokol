import { useState, useEffect } from 'react';
import { Plus, X, Edit2, Trash2, Building2, User, FileSpreadsheet, FileText, Loader2, RefreshCw } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import { formatPlate } from '../utils/formatPlate';
import SearchableSelect from '../components/SearchableSelect';
import ServiceVehiclesModal from '../components/ServiceVehiclesModal';

const PERSON_CATEGORIES = ['Meclis Üyesi', 'EBB Kurum Personeli', 'Dış Kurum Personeli']; // Şahıs kaydı: Grup seçenekleri
const VEHICLE_KINDS = [
  { value: '0', label: 'Kurum Aracı' },
  { value: '1', label: 'Kiralık Araç' },
  { value: '2', label: 'Şirket Aracı' },
];
const kindLabel = (k) => VEHICLE_KINDS.find((x) => x.value === String(k))?.label;

export default function FreePlatesPage() {
  const [freePlates, setFreePlates] = useState([]);
  const [branches, setBranches] = useState([]);
  const [svcOptions, setSvcOptions] = useState({ firms: [], departments: [] }); // servisteki firma / daire başkanlığı-müdürlük adları
  const [filterBranch, setFilterBranch] = useState('');
  const [filterFirm, setFilterFirm] = useState('');
  const [filterDepartment, setFilterDepartment] = useState('');
  const [filterStatus, setFilterStatus] = useState('active'); // active | passive | all
  const [showModal, setShowModal] = useState(false);
  const [showChooser, setShowChooser] = useState(false); // Yeni kayıt: Kurum / Şahıs seçimi
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [serviceBranch, setServiceBranch] = useState(null); // Protokol şubesi (servisten ekleme yalnız burada)
  const [showService, setShowService] = useState(false);
  const [filterOwner, setFilterOwner] = useState('');
  const [filterKind, setFilterKind] = useState('');
  const [exporting, setExporting] = useState(''); // '' | 'xlsx' | 'pdf'
  const notify = useNotification();
  // Her izinli plaka bir şubeye aittir (şube seçimi zorunlu; kullanıcı yalnız atanmış şubelerini görür).
  const emptyForm = (br = branches) => ({ plateNumber: '', name: '', description: '', branchId: br.length === 1 ? br[0].id : '', firm: '', department: '', vehicleInfo: '', vehicleKind: '', ownerType: 'SAHIS', reference: '', personGroup: '', isActive: true });
  const [form, setForm] = useState(emptyForm([]));

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const [plates, br] = await Promise.all([api.getFreePlates({ includeInactive: 1 }), api.getBranches()]);
      setFreePlates(plates);
      setBranches(br);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
    try { setSvcOptions(await api.getFreePlateServiceOptions()); } catch { /* serbest metin */ }
    try { const info = await api.getFreePlateServiceInfo(); setServiceBranch(info.configured ? info.branch : null); }
    catch { setServiceBranch(null); }
  };

  // Filtre seçenekleri: kayıtlarda geçen farklı firma / birim adları
  const distinct = (key) => [...new Set(freePlates.map((f) => f[key]).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'tr'));

  const filtered = freePlates.filter((fp) => {
    if (filterBranch && fp.branchId !== filterBranch) return false;
    if (filterFirm && fp.firm !== filterFirm) return false;
    if (filterDepartment && fp.department !== filterDepartment) return false;
    if (filterOwner && fp.ownerType !== filterOwner) return false;
    if (filterKind && String(fp.vehicleKind) !== filterKind) return false;
    if (filterStatus === 'active' && !fp.isActive) return false;
    if (filterStatus === 'passive' && fp.isActive) return false;
    return true;
  });

  const openCreate = () => { setEditingId(null); setForm(emptyForm()); setShowModal(true); };
  const openEdit = (fp) => { setEditingId(fp.id); setForm({ plateNumber: fp.plateNumber, name: fp.name, description: fp.description || '', branchId: fp.branchId || '', firm: fp.firm || '', department: fp.department || '', vehicleInfo: fp.vehicleInfo || '', vehicleKind: fp.vehicleKind === null || fp.vehicleKind === undefined ? '' : String(fp.vehicleKind), ownerType: fp.ownerType || 'SAHIS', reference: fp.reference || '', personGroup: fp.personGroup || '', isActive: fp.isActive }); setShowModal(true); };

  const handleSave = async () => {
    try {
      if (!form.branchId) return notify.error('Şube seçimi zorunlu');
      if (form.ownerType !== 'KURUM') {
        if (!PERSON_CATEGORIES.includes(form.personGroup)) return notify.error('Grup seçimi zorunlu');
        if (!form.reference.trim()) return notify.error('Referans zorunlu');
      }
      const payload = form.ownerType === 'KURUM'
        ? { ...form, vehicleKind: form.vehicleKind === '' ? null : Number(form.vehicleKind) }
        : { ...form, reference: form.reference.trim(), firm: '', department: '', vehicleKind: null };
      if (editingId) { await api.updateFreePlate(editingId, payload); notify.success('İzinli plaka güncellendi'); }
      else { await api.createFreePlate(payload); notify.success('İzinli plaka eklendi'); }
      setShowModal(false); setForm(emptyForm()); setEditingId(null); await loadData();
    } catch (err) { notify.error(err.message); }
  };

  const activeFilterCount = [filterBranch, filterFirm, filterDepartment, filterOwner, filterKind].filter(Boolean).length + (filterStatus !== 'active' ? 1 : 0);
  const clearFilters = () => { setFilterBranch(''); setFilterFirm(''); setFilterDepartment(''); setFilterOwner(''); setFilterKind(''); setFilterStatus('active'); };

  // Servisteki güncel bilgileri kurum kayıtlarına uygula (otomatik eşitleme ayrıca periyodik çalışır)
  const [syncing, setSyncing] = useState(false);
  const handleSync = async () => {
    setSyncing(true);
    try {
      const r = await api.syncFreePlatesFromService();
      const n = (r.updated || 0) + (r.linked || 0);
      notify.success(n ? `${r.updated} kayıt güncellendi, ${r.linked || 0} eski kayıt servisle eşleştirildi (Kurum)` : 'Kayıtlar zaten güncel');
      if (n) await loadData();
    } catch (err) { notify.error(err.message); }
    finally { setSyncing(false); }
  };

  // Excel / PDF: mevcut filtrelerle, firma ve daire başkanlığı/müdürlük bazında gruplu
  const handleExport = async (format) => {
    setExporting(format);
    try {
      await api.exportFreePlates(format, { branchId: filterBranch, firm: filterFirm, department: filterDepartment, ownerType: filterOwner, vehicleKind: filterKind, status: filterStatus });
    } catch (err) { notify.error(err.message); }
    finally { setExporting(''); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu izinli plakayı silmek istediğinize emin misiniz?')) return;
    try { await api.deleteFreePlate(id); notify.success('İzinli plaka silindi'); await loadData(); } catch (err) { notify.error(err.message); }
  };

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
    { key: 'name', label: 'Sürücü', render: (v) => v || '-', style: { fontWeight: 600 } },
    { key: 'ownerType', label: 'Tür', render: (v) => (
      <span className={`status-badge status-${v === 'KURUM' ? 'active' : 'expired'}`} style={v === 'KURUM' ? undefined : { background: 'transparent', border: '1px solid var(--border-color, #888)', color: 'var(--text-secondary)' }}>{v === 'KURUM' ? 'Kurum' : 'Şahıs'}</span>
    )},
    { key: 'vehicleKind', label: 'Araç Türü', render: (v) => kindLabel(v) || '-', style: { fontSize: 12 } },
    { key: 'firm', label: 'Firma', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'personGroup', label: 'Grup', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'reference', label: 'Referans', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'description', label: 'Açıklama', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'department', label: 'Daire Başkanlığı / Müdürlük', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
    { key: 'vehicleInfo', label: 'Araç', render: (v) => v || '-', style: { color: 'var(--text-secondary)', fontSize: 12 } },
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

  const fieldLabel = { display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: 0.5 };

  return (
    <div className="fade-in">
      {/* Üst çubuk: kayıt sayısı + işlemler */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          <b style={{ color: 'var(--text-primary)', fontSize: 15 }}>{filtered.length}</b> kayıt
          {activeFilterCount > 0 && <> · {activeFilterCount} filtre aktif</>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {serviceBranch && (
            <button className="btn btn-outline" onClick={handleSync} disabled={syncing} title="Servisteki güncel firma, birim, sürücü ve plaka bilgilerini kurum kayıtlarına uygula">
              {syncing ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />} Servisle Eşitle
            </button>
          )}
          <button className="btn btn-excel" onClick={() => handleExport('xlsx')} disabled={!!exporting || filtered.length === 0} title="Filtrelenen kayıtları firma ve birim bazında Excel'e aktar">
            {exporting === 'xlsx' ? <Loader2 size={16} className="spin" /> : <FileSpreadsheet size={16} />} Excel
          </button>
          <button className="btn btn-pdf" onClick={() => handleExport('pdf')} disabled={!!exporting || filtered.length === 0} title="Filtrelenen kayıtları firma ve birim bazında PDF olarak al">
            {exporting === 'pdf' ? <Loader2 size={16} className="spin" /> : <FileText size={16} />} PDF
          </button>
          <span style={{ width: 1, height: 26, background: 'var(--border)', margin: '0 4px' }} />
          <button className="btn btn-primary" onClick={() => setShowChooser(true)}><Plus size={16} /> Yeni Kayıt</button>
        </div>
      </div>

      {/* Filtreler */}
      <div className="card" style={{ overflow: 'visible', padding: 16, marginBottom: 14 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, alignItems: 'end' }}>
          <div>
            <label style={fieldLabel}>Şube</label>
            <SearchableSelect
              value={filterBranch}
              onChange={(v) => setFilterBranch(v)}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
            />
          </div>
          <div>
            <label style={fieldLabel}>Firma</label>
            <SearchableSelect
              value={filterFirm}
              onChange={(v) => setFilterFirm(v)}
              options={[{ value: '', label: 'Tüm Firmalar' }, ...distinct('firm').map((x) => ({ value: x, label: x }))]}
              placeholder="Tüm Firmalar"
              searchPlaceholder="Firma ara..."
            />
          </div>
          <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
            <label style={fieldLabel}>Daire Başkanlığı / Müdürlük</label>
            <SearchableSelect
              value={filterDepartment}
              onChange={(v) => setFilterDepartment(v)}
              options={[{ value: '', label: 'Tüm Daire Başkanlığı / Müdürlük' }, ...distinct('department').map((x) => ({ value: x, label: x }))]}
              placeholder="Tüm Daire Başkanlığı / Müdürlük"
              searchPlaceholder="Birim ara..."
            />
          </div>
          <div>
            <label style={fieldLabel}>Araç Türü</label>
            <SearchableSelect
              value={filterKind}
              onChange={(v) => setFilterKind(v)}
              options={[{ value: '', label: 'Tüm Araç Türleri' }, ...VEHICLE_KINDS]}
              placeholder="Tüm Araç Türleri"
              searchPlaceholder="Tür ara..."
            />
          </div>
          <div>
            <label style={fieldLabel}>Tür</label>
            <SearchableSelect
              value={filterOwner}
              onChange={(v) => setFilterOwner(v)}
              options={[{ value: '', label: 'Tüm Türler' }, { value: 'KURUM', label: 'Kurum' }, { value: 'SAHIS', label: 'Şahıs' }]}
              placeholder="Tüm Türler"
              searchPlaceholder="Tür ara..."
            />
          </div>
          <div>
            <label style={fieldLabel}>Durum</label>
            <SearchableSelect
              value={filterStatus}
              onChange={(v) => setFilterStatus(v || 'active')}
              options={[{ value: 'active', label: 'Aktif' }, { value: 'passive', label: 'Pasif' }, { value: 'all', label: 'Tümü' }]}
              placeholder="Aktif"
              searchPlaceholder="Durum ara..."
            />
          </div>
          <div>
            <button className="btn btn-outline" style={{ width: '100%', height: 40, justifyContent: 'center' }} onClick={clearFilters} disabled={activeFilterCount === 0}>
              <X size={14} /> Filtreleri Temizle
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <DataTable columns={columns} data={filtered} loading={loading} searchPlaceholder="Plaka, sürücü, firma veya birim ara..." emptyMessage="Kayıt bulunamadı" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760 }}>
            <div className="modal-header">
              <h3>{editingId ? 'İzinli Plaka Düzenle' : 'Yeni Kayıt — Şahıs'}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Plaka</label>
                  <input className="form-input" placeholder="25 ABC 123" value={form.plateNumber} onChange={(e) => setForm({ ...form, plateNumber: formatPlate(e.target.value) })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Sürücü (Ad Soyad)</label>
                  <input className="form-input" placeholder="Sürücü adı soyadı" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
              </div>
              {form.ownerType === 'KURUM' ? (
              <div className="form-row">
                <div className="form-group">
                  <label>Firma</label>
                  {svcOptions.firms.length > 0 ? (
                    <SearchableSelect
                      value={form.firm}
                      onChange={(v) => setForm({ ...form, firm: v })}
                      options={[{ value: '', label: 'Seçin (Opsiyonel)' }, ...(form.firm && !svcOptions.firms.includes(form.firm) ? [form.firm] : []).concat(svcOptions.firms).map((x) => (typeof x === 'string' ? { value: x, label: x } : x))]}
                      placeholder="Firma seçin"
                      searchPlaceholder="Firma ara..."
                    />
                  ) : (
                    <input className="form-input" placeholder="Firma" value={form.firm} onChange={(e) => setForm({ ...form, firm: e.target.value })} />
                  )}
                </div>
                <div className="form-group">
                  <label>Daire Başkanlığı / Müdürlük</label>
                  {svcOptions.departments.length > 0 ? (
                    <SearchableSelect
                      value={form.department}
                      onChange={(v) => setForm({ ...form, department: v })}
                      options={[{ value: '', label: 'Seçin (Opsiyonel)' }, ...(form.department && !svcOptions.departments.includes(form.department) ? [form.department] : []).concat(svcOptions.departments).map((x) => ({ value: x, label: x }))]}
                      placeholder="Daire başkanlığı / müdürlük seçin"
                      searchPlaceholder="Birim ara..."
                    />
                  ) : (
                    <input className="form-input" placeholder="Daire Başkanlığı / Müdürlük" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
                  )}
                </div>
              </div>
              ) : (
                <>
                  <div className="form-group">
                    <div className="ios-radio-list" role="radiogroup" aria-label="Kişi grubu">
                      {PERSON_CATEGORIES.map((c) => (
                        <div key={c} className={`ios-radio-row ${form.personGroup === c ? 'active' : ''}`} onClick={() => setForm({ ...form, personGroup: c })}>
                          <span>{c}</span>
                          <input type="radio" name="personCategory" className="ios-radio" checked={form.personGroup === c} onChange={() => setForm({ ...form, personGroup: c })} onClick={(e) => e.stopPropagation()} />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="form-group">
                    <label>Referans <span style={{ color: 'var(--accent-red)' }}>*</span></label>
                    <input className="form-input" placeholder="Kaydı kimin referansıyla yapıyorsunuz?" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
                  </div>
                </>
              )}
              {editingId && (
                <div className="form-group">
                  <label>Kayıt Türü</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className={`btn ${form.ownerType === 'KURUM' ? 'btn-primary' : 'btn-outline'}`} style={{ flex: 1 }} onClick={() => setForm({ ...form, ownerType: 'KURUM' })}>Kurum</button>
                    <button type="button" className={`btn ${form.ownerType === 'SAHIS' ? 'btn-primary' : 'btn-outline'}`} style={{ flex: 1 }} onClick={() => setForm({ ...form, ownerType: 'SAHIS' })}>Şahıs</button>
                  </div>
                </div>
              )}
              {form.ownerType === 'KURUM' && (
              <div className="form-group">
                <label>Araç Türü</label>
                <SearchableSelect
                  value={form.vehicleKind}
                  onChange={(v) => setForm({ ...form, vehicleKind: v })}
                  options={[{ value: '', label: 'Seçin (Opsiyonel)' }, ...VEHICLE_KINDS]}
                  placeholder="Araç türü seçin"
                  searchPlaceholder="Tür ara..."
                />
              </div>
              )}
              <div className="form-group">
                <label>Araç Bilgisi <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 400 }}>(marka, cins, renk, model yılı — opsiyonel)</span></label>
                <input className="form-input" placeholder="Örn. FORD · PİCK-UP · BEYAZ · 2022" value={form.vehicleInfo} onChange={(e) => setForm({ ...form, vehicleInfo: e.target.value })} />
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

      {showChooser && (
        <div className="modal-overlay" onClick={() => setShowChooser(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>Yeni Kayıt</h3>
              <button className="modal-close" onClick={() => setShowChooser(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)' }}>Kayıt türünü seçin.</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {[
                  { key: 'KURUM', icon: <Building2 size={26} />, title: 'Kurum', desc: serviceBranch ? `Araç servisinden listeden seçerek ekle (${serviceBranch.name})` : 'Yalnız Protokol şubesine yetkili kullanıcılar için', disabled: !serviceBranch },
                  { key: 'SAHIS', icon: <User size={26} />, title: 'Şahıs', desc: 'Plaka ve bilgileri elle gir', disabled: false },
                ].map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    disabled={o.disabled}
                    onClick={() => { setShowChooser(false); if (o.key === 'KURUM') setShowService(true); else openCreate(); }}
                    style={{
                      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, textAlign: 'center',
                      padding: '22px 14px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent',
                      color: 'var(--text-primary)', cursor: o.disabled ? 'not-allowed' : 'pointer', opacity: o.disabled ? 0.45 : 1,
                    }}
                    onMouseEnter={(e) => { if (!o.disabled) e.currentTarget.style.borderColor = 'var(--accent-blue)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}
                  >
                    <span style={{ color: 'var(--accent-blue)' }}>{o.icon}</span>
                    <span style={{ fontSize: 16, fontWeight: 700 }}>{o.title}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.4 }}>{o.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {showService && serviceBranch && (
        <ServiceVehiclesModal
          branchName={serviceBranch.name}
          onClose={(changed) => { setShowService(false); if (changed) loadData(); }}
        />
      )}
    </div>
  );
}
