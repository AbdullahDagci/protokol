import { useState, useEffect } from 'react';
import { DoorOpen, Plus, X, Pencil, Trash2 } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import SearchableSelect from '../components/SearchableSelect';

export default function GatesPage() {
  const [gates, setGates] = useState([]);
  const [branches, setBranches] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingGate, setEditingGate] = useState(null);
  const [form, setForm] = useState({ branchId: '', name: '', serialBridgeUrl: '' });
  const notify = useNotification();

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    const [g, b] = await Promise.all([api.getGates(), api.getBranches()]);
    setGates(g);
    setBranches(b);
  };

  const openAddModal = () => {
    setEditingGate(null);
    setForm({ branchId: '', name: '', serialBridgeUrl: '' });
    setShowModal(true);
  };

  const openEditModal = (gate) => {
    setEditingGate(gate);
    setForm({ branchId: gate.branchId || '', name: gate.name || '', serialBridgeUrl: gate.serialBridgeUrl || '' });
    setShowModal(true);
  };

  const closeModal = () => {
    setShowModal(false);
    setEditingGate(null);
    setForm({ branchId: '', name: '', serialBridgeUrl: '' });
  };

  const handleSave = async () => {
    try {
      if (editingGate) {
        await api.updateGate(editingGate.id, form);
        notify.success('Kapı güncellendi');
      } else {
        await api.createGate(form);
        notify.success('Kapı eklendi');
      }
      closeModal();
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu kapıyı silmek istediğinize emin misiniz?')) return;
    try {
      await api.deleteGate(id);
      notify.success('Kapı silindi');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const filtered = gates.filter((g) => !filterBranch || g.branchId === filterBranch);

  return (
    <div className="fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <div style={{ width: 'auto', minWidth: 160 }}>
            <SearchableSelect
              value={filterBranch}
              onChange={(v) => setFilterBranch(v)}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
            />
          </div>
        </div>
        <button className="btn btn-primary" onClick={openAddModal}><Plus size={16} /> Kapı Ekle</button>
      </div>

      <div className="card">
        <div className="card-body" style={{ padding: 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Kapı Adı</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Şube</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Kameralar</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Serial Bridge</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Operatörler</th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 600 }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)', fontSize: 13 }}>
                    <DoorOpen size={28} style={{ opacity: 0.3, marginBottom: 8, display: 'block', margin: '0 auto 8px' }} />
                    Kapı bulunamadı
                  </td>
                </tr>
              ) : (
                filtered.map((gate) => (
                  <tr key={gate.id} style={{ borderBottom: '1px solid var(--border)' }}>
                    <td style={{ padding: '12px 14px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <DoorOpen size={14} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{gate.name}</span>
                      </div>
                    </td>
                    <td style={{ padding: '12px 14px', fontSize: 12, color: 'var(--text-secondary)' }}>
                      {gate.branch?.name || '-'}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center', fontSize: 12 }}>
                      {gate.cameras?.length > 0 ? (
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'center', flexWrap: 'wrap' }}>
                          {gate.cameras.map((c) => (
                            <span key={c.id} style={{
                              padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 600,
                              background: c.type === 'ENTRY' ? 'rgba(16,185,129,0.1)' : c.type === 'EXIT' ? 'rgba(248,113,113,0.1)' : 'rgba(6,182,212,0.1)',
                              color: c.type === 'ENTRY' ? 'var(--accent-green)' : c.type === 'EXIT' ? 'var(--accent-red)' : 'var(--accent-cyan)',
                              border: `1px solid ${c.type === 'ENTRY' ? 'rgba(16,185,129,0.2)' : c.type === 'EXIT' ? 'rgba(248,113,113,0.2)' : 'rgba(6,182,212,0.2)'}`,
                            }}>
                              {c.name}
                            </span>
                          ))}
                        </div>
                      ) : <span style={{ color: 'var(--text-muted)' }}>-</span>}
                    </td>
                    <td style={{ padding: '12px 14px', fontSize: 11, color: gate.serialBridgeUrl ? 'var(--accent-cyan)' : 'var(--text-muted)', fontFamily: 'monospace' }}>
                      {gate.serialBridgeUrl || 'Tanımsız'}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center', fontSize: 12 }}>
                      {gate.users?.length > 0 ? (
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'center', flexWrap: 'wrap' }}>
                          {gate.users.map((u) => (
                            <span key={u.id} style={{
                              padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 600,
                              background: 'rgba(168,85,247,0.1)', color: 'var(--accent-purple, #a855f7)',
                              border: '1px solid rgba(168,85,247,0.2)',
                            }}>
                              {u.name}
                            </span>
                          ))}
                        </div>
                      ) : <span style={{ color: 'var(--text-muted)' }}>-</span>}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                        <button className="btn btn-sm btn-outline" onClick={() => openEditModal(gate)} title="Düzenle">
                          <Pencil size={12} />
                        </button>
                        <button className="btn btn-sm btn-outline" style={{ borderColor: 'var(--accent-red)', color: 'var(--accent-red)' }} onClick={() => handleDelete(gate.id)} title="Sil">
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editingGate ? 'Kapı Düzenle' : 'Yeni Kapı Ekle'}</h3>
              <button className="modal-close" onClick={closeModal}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Şube</label>
                <SearchableSelect
                  value={form.branchId}
                  onChange={(v) => setForm({ ...form, branchId: v })}
                  options={branches.map((b) => ({ value: b.id, label: b.name }))}
                  placeholder="Seçin"
                  searchPlaceholder="Şube ara..."
                />
              </div>
              <div className="form-group">
                <label>Kapı Adı</label>
                <input className="form-input" placeholder="Kapı A" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div className="form-group">
                <label>Serial Bridge URL</label>
                <input className="form-input" placeholder="ws://192.168.1.50:4000" value={form.serialBridgeUrl} onChange={(e) => setForm({ ...form, serialBridgeUrl: e.target.value })} />
                <small style={{ color: 'var(--text-muted)', fontSize: 11 }}>Validatör bilgisayarının IP adresi ve portu</small>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={closeModal}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave} disabled={!form.branchId || !form.name}>{editingGate ? 'Kaydet' : 'Ekle'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
