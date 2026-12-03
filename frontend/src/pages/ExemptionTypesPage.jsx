import { useEffect, useState } from 'react';
import { Plus, X, Edit2, Trash2 } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';

const emptyForm = { code: '', label: '', description: '', freeMinutes: 120, sortOrder: 0, isActive: true };

export default function ExemptionTypesPage() {
  const [types, setTypes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const notify = useNotification();

  useEffect(() => { load(); }, []);

  const load = async () => {
    try {
      setLoading(true);
      const data = await api.getExemptionTypes(true);
      setTypes(data);
    } catch (err) { notify.error(err.message); }
    finally { setLoading(false); }
  };

  const openCreate = () => { setEditingId(null); setForm(emptyForm); setShowModal(true); };
  const openEdit = (t) => {
    setEditingId(t.id);
    setForm({
      code: t.code, label: t.label,
      description: t.description || '',
      freeMinutes: t.freeMinutes,
      sortOrder: t.sortOrder,
      isActive: t.isActive,
    });
    setShowModal(true);
  };

  const handleSave = async () => {
    if (!form.code.trim() || !form.label.trim()) return notify.error('Kod ve isim gerekli');
    try {
      if (editingId) {
        await api.updateExemptionType(editingId, form);
        notify.success('Güncellendi');
      } else {
        await api.createExemptionType(form);
        notify.success('Eklendi');
      }
      setShowModal(false); setForm(emptyForm); setEditingId(null);
      await load();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu istisna tipini pasif yapmak istiyor musunuz?')) return;
    try { await api.deleteExemptionType(id); notify.success('Pasif edildi'); await load(); }
    catch (err) { notify.error(err.message); }
  };

  const columns = [
    { key: 'sortOrder', label: '#', style: { width: 40, textAlign: 'center' } },
    { key: 'code', label: 'Kod', render: (v) => (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: 'var(--accent-cyan)', fontWeight: 600 }}>{v}</span>
    )},
    { key: 'label', label: 'İsim', style: { fontWeight: 600 } },
    { key: 'description', label: 'Açıklama', render: (v) => v || '-', style: { color: 'var(--text-secondary)' } },
    { key: 'freeMinutes', label: 'Ücretsiz Süre', render: (v) => (
      <span style={{
        fontFamily: "'JetBrains Mono',monospace",
        fontWeight: 700,
        color: v === 0 ? 'var(--accent-green)' : 'var(--accent-yellow)',
      }}>
        {v === 0 ? 'Tam Muafiyet' : `${v} dk`}
      </span>
    )},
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          Operatörün manuel çıkışta seçebileceği istisnalar. <b>Ücretsiz süre</b> 0 ise tam muafiyet, 0'dan büyükse
          ilk X dakika ücretsiz, geri kalan süre tarifeden hesaplanır.
        </div>
        <button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> Yeni Tip</button>
      </div>

      <div className="card">
        <DataTable columns={columns} data={types} loading={loading} searchPlaceholder="Kod veya isim ara..." emptyMessage="Kayıt bulunamadı" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editingId ? 'İstisna Tipini Düzenle' : 'Yeni İstisna Tipi'}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Kod (benzersiz)</label>
                  <input
                    className="form-input"
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/\s+/g, '_') })}
                    placeholder="ENGELLI"
                    maxLength={40}
                  />
                </div>
                <div className="form-group">
                  <label>Görünen İsim</label>
                  <input
                    className="form-input"
                    value={form.label}
                    onChange={(e) => setForm({ ...form, label: e.target.value })}
                    placeholder="Engelli"
                    maxLength={60}
                  />
                </div>
              </div>

              <div className="form-group">
                <label>Açıklama (opsiyonel)</label>
                <input
                  className="form-input"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Engelli kimlik kartı ibrazıyla"
                  maxLength={200}
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>Ücretsiz Süre (dk) — 0 = Tam Muafiyet</label>
                  <input
                    type="number"
                    min={0}
                    className="form-input"
                    value={form.freeMinutes}
                    onChange={(e) => setForm({ ...form, freeMinutes: parseInt(e.target.value, 10) || 0 })}
                  />
                </div>
                <div className="form-group">
                  <label>Sıra</label>
                  <input
                    type="number"
                    className="form-input"
                    value={form.sortOrder}
                    onChange={(e) => setForm({ ...form, sortOrder: parseInt(e.target.value, 10) || 0 })}
                  />
                </div>
                {editingId && (
                  <div className="form-group">
                    <label>Durum</label>
                    <select
                      className="form-select"
                      value={form.isActive ? '1' : '0'}
                      onChange={(e) => setForm({ ...form, isActive: e.target.value === '1' })}
                    >
                      <option value="1">Aktif</option>
                      <option value="0">Pasif</option>
                    </select>
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>{editingId ? 'Güncelle' : 'Kaydet'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
