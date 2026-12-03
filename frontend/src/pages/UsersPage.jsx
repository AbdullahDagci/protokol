import { useState, useEffect } from 'react';
import { Plus, X, Edit3 } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import SearchableSelect from '../components/SearchableSelect';

const ROLE_LABELS = { ADMIN: 'Admin', MANAGER: 'Yönetici', OPERATOR: 'Operatör' };
const ROLE_COLORS = { ADMIN: '#a78bfa', MANAGER: '#22d3ee', OPERATOR: '#34d399' };

// branchIds: kullanıcının işlem yapabileceği şubeler (veri izolasyonu). Admin tüm şubelere erişir.
const emptyForm = { email: '', username: '', password: '', name: '', role: 'OPERATOR', branchIds: [], gateId: '', phone: '' };

export default function UsersPage() {
  const [users, setUsers] = useState([]);
  const [branches, setBranches] = useState([]);
  const [gates, setGates] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true);
  const notify = useNotification();

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    try {
      const [u, b, g] = await Promise.all([api.getUsers(), api.getBranches(), api.getGates()]);
      setUsers(u); setBranches(b); setGates(g);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const filtered = users.filter((u) => !filterBranch || (u.branchIds || []).includes(filterBranch));

  const openCreate = () => { setEditingUser(null); setForm(emptyForm); setShowModal(true); };
  const openEdit = (user) => { setEditingUser(user); setForm({ email: user.email, username: user.username || '', password: '', name: user.name, role: user.role, branchIds: user.branchIds || [], gateId: user.gateId || '', phone: user.phone || '' }); setShowModal(true); };

  const toggleBranch = (id) => setForm((f) => {
    const branchIds = f.branchIds.includes(id) ? f.branchIds.filter((x) => x !== id) : [...f.branchIds, id];
    // Seçili kapı artık atanmış şubelerden birine ait değilse temizle
    const gate = gates.find((g) => g.id === f.gateId);
    return { ...f, branchIds, gateId: gate && !branchIds.includes(gate.branchId) ? '' : f.gateId };
  });

  const handleSave = async () => {
    try {
      if (form.role !== 'ADMIN' && form.branchIds.length === 0) return notify.error('Admin dışındaki kullanıcılara en az bir şube atanmalı');
      if (editingUser) {
        const data = { name: form.name, email: form.email, username: form.username || null, role: form.role, branchIds: form.branchIds, gateId: form.gateId || null, phone: form.phone || null };
        if (form.password) data.password = form.password;
        await api.updateUser(editingUser.id, data);
      } else {
        if (!form.email || !form.password || !form.name) return notify.error('E-posta, şifre ve ad gerekli');
        await api.registerUser(form);
      }
      setShowModal(false); setForm(emptyForm); setEditingUser(null); loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDeactivate = async (user) => {
    if (!confirm(`${user.name} kullanıcısını deaktif etmek istediğinize emin misiniz?`)) return;
    try { await api.deleteUser(user.id); loadData(); } catch (err) { notify.error(err.message); }
  };

  const handleToggleActive = async (user) => {
    try { await api.updateUser(user.id, { isActive: !user.isActive }); loadData(); } catch (err) { notify.error(err.message); }
  };

  const columns = [
    { key: 'email', label: 'E-posta', style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 } },
    { key: 'username', label: 'Kullanıcı Adı', render: (v) => v || '—', style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: 'var(--accent-cyan)' } },
    { key: 'name', label: 'Ad Soyad', style: { fontWeight: 600 } },
    { key: 'phone', label: 'Telefon', render: (v, row) => (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: v ? 'var(--text-primary)' : 'var(--text-muted)' }}>
        {v || '—'}
        {row.externalUserId && <span title="Ertansa Central Service üzerinden doğrulanıyor" style={{ marginLeft: 6, fontSize: 10, padding: '1px 5px', background: 'rgba(14,165,233,0.15)', color: 'var(--accent-cyan)', borderRadius: 3, border: '1px solid rgba(14,165,233,0.3)' }}>Dış Hesap</span>}
      </span>
    )},
    { key: 'role', label: 'Rol', render: (v) => (
      <span style={{ display: 'inline-block', padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: `${ROLE_COLORS[v]}22`, color: ROLE_COLORS[v], border: `1px solid ${ROLE_COLORS[v]}44` }}>
        {ROLE_LABELS[v] || v}
      </span>
    )},
    { key: 'branchName', label: 'Şubeler', render: (_, row) => row.role === 'ADMIN'
      ? <span style={{ color: 'var(--accent-cyan)', fontWeight: 500 }}>Tüm Şubeler</span>
      : (row.branches?.length ? row.branches.map((b) => b.name).join(', ') : <span style={{ color: 'var(--accent-red)', fontWeight: 600 }} title="Bu kullanıcı hiçbir veriye erişemez">Şube atanmamış</span>) },
    { key: 'gateName', label: 'Kapı', render: (_, row) => row.gate?.name || '-' },
    { key: 'isActive', label: 'Durum', render: (v, row) => (
      <span className={`status-badge status-${v ? 'active' : 'expired'}`} style={{ cursor: 'pointer' }} onClick={() => handleToggleActive(row)} title={v ? 'Deaktif etmek için tıkla' : 'Aktif etmek için tıkla'}>
        {v ? 'Aktif' : 'Pasif'}
      </span>
    )},
    { key: '_actions', label: 'İşlem', render: (_, row) => (
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-sm btn-outline" onClick={() => openEdit(row)} title="Düzenle"><Edit3 size={12} /></button>
        {row.isActive && <button className="btn btn-sm btn-danger" onClick={() => handleDeactivate(row)} title="Deaktif Et"><X size={12} /></button>}
      </div>
    )},
  ];

  return (
    <div className="fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ width: 'auto', minWidth: 160 }}>
          <SearchableSelect
            value={filterBranch}
            onChange={(v) => setFilterBranch(v)}
            options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
            placeholder="Tüm Şubeler"
            searchPlaceholder="Şube ara..."
          />
        </div>
        <button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> Yeni Kullanıcı</button>
      </div>

      <div className="card">
        <DataTable columns={columns} data={filtered} loading={loading} searchPlaceholder="Ad veya e-posta ara..." emptyMessage="Kullanıcı bulunamadı" />
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editingUser ? 'Kullanıcı Düzenle' : 'Yeni Kullanıcı'}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" type="email" placeholder="örnek@email.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>{editingUser ? 'Yeni Şifre (opsiyonel)' : 'Şifre'}</label>
                  <input className="form-input" type="password" placeholder={editingUser ? 'Değiştirmek için girin' : 'Şifre'} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Ad Soyad</label>
                  <input className="form-input" placeholder="Ahmet Yılmaz" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Rol</label>
                  <select className="form-select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                    <option value="OPERATOR">Operatör</option>
                    <option value="MANAGER">Yönetici</option>
                    <option value="ADMIN">Admin</option>
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label>
                  Atanmış Şubeler{' '}
                  <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 400 }}>
                    {form.role === 'ADMIN' ? '(admin tüm şubelere erişir)' : '(kullanıcı yalnız seçili şubelerde işlem yapabilir)'}
                  </span>
                </label>
                {form.role === 'ADMIN' ? (
                  <div style={{ fontSize: 12, color: 'var(--accent-cyan)', padding: '6px 0' }}>Tüm Şubeler</div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 160, overflowY: 'auto', padding: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
                    {branches.map((b) => (
                      <label key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '4px 10px', borderRadius: 14, cursor: 'pointer', border: `1px solid ${form.branchIds.includes(b.id) ? 'var(--accent-cyan)' : 'var(--border)'}`, background: form.branchIds.includes(b.id) ? 'rgba(14,165,233,0.12)' : 'transparent' }}>
                        <input type="checkbox" checked={form.branchIds.includes(b.id)} onChange={() => toggleBranch(b.id)} />
                        {b.name}
                      </label>
                    ))}
                    {branches.length === 0 && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Tanımlı şube yok</span>}
                  </div>
                )}
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Kapı <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 400 }}>(opsiyonel)</span></label>
                  <SearchableSelect
                    value={form.gateId}
                    onChange={(v) => setForm({ ...form, gateId: v })}
                    options={[{ value: '', label: 'Tüm Kapılar' }, ...gates.filter((g) => form.role === 'ADMIN' || form.branchIds.includes(g.branchId)).map((g) => ({ value: g.id, label: `${g.name} — ${g.branch?.name || ''}` }))]}
                    placeholder="Tüm Kapılar"
                    searchPlaceholder="Kapı ara..."
                  />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Kullanıcı Adı <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 400 }}>(giriş için — opsiyonel)</span></label>
                  <input
                    className="form-input"
                    type="text"
                    placeholder="ör. protokol"
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value.replace(/\s/g, '') })}
                    autoComplete="off"
                    style={{ fontFamily: "'JetBrains Mono',monospace" }}
                  />
                </div>
                <div className="form-group">
                  <label>Telefon <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 400 }}>(SMS OTP için)</span></label>
                  <input
                    className="form-input"
                    type="tel"
                    placeholder="05XX XXX XX XX"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    style={{ fontFamily: "'JetBrains Mono',monospace" }}
                  />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>{editingUser ? 'Güncelle' : 'Kaydet'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
