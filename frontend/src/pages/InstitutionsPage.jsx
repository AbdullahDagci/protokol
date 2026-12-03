import { useState, useEffect } from 'react';
import { Plus, X, Edit2, Trash2, Building2, Search, ChevronRight } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';

export default function InstitutionsPage() {
  const [institutions, setInstitutions] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [companySearch, setCompanySearch] = useState('');
  const notify = useNotification();

  // modal: { kind: 'institution'|'company', id?, name } — id yoksa yeni kayıt
  const [modal, setModal] = useState(null);

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const insts = await api.getInstitutions(true);
      setInstitutions(insts || []);
      if (insts?.length && !insts.some((i) => i.id === selectedId)) setSelectedId(insts[0].id);
    } catch (err) { notify.error(err.message); }
    finally { setLoading(false); }
  };

  const selected = institutions.find((i) => i.id === selectedId) || null;
  const companies = (selected?.companies || []).filter((c) =>
    !companySearch.trim() || c.name.toLowerCase().includes(companySearch.toLowerCase())
  );

  const save = async () => {
    const name = (modal.name || '').trim();
    if (!name) { notify.error('İsim gerekli'); return; }
    try {
      if (modal.kind === 'institution') {
        if (modal.id) { await api.updateInstitution(modal.id, { name }); notify.success('Kurum güncellendi'); }
        else { const created = await api.createInstitution({ name }); notify.success('Kurum eklendi'); setSelectedId(created.id); }
      } else {
        if (modal.id) { await api.updateCompany(modal.id, { name }); notify.success('Şirket güncellendi'); }
        else { await api.createCompany(selectedId, { name }); notify.success('Şirket eklendi'); }
      }
      setModal(null);
      await loadData();
    } catch (err) { notify.error(err.message); }
  };

  const removeInstitution = async (inst) => {
    if (!confirm(`"${inst.name}" kurumunu ve tüm şirketlerini silmek istediğinize emin misiniz?`)) return;
    try { await api.deleteInstitution(inst.id); notify.success('Kurum silindi'); if (selectedId === inst.id) setSelectedId(null); await loadData(); }
    catch (err) { notify.error(err.message); }
  };

  const removeCompany = async (company) => {
    if (!confirm(`"${company.name}" şirketini silmek istediğinize emin misiniz?`)) return;
    try { await api.deleteCompany(company.id); notify.success('Şirket silindi'); await loadData(); }
    catch (err) { notify.error(err.message); }
  };

  return (
    <div className="fade-in institutions-page">
      <div className="inst-grid">
        {/* Kurumlar (sol panel) */}
        <div className="card inst-panel">
          <div className="inst-panel-head">
            <h3><Building2 size={16} /> Kurumlar</h3>
            <button className="btn btn-primary btn-sm" onClick={() => setModal({ kind: 'institution', name: '' })}><Plus size={14} /> Yeni</button>
          </div>
          <div className="inst-list">
            {loading ? (
              <div className="inst-empty">Yükleniyor...</div>
            ) : institutions.length === 0 ? (
              <div className="inst-empty">Henüz kurum eklenmemiş.</div>
            ) : institutions.map((inst) => (
              <div
                key={inst.id}
                onClick={() => setSelectedId(inst.id)}
                className={`inst-row ${selectedId === inst.id ? 'active' : ''}`}
              >
                <ChevronRight size={14} className="inst-row-caret" />
                <span className="inst-row-name" title={inst.name}>{inst.name}</span>
                <span className="inst-chip">{inst.companies?.length || 0}</span>
                <span className="inst-row-actions">
                  <button className="icon-btn" onClick={(e) => { e.stopPropagation(); setModal({ kind: 'institution', id: inst.id, name: inst.name }); }} title="Düzenle"><Edit2 size={13} /></button>
                  <button className="icon-btn danger" onClick={(e) => { e.stopPropagation(); removeInstitution(inst); }} title="Sil"><Trash2 size={13} /></button>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Şirketler (sağ panel) */}
        <div className="card inst-panel">
          <div className="inst-panel-head">
            <div className="inst-panel-title">
              <h3>Şirketler</h3>
              {selected && <span className="inst-subtitle">{selected.name}</span>}
              {selected && <span className="inst-chip solid">{selected.companies?.length || 0}</span>}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {selected && (selected.companies?.length || 0) > 0 && (
                <div className="inst-search">
                  <Search size={14} />
                  <input value={companySearch} onChange={(e) => setCompanySearch(e.target.value)} placeholder="Şirket ara..." />
                </div>
              )}
              <button className="btn btn-primary btn-sm" disabled={!selected} onClick={() => setModal({ kind: 'company', name: '' })}><Plus size={14} /> Yeni Şirket</button>
            </div>
          </div>

          {!selected ? (
            <div className="inst-empty">Soldan bir kurum seçin.</div>
          ) : (selected.companies?.length || 0) === 0 ? (
            <div className="inst-empty">Bu kuruma ait şirket yok. “Yeni Şirket” ile ekleyin.</div>
          ) : companies.length === 0 ? (
            <div className="inst-empty">“{companySearch}” ile eşleşen şirket yok.</div>
          ) : (
            <div className="company-grid">
              {companies.map((c) => (
                <div key={c.id} className="company-card">
                  <span className="company-name" title={c.name}>{c.name}</span>
                  <span className="company-actions">
                    <button className="icon-btn" onClick={() => setModal({ kind: 'company', id: c.id, name: c.name })} title="Düzenle"><Edit2 size={13} /></button>
                    <button className="icon-btn danger" onClick={() => removeCompany(c)} title="Sil"><Trash2 size={13} /></button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {modal && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h3>
                {modal.kind === 'institution'
                  ? (modal.id ? 'Kurum Düzenle' : 'Yeni Kurum')
                  : (modal.id ? 'Şirket Düzenle' : `Yeni Şirket${selected ? ` — ${selected.name}` : ''}`)}
              </h3>
              <button className="modal-close" onClick={() => setModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>{modal.kind === 'institution' ? 'Kurum Adı' : 'Şirket Adı'}</label>
                <input
                  className="form-input"
                  autoFocus
                  value={modal.name}
                  onChange={(e) => setModal({ ...modal, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
                  placeholder={modal.kind === 'institution' ? 'Örn. Erzurum Büyükşehir Belediyesi' : 'Örn. EBB Sigorta A.Ş.'}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={save}>{modal.id ? 'Güncelle' : 'Kaydet'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
