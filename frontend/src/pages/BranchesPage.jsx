import { useState, useEffect } from 'react';
import { MapPin, Plus, X, Edit3, Trash2 } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import { useAuth } from '../hooks/useAuth';

const emptyForm = { name: '', address: '', capacity: '' };

const th = { padding: '10px 14px', fontWeight: 600 };
const mono = { fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 14 };

export default function BranchesPage() {
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingBranch, setEditingBranch] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const notify = useNotification();
  const { user } = useAuth();
  // Şube açma/silme yalnız ADMIN; diğer roller yalnız kendilerine atanmış şubeleri görür/düzenler (backend zorlar).
  const isAdmin = user?.role === 'ADMIN';

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const data = await api.getBranches();
      setBranches(data);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const openCreateModal = () => {
    setForm(emptyForm);
    setEditingBranch(null);
    setShowModal(true);
  };

  const openEditModal = (branch) => {
    setForm({ name: branch.name, address: branch.address || '', capacity: branch.capacity || '' });
    setEditingBranch(branch);
    setShowModal(true);
  };

  const handleSave = async () => {
    try {
      const payload = { ...form, capacity: Number(form.capacity) };
      if (editingBranch) {
        await api.updateBranch(editingBranch.id, payload);
      } else {
        await api.createBranch(payload);
      }
      setShowModal(false);
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu şubeyi silmek istediğinize emin misiniz?')) return;
    try {
      await api.deleteBranch(id);
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  if (loading) return <div style={{ color: 'var(--text-muted)', padding: 40 }}>Yükleniyor...</div>;

  return (
    <div className="fade-in">
      <div style={{ marginBottom: 20, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
          {isAdmin ? 'Tüm otopark şubelerini buradan yönetin' : 'Size atanmış şubeler'}
        </p>
        {isAdmin && <button className="btn btn-primary" onClick={openCreateModal}><Plus size={16} /> Yeni Şube</button>}
      </div>

      <div className="card">
        <div className="card-body" style={{ padding: 0 }}>
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                <th style={{ ...th, textAlign: 'left' }}>Şube Adı</th>
                <th style={{ ...th, textAlign: 'left' }}>Adres</th>
                <th style={{ ...th, textAlign: 'center' }}>Kapasite</th>
                <th style={{ ...th, textAlign: 'center' }}>İçeride</th>
                <th style={{ ...th, textAlign: 'center' }}>Boş</th>
                <th style={{ ...th, textAlign: 'center' }}>Doluluk</th>
                <th style={{ ...th, textAlign: 'center' }}>Kamera</th>
                <th style={{ ...th, textAlign: 'right' }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {branches.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)', fontSize: 13 }}>
                    {isAdmin ? 'Henüz şube eklenmemiş' : 'Hesabınıza atanmış şube yok'}
                  </td>
                </tr>
              ) : (
                branches.map((b) => {
                  const pct = b.occupancyRate || 0;
                  const color = pct > 85 ? 'var(--accent-red)' : pct > 60 ? 'var(--accent-yellow)' : 'var(--accent-green)';
                  return (
                    <tr key={b.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{b.name}</span>
                      </td>
                      <td style={{ padding: '12px 14px', fontSize: 12, color: 'var(--text-secondary)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <MapPin size={12} style={{ flexShrink: 0, color: 'var(--text-muted)' }} />
                          {b.address || '-'}
                        </div>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', ...mono, color: 'var(--accent-cyan)' }}>{b.capacity}</td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', ...mono, color: 'var(--accent-orange)' }}>{b.occupied}</td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', ...mono, color: 'var(--accent-green)' }}>{b.available}</td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'center' }}>
                          <div style={{ width: 60, height: 6, borderRadius: 3, background: 'var(--border)', overflow: 'hidden' }}>
                            <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 3 }} />
                          </div>
                          <span style={{ fontSize: 12, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace", color, minWidth: 32 }}>%{pct}</span>
                        </div>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', ...mono, fontWeight: 600, color: 'var(--accent-purple)' }}>
                        {b.cameras?.length || 0}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button className="btn btn-sm btn-outline" onClick={() => openEditModal(b)} title="Düzenle"><Edit3 size={13} /></button>
                          {isAdmin && <button className="btn btn-sm btn-danger" onClick={() => handleDelete(b.id)} title="Sil"><Trash2 size={13} /></button>}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editingBranch ? 'Şube Düzenle' : 'Yeni Şube'}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Şube Adı</label>
                  <input className="form-input" placeholder="Merkez Otopark" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Kapasite</label>
                  <input className="form-input" type="number" placeholder="100" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Adres</label>
                  <input className="form-input" placeholder="Atatürk Cad. No:1, Erzurum" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>Kaydet</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
