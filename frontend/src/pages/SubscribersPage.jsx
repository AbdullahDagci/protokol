import { useState, useEffect } from 'react';
import { Plus, X, RefreshCw, CheckCircle, Pencil, ThumbsUp, ThumbsDown, Upload, Users, Clock, AlertTriangle, TrendingUp, Calendar, CreditCard, Nfc, Loader } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import { useAuth } from '../hooks/useAuth';
import DataTable from '../components/DataTable';
import { formatPlate } from '../utils/formatPlate';
import BulkImportModal from '../components/BulkImportModal';
import SearchableSelect from '../components/SearchableSelect';

export default function SubscribersPage() {
  const { user } = useAuth();
  const isOperator = user?.role === 'OPERATOR' || user?.role === 'VEZNE';
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'MANAGER';
  const [subscribers, setSubscribers] = useState([]);
  const [branches, setBranches] = useState([]);
  const [tariffs, setTariffs] = useState([]);
  const [gates, setGates] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [activateModal, setActivateModal] = useState(null);
  const [receiptNumber, setReceiptNumber] = useState('');
  const [activateStaff, setActivateStaff] = useState(false);
  const [activating, setActivating] = useState(false);
  const [editModal, setEditModal] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [renewModal, setRenewModal] = useState(null);
  const [renewMonths, setRenewMonths] = useState(1);
  const [renewing, setRenewing] = useState(false);
  const [renewGateId, setRenewGateId] = useState('');
  const [nfcState, setNfcState] = useState(null); // null | { subscriber, amount, months, gate, status: 'waiting'|'success'|'failed', error, elapsed }
  const [editHistory, setEditHistory] = useState([]);
  const [editInvoices, setEditInvoices] = useState([]);
  const [editTab, setEditTab] = useState('info');
  const [loading, setLoading] = useState(true);
  const notify = useNotification();
  const [form, setForm] = useState({ plateNumber: '', name: '', phone: '', email: '', branchId: '', tariffId: '', endDate: '' });
  const [newSubMonths, setNewSubMonths] = useState(1);
  const [newSubGateId, setNewSubGateId] = useState('');
  const [newSubIsStaff, setNewSubIsStaff] = useState(false);

  useEffect(() => { loadData(); }, []);

  // Operatör ise kendi şubesini form'a otomatik ata
  useEffect(() => {
    if (isOperator && user?.branchId) {
      setForm(f => f.branchId ? f : { ...f, branchId: user.branchId });
      setFilterBranch(user.branchId);
    }
  }, [isOperator, user?.branchId]);

  const loadData = async () => {
    try {
      const [subs, br, tr, gt] = await Promise.all([api.getSubscribers(), api.getBranches(), api.getTariffs(), api.getGates()]);
      setSubscribers(subs);
      setBranches(br);
      setTariffs(tr);
      setGates(gt);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  };

  const filtered = subscribers.filter((s) => {
    if (filterBranch && s.branchId !== filterBranch) return false;
    if (filterStatus && s.status !== filterStatus) return false;
    return true;
  });

  const pendingCount = subscribers.filter(s => s.status === 'PENDING').length;
  const approvedCount = subscribers.filter(s => s.status === 'APPROVED').length;
  const activeCount = subscribers.filter(s => s.status === 'ACTIVE').length;
  const now = new Date();
  const in7days = new Date(); in7days.setDate(in7days.getDate() + 7);
  const expiringSoon = subscribers.filter(s => s.status === 'ACTIVE' && s.endDate && new Date(s.endDate) > now && new Date(s.endDate) <= in7days);
  const expiredCount = subscribers.filter(s => s.status === 'EXPIRED').length;
  const monthRevenue = subscribers
    .filter(s => s.status === 'ACTIVE' && s.startDate && new Date(s.startDate).getMonth() === now.getMonth() && new Date(s.startDate).getFullYear() === now.getFullYear())
    .reduce((sum, s) => sum + (Number(s.tariff?.price) || 0) * (s.isStaff ? 0.75 : 1), 0);

  const daysUntil = (d) => Math.ceil((new Date(d) - now) / 86400000);

  const handleCreate = async () => {
    if (!form.plateNumber || !form.name || !form.branchId || !form.tariffId) {
      notify.error('Plaka, ad, şube ve tarife zorunlu');
      return;
    }
    if (!newSubGateId) { notify.error('Kapı seçin'); return; }
    const tariff = tariffs.find(t => t.id === form.tariffId);
    const monthlyPrice = Number(tariff?.price || 0) * (newSubIsStaff ? 0.75 : 1);
    const total = Math.round(monthlyPrice * newSubMonths);
    const gate = gates.find(g => g.id === newSubGateId);
    setNfcState({
      plate: form.plateNumber,
      amount: total,
      months: newSubMonths,
      gate,
      status: 'waiting',
    });
    setShowModal(false);
    try {
      const result = await api.subscriberPayWithValidator({
        newSubscriber: { ...form, isStaff: newSubIsStaff },
        gateId: newSubGateId,
        months: newSubMonths,
        amount: total,
        isStaff: newSubIsStaff,
      });
      setNfcState(s => s ? { ...s, status: 'success', newEndDate: result.newEndDate } : s);
      notify.success(`${form.plateNumber} aboneliği oluşturuldu, ₺${total} tahsil edildi`);
      setForm({ plateNumber: '', name: '', phone: '', email: '', branchId: '', tariffId: '', endDate: '' });
      setNewSubIsStaff(false);
      loadData();
      setTimeout(() => setNfcState(null), 3500);
    } catch (err) {
      setNfcState(s => s ? { ...s, status: 'failed', error: err.message } : s);
      notify.error(`Ödeme başarısız: ${err.message}`);
    }
  };

  const openRenew = (row) => {
    setRenewModal(row);
    setRenewMonths(1);
    // Abonenin şubesindeki ilk validatörlü kapıyı default seç
    const branchGates = gates.filter(g => g.branchId === row.branchId && g.serialBridgeUrl && g.isActive);
    setRenewGateId(branchGates[0]?.id || '');
  };

  const handleConfirmRenew = async () => {
    if (!renewModal) return;
    if (!renewGateId) { notify.error('Kapı seçin'); return; }
    const gate = gates.find(g => g.id === renewGateId);
    const monthlyPrice = Number(renewModal.tariff?.price || 0) * (renewModal.isStaff ? 0.75 : 1);
    const total = Math.round(monthlyPrice * renewMonths);
    setNfcState({
      subscriberId: renewModal.id,
      plate: renewModal.plateNumber,
      amount: total,
      months: renewMonths,
      gate,
      status: 'waiting',
    });
    setRenewModal(null);
    try {
      const result = await api.subscriberPayWithValidator({
        subscriberId: renewModal.id,
        gateId: renewGateId,
        months: renewMonths,
        amount: total,
        isStaff: renewModal.isStaff,
      });
      setNfcState(s => s ? { ...s, status: 'success', newEndDate: result.newEndDate } : s);
      notify.success(`${renewModal.plateNumber} — ₺${total} tahsil edildi, ${renewMonths} ay uzatıldı`);
      loadData();
      setTimeout(() => setNfcState(null), 3500);
    } catch (err) {
      setNfcState(s => s ? { ...s, status: 'failed', error: err.message } : s);
      notify.error(`Ödeme başarısız: ${err.message}`);
    }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu aboneliği iptal etmek istediğinize emin misiniz?')) return;
    try { await api.deleteSubscriber(id); loadData(); } catch (err) { notify.error(err.message); }
  };

  const openEdit = async (row) => {
    setEditForm({
      plateNumber: row.plateNumber || '',
      name: row.name || '',
      phone: row.phone || '',
      email: row.email || '',
      tcNo: row.tcNo || '',
      branchId: row.branchId || '',
      tariffId: row.tariffId || '',
      vehicleType: row.vehicleType || 'BINEK',
      isStaff: row.isStaff || false,
      startDate: row.startDate ? new Date(row.startDate).toISOString().split('T')[0] : '',
      endDate: row.endDate ? new Date(row.endDate).toISOString().split('T')[0] : '',
      invoiceType: row.invoiceType || 'BIREYSEL',
      companyName: row.companyName || '',
      taxNo: row.taxNo || '',
      taxOffice: row.taxOffice || '',
      companyAddress: row.companyAddress || '',
    });
    setEditModal(row);
    setEditTab('info');
    setEditInvoices([]);
    setEditHistory([]);
    const [histRes, invsRes] = await Promise.allSettled([
      api.getSubscriptionHistory(row.plateNumber),
      api.getSubscriberInvoices(row.id),
    ]);
    if (histRes.status === 'fulfilled') setEditHistory(histRes.value || []);
    if (invsRes.status === 'fulfilled') setEditInvoices(invsRes.value || []);
  };

  const handleEdit = async () => {
    try {
      await api.updateSubscriber(editModal.id, {
        ...editForm,
        plateNumber: editForm.plateNumber.toUpperCase().trim(),
        startDate: editForm.startDate ? new Date(editForm.startDate) : undefined,
        endDate: editForm.endDate ? new Date(editForm.endDate) : undefined,
      });
      notify.success('Abone bilgileri güncellendi');
      setEditModal(null);
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleApprove = async (row) => {
    if (!confirm(`${row.plateNumber} başvurusunu onaylamak istiyor musunuz? Onaylandıktan sonra kullanıcı online ödeme yapabilecek.`)) return;
    try {
      await api.approveSubscriber(row.id);
      notify.success(`${row.plateNumber} başvurusu onaylandı`);
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleUnapprove = async (row) => {
    if (!confirm(`${row.plateNumber} başvurusunun onayını geri almak istiyor musunuz?`)) return;
    try {
      await api.unapproveSubscriber(row.id);
      notify.success('Onay geri alındı');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleActivate = async () => {
    if (!receiptNumber.trim()) { notify.error('Fiş numarası zorunludur'); return; }
    setActivating(true);
    try {
      await api.activateSubscriber(activateModal.id, { receiptNumber: receiptNumber.trim(), isStaff: activateStaff });
      notify.success(`${activateModal.plateNumber} aboneliği aktifleştirildi`);
      setActivateModal(null);
      setReceiptNumber('');
      loadData();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setActivating(false);
    }
  };

  const statusLabel = (v) => {
    if (v === 'ACTIVE') return 'Aktif';
    if (v === 'PENDING') return 'Onay Bekleniyor';
    if (v === 'APPROVED') return 'Ödeme Bekleniyor';
    if (v === 'EXPIRED') return 'Süresi Doldu';
    if (v === 'CANCELLED') return 'İptal';
    if (v === 'SUSPENDED') return 'Askıda';
    return v;
  };

  const statusColor = (v) => {
    if (v === 'ACTIVE') return 'var(--accent-green)';
    if (v === 'PENDING') return 'var(--accent-orange)';
    if (v === 'APPROVED') return 'var(--accent-blue, #3b82f6)';
    return 'var(--accent-red)';
  };

  const columns = [
    { key: 'plateNumber', label: 'Plaka', render: (v) => <span className="plate-badge">{v}</span> },
    { key: 'name', label: 'Ad Soyad', render: (v, row) => (
      <span style={{ fontWeight: 600 }}>
        {v}
        {row.isStaff && <span style={{ marginLeft: 6, padding: '1px 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, color: 'var(--accent-purple)', background: 'rgba(139,92,246,0.1)', border: '1px solid rgba(139,92,246,0.2)' }}>Personel</span>}
      </span>
    )},
    { key: 'phone', label: 'Telefon', render: (v) => v || '-', style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12, color: 'var(--text-secondary)' } },
    { key: 'tariffName', label: 'Plan', render: (_, row) => (
      <div>
        <div>{row.tariff?.name}</div>
        {row.isStaff && row.tariff?.price && (
          <div style={{ fontSize: 11, color: 'var(--accent-green)', fontWeight: 600 }}>
            ₺{(Number(row.tariff.price) * 0.75).toFixed(0)} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(₺{Number(row.tariff.price).toFixed(0)}'den %25 indirim)</span>
          </div>
        )}
      </div>
    )},
    ...(!isOperator ? [{ key: 'branchName', label: 'Şube', render: (_, row) => row.branch?.name }] : []),
    { key: 'endDate', label: 'Bitiş', render: (v, row) => {
      if (row.status === 'PENDING' || !v) return <span style={{ color: 'var(--text-muted)' }}>-</span>;
      const d = daysUntil(v);
      const color = row.status !== 'ACTIVE' ? 'var(--text-muted)' : d <= 0 ? 'var(--accent-red)' : d <= 7 ? 'var(--accent-orange)' : d <= 30 ? 'var(--accent-yellow,#eab308)' : 'var(--text-secondary)';
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12 }}>{new Date(v).toLocaleDateString('tr-TR')}</span>
          {row.status === 'ACTIVE' && (
            <span style={{ fontSize: 10, fontWeight: 700, color }}>
              {d > 0 ? `${d} gün kaldı` : d === 0 ? 'Bugün doluyor' : `${Math.abs(d)} gün geçti`}
            </span>
          )}
        </div>
      );
    }},
    { key: 'invoiceType', label: 'Fatura', render: (v) => (
      <span style={{ fontSize: 11, fontWeight: 600, color: v === 'KURUMSAL' ? 'var(--accent-cyan)' : 'var(--text-muted)' }}>
        {v === 'KURUMSAL' ? 'Kurumsal' : 'Bireysel'}
      </span>
    )},
    { key: 'status', label: 'Durum', render: (v) => (
      <span style={{
        padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
        color: statusColor(v),
        background: `${statusColor(v)}18`,
        border: `1px solid ${statusColor(v)}33`,
      }}>
        {statusLabel(v)}
      </span>
    )},
    { key: '_actions', label: 'İşlem', render: (_, row) => (
      <div style={{ display: 'flex', gap: 6 }}>
        {row.status === 'PENDING' && isAdmin && (
          <button className="btn btn-sm btn-primary" onClick={() => handleApprove(row)} title="Onayla (Online Ödeme)">
            <ThumbsUp size={12} />
          </button>
        )}
        {row.status === 'PENDING' && (
          <button className="btn btn-sm btn-outline" onClick={() => { setActivateModal(row); setReceiptNumber(''); setActivateStaff(row.isStaff || false); }} title="Vezne ile Aktifleştir">
            <CheckCircle size={12} />
          </button>
        )}
        {row.status === 'APPROVED' && isAdmin && (
          <button className="btn btn-sm btn-outline" onClick={() => handleUnapprove(row)} title="Onayı Geri Al" style={{ color: 'var(--accent-orange)' }}>
            <ThumbsDown size={12} />
          </button>
        )}
        <button className="btn btn-sm btn-outline" onClick={() => openEdit(row)} title="Düzenle"><Pencil size={12} /></button>
        {(row.status === 'ACTIVE' || row.status === 'EXPIRED') && (
          <button className="btn btn-sm btn-outline" onClick={() => openRenew(row)} title="Yenile"><RefreshCw size={12} /></button>
        )}
        <button className="btn btn-sm btn-danger" onClick={() => handleDelete(row.id)} title="İptal"><X size={12} /></button>
      </div>
    )},
  ];

  const StatCard = ({ icon: Icon, label, value, color, onClick, active }) => (
    <div
      onClick={onClick}
      style={{
        flex: 1, minWidth: 130, position: 'relative',
        padding: '14px 16px', borderRadius: 8,
        background: active ? color : '#fff',
        border: `1px solid ${active ? color : '#e2e8f0'}`,
        borderLeft: `4px solid ${color}`,
        boxShadow: active ? `0 4px 12px ${color}55` : '0 1px 2px rgba(0,0,0,0.04)',
        cursor: onClick ? 'pointer' : 'default',
        transition: 'all 0.15s',
        overflow: 'hidden',
      }}
      onMouseEnter={(e) => { if (onClick && !active) { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = `0 4px 12px ${color}33`; } }}
      onMouseLeave={(e) => { if (onClick && !active) { e.currentTarget.style.transform = 'translateY(0)'; e.currentTarget.style.boxShadow = '0 1px 2px rgba(0,0,0,0.04)'; } }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
        <span style={{
          fontSize: 10, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase',
          color: active ? 'rgba(255,255,255,0.85)' : '#64748b',
        }}>{label}</span>
        <Icon size={14} style={{ color: active ? 'rgba(255,255,255,0.9)' : color }} />
      </div>
      <div style={{ fontSize: 26, fontWeight: 900, color: active ? '#fff' : color, lineHeight: 1, letterSpacing: '-0.5px' }}>
        {value}
      </div>
    </div>
  );

  return (
    <div className="fade-in">
      {/* Özet Kartları */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 14 }}>
        <StatCard icon={Users} label="Aktif" value={activeCount} color="#10b981" active={filterStatus === 'ACTIVE'} onClick={() => setFilterStatus(filterStatus === 'ACTIVE' ? '' : 'ACTIVE')} />
        <StatCard icon={AlertTriangle} label="Süresi Yaklaşan" value={expiringSoon.length} color="#f97316" onClick={() => { setFilterStatus('ACTIVE'); setTimeout(() => document.getElementById('expiring-banner')?.scrollIntoView({ behavior: 'smooth' }), 50); }} />
        <StatCard icon={Clock} label="Onay Bekleyen" value={pendingCount} color="#eab308" active={filterStatus === 'PENDING'} onClick={() => setFilterStatus(filterStatus === 'PENDING' ? '' : 'PENDING')} />
        <StatCard icon={CheckCircle} label="Ödeme Bekleyen" value={approvedCount} color="#3b82f6" active={filterStatus === 'APPROVED'} onClick={() => setFilterStatus(filterStatus === 'APPROVED' ? '' : 'APPROVED')} />
        <StatCard icon={Calendar} label="Süresi Doldu" value={expiredCount} color="#ef4444" active={filterStatus === 'EXPIRED'} onClick={() => setFilterStatus(filterStatus === 'EXPIRED' ? '' : 'EXPIRED')} />
        <StatCard icon={TrendingUp} label="Bu Ay Gelir" value={`₺${Math.round(monthRevenue / 1000)}K`} color="#06b6d4" />
      </div>

      {/* Süresi Yaklaşan Banner */}
      {expiringSoon.length > 0 && (
        <div id="expiring-banner" style={{
          padding: '10px 14px', marginBottom: 12, borderRadius: 8,
          background: 'linear-gradient(90deg, rgba(249,115,22,0.12) 0%, rgba(249,115,22,0.05) 100%)',
          border: '1px solid rgba(249,115,22,0.35)',
          display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
        }}>
          <AlertTriangle size={18} style={{ color: 'var(--accent-orange)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <span style={{ fontWeight: 700, color: 'var(--accent-orange)' }}>{expiringSoon.length} abonenin</span>
            <span style={{ marginLeft: 4, color: 'var(--text-secondary)' }}>süresi 7 gün içinde dolacak</span>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              En yakın: {expiringSoon[0]?.plateNumber} — {daysUntil(expiringSoon[0]?.endDate)} gün kaldı
            </div>
          </div>
          <button className="btn btn-sm btn-outline" onClick={() => setFilterStatus('ACTIVE')} style={{ borderColor: 'var(--accent-orange)', color: 'var(--accent-orange)' }}>
            Listele
          </button>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {!isOperator && (
            <div style={{ width: 200 }}>
              <SearchableSelect
                value={filterBranch}
                onChange={setFilterBranch}
                options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
                placeholder="Şube seçin"
                searchPlaceholder="Şube ara..."
                emptyMessage="Şube bulunamadı"
              />
            </div>
          )}
          {isOperator && <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{branches.find(b => b.id === user.branchId)?.name || 'Şubem'}</span>}

          <select className="form-select" style={{ width: 'auto', minWidth: 160 }} value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">Tüm Durumlar</option>
            <option value="PENDING">Onay Bekleniyor ({pendingCount})</option>
            <option value="APPROVED">Ödeme Bekleniyor ({approvedCount})</option>
            <option value="ACTIVE">Aktif</option>
            <option value="EXPIRED">Süresi Doldu</option>
            <option value="CANCELLED">İptal</option>
          </select>
        </div>
        <button className="btn btn-outline" onClick={() => setShowImport(true)} style={{ marginRight: 6 }}><Upload size={16} /> Toplu Import</button>
        <button className="btn btn-primary" onClick={() => { setForm(f => ({ ...f, branchId: isOperator ? user.branchId : '' })); setShowModal(true); }}><Plus size={16} /> Yeni Abone</button>
      </div>

      <div className="card">
        <DataTable
          columns={columns}
          data={filtered}
          loading={loading}
          searchPlaceholder="Plaka veya isim ara..."
          emptyMessage="Abone bulunamadı"
        />
      </div>

      {/* Yeni Abone Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760, width: '95vw' }}>
            <div className="modal-header">
              <h3>Yeni Abone Ekle</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-row">
                <div className="form-group">
                  <label>Plaka</label>
                  <input className="form-input" placeholder="25 ABC 123" value={form.plateNumber} onChange={(e) => setForm({ ...form, plateNumber: formatPlate(e.target.value) })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Ad Soyad</label>
                  <input className="form-input" placeholder="Ahmet Yılmaz" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" placeholder="0532 111 2233" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" placeholder="ahmet@email.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                {!isOperator && (
                  <div className="form-group">
                    <label>Şube</label>
                    <SearchableSelect
                      value={form.branchId}
                      onChange={(v) => setForm({ ...form, branchId: v })}
                      options={branches.map((b) => ({ value: b.id, label: b.name, description: b.address }))}
                      placeholder="Şube seçin"
                      searchPlaceholder="Şube ara..."
                    />
                  </div>
                )}
                <div className="form-group">
                  <label>Tarife</label>
                  <SearchableSelect
                    value={form.tariffId}
                    onChange={(v) => setForm({ ...form, tariffId: v })}
                    options={tariffs.filter(t => t.type !== 'HOURLY').map((t) => ({ value: t.id, label: `${t.name} — ₺${t.price}` }))}
                    placeholder="Tarife seçin"
                    searchPlaceholder="Tarife ara..."
                  />
                </div>
              </div>
              {/* NFC Ödeme alanı — tek ödeme yöntemi */}
              {(() => {
                const branchGates = gates.filter(g => g.branchId === form.branchId && g.serialBridgeUrl && g.isActive);
                const tariff = tariffs.find(t => t.id === form.tariffId);
                const monthlyPrice = Number(tariff?.price || 0) * (newSubIsStaff ? 0.75 : 1);
                const total = Math.round(monthlyPrice * newSubMonths);
                return (
                  <div style={{ padding: 14, borderRadius: 8, background: 'rgba(52,211,153,0.06)', border: '1px solid rgba(52,211,153,0.25)', marginBottom: 10 }}>
                    <label style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, display: 'block', color: 'var(--accent-green)' }}>
                      <Nfc size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} /> NFC ile Ödeme
                    </label>
                    <div className="form-group" style={{ marginBottom: 10 }}>
                      <label style={{ fontSize: 12 }}>Süre</label>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                        {[1, 3, 6, 12].map(m => (
                          <button key={m} type="button" onClick={() => setNewSubMonths(m)} style={{
                            padding: '6px', fontSize: 12, fontWeight: 700, borderRadius: 5, cursor: 'pointer',
                            border: `2px solid ${newSubMonths === m ? 'var(--accent-green)' : 'var(--border)'}`,
                            background: newSubMonths === m ? 'rgba(52,211,153,0.15)' : 'transparent',
                            color: newSubMonths === m ? 'var(--accent-green)' : 'var(--text-secondary)',
                          }}>{m} Ay</button>
                        ))}
                      </div>
                    </div>
                    <div className="form-group" style={{ marginBottom: 10 }}>
                      <label style={{ fontSize: 12 }}>Kapı (Validatör)</label>
                      {!form.branchId ? (
                        <div style={{ padding: 8, fontSize: 12, color: 'var(--text-muted)' }}>Önce şube seçin</div>
                      ) : branchGates.length === 0 ? (
                        <div style={{ padding: 8, fontSize: 12, color: 'var(--accent-red)' }}>Bu şubede validatörlü kapı yok</div>
                      ) : (
                        <SearchableSelect
                          value={newSubGateId}
                          onChange={setNewSubGateId}
                          options={branchGates.map(g => ({ value: g.id, label: g.name, description: g.serialBridgeUrl }))}
                          placeholder="Kapı seçin"
                          searchPlaceholder="Kapı ara..."
                        />
                      )}
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 10 }}>
                      <input type="checkbox" checked={newSubIsStaff} onChange={(e) => setNewSubIsStaff(e.target.checked)} />
                      Belediye Personeli (%25 indirim)
                    </label>
                    {total > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 8, borderTop: '1px dashed rgba(52,211,153,0.3)' }}>
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Tahsil Edilecek:</span>
                        <span style={{ fontSize: 18, fontWeight: 800, color: 'var(--accent-green)' }}>₺{total}</span>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleCreate} disabled={!newSubGateId || !form.tariffId}>
                <Nfc size={14} /> NFC ile Tahsil Et
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Düzenleme Modal */}
      {editModal && (
        <div className="modal-overlay" onClick={() => setEditModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 700, width: '95vw' }}>
            <div className="modal-header">
              <h3>Abone Düzenle — {editModal.name}</h3>
              <button className="modal-close" onClick={() => setEditModal(null)}><X size={18} /></button>
            </div>
            {/* Tablar */}
            <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', padding: '0 16px' }}>
              {[
                { key: 'info', label: 'Bilgiler' },
                { key: 'invoice', label: 'Fatura Ayarları' },
                { key: 'history', label: `Geçmiş${editInvoices.length ? ` (${editInvoices.length})` : ''}` },
              ].map(t => (
                <button key={t.key} onClick={() => setEditTab(t.key)}
                  style={{
                    padding: '10px 16px', fontSize: 13, fontWeight: 600, border: 'none', cursor: 'pointer',
                    background: 'transparent',
                    color: editTab === t.key ? 'var(--accent-blue)' : 'var(--text-muted)',
                    borderBottom: editTab === t.key ? '2px solid var(--accent-blue)' : '2px solid transparent',
                  }}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="modal-body" style={{ minHeight: 350, maxHeight: '65vh', overflowY: 'auto' }}>
              {/* TAB: Bilgiler */}
              {editTab === 'info' && (<>
              <div className="form-row">
                <div className="form-group">
                  <label>Plaka</label>
                  <input className="form-input" value={editForm.plateNumber} onChange={(e) => setEditForm({ ...editForm, plateNumber: formatPlate(e.target.value) })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Ad Soyad</label>
                  <input className="form-input" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" value={editForm.email} onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>TC Kimlik No</label>
                  <input className="form-input" value={editForm.tcNo} onChange={(e) => setEditForm({ ...editForm, tcNo: e.target.value })} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Araç Tipi</label>
                  <select className="form-select" value={editForm.vehicleType} onChange={(e) => setEditForm({ ...editForm, vehicleType: e.target.value })}>
                    <option value="BINEK">Binek</option>
                    <option value="BUYUK">Büyük Araç</option>
                  </select>
                </div>
              </div>
              <div className="form-row">
                {!isOperator && (
                  <div className="form-group">
                    <label>Şube</label>
                    <SearchableSelect
                      value={editForm.branchId}
                      onChange={(v) => setEditForm({ ...editForm, branchId: v })}
                      options={branches.map((b) => ({ value: b.id, label: b.name, description: b.address }))}
                      placeholder="Şube seçin"
                      searchPlaceholder="Şube ara..."
                    />
                  </div>
                )}
                <div className="form-group">
                  <label>Tarife</label>
                  <SearchableSelect
                    value={editForm.tariffId}
                    onChange={(v) => setEditForm({ ...editForm, tariffId: v })}
                    options={tariffs.filter(t => t.type !== 'HOURLY').map((t) => ({ value: t.id, label: `${t.name} — ₺${t.price}` }))}
                    placeholder="Tarife seçin"
                    searchPlaceholder="Tarife ara..."
                  />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Başlangıç Tarihi</label>
                  <input className="form-input" type="date" value={editForm.startDate} onChange={(e) => setEditForm({ ...editForm, startDate: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Bitiş Tarihi</label>
                  <input className="form-input" type="date" value={editForm.endDate} onChange={(e) => setEditForm({ ...editForm, endDate: e.target.value })} />
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.15)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                  <input type="checkbox" checked={editForm.isStaff} onChange={(e) => setEditForm({ ...editForm, isStaff: e.target.checked })} style={{ width: 18, height: 18, cursor: 'pointer' }} />
                  <span style={{ fontWeight: 600 }}>Belediye Personeli (%25 indirim)</span>
                </label>
              </div>
              </>)}

              {/* TAB: Fatura Ayarları */}
              {editTab === 'invoice' && (<>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, display: 'block' }}>Fatura Tipi</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button"
                    className={`btn ${editForm.invoiceType === 'BIREYSEL' ? 'btn-primary' : 'btn-outline'}`}
                    style={{ flex: 1, padding: '10px 12px', fontSize: 13 }}
                    onClick={() => setEditForm({ ...editForm, invoiceType: 'BIREYSEL' })}>
                    Bireysel (Münferit)
                  </button>
                  <button type="button"
                    className={`btn ${editForm.invoiceType === 'KURUMSAL' ? 'btn-primary' : 'btn-outline'}`}
                    style={{ flex: 1, padding: '10px 12px', fontSize: 13 }}
                    onClick={() => setEditForm({ ...editForm, invoiceType: 'KURUMSAL' })}>
                    Kurumsal
                  </button>
                </div>
              </div>
              {editForm.invoiceType === 'BIREYSEL' && (
                <div style={{ padding: 16, borderRadius: 8, background: 'var(--bg-secondary)', fontSize: 13, color: 'var(--text-secondary)' }}>
                  Abonelik ödemelerinde fatura <strong>{editForm.name || 'abone adı'}</strong> adına münferit olarak kesilecektir.
                </div>
              )}
              {editForm.invoiceType === 'KURUMSAL' && (
                <div style={{ padding: 16, borderRadius: 8, background: 'rgba(14,165,233,0.06)', border: '1px solid rgba(14,165,233,0.15)' }}>
                  <div className="form-group" style={{ marginBottom: 10 }}>
                    <label>Şirket Unvanı *</label>
                    <input className="form-input" placeholder="ABC Ltd. Şti." value={editForm.companyName} onChange={(e) => setEditForm({ ...editForm, companyName: e.target.value })} />
                  </div>
                  <div className="form-row" style={{ marginBottom: 10 }}>
                    <div className="form-group">
                      <label>Vergi Numarası (VKN) *</label>
                      <input className="form-input" placeholder="1234567890" value={editForm.taxNo} onChange={(e) => setEditForm({ ...editForm, taxNo: e.target.value })} maxLength={11} />
                    </div>
                    <div className="form-group">
                      <label>Vergi Dairesi</label>
                      <input className="form-input" placeholder="Yakutiye VD" value={editForm.taxOffice} onChange={(e) => setEditForm({ ...editForm, taxOffice: e.target.value })} />
                    </div>
                  </div>
                  <div className="form-group">
                    <label>Şirket Adresi</label>
                    <input className="form-input" placeholder="Şirket adresi" value={editForm.companyAddress} onChange={(e) => setEditForm({ ...editForm, companyAddress: e.target.value })} />
                  </div>
                </div>
              )}
              </>)}

              {/* TAB: Geçmiş */}
              {editTab === 'history' && (<>
              {/* Abonelik Geçmişi */}
              <label style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, display: 'block' }}>Abonelik Geçmişi</label>
              {editHistory.length === 0 ? (
                <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Geçmiş kayıt yok</div>
              ) : (
                <div style={{ borderRadius: 8, border: '1px solid var(--border-color)', overflow: 'hidden', marginBottom: 20 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-secondary)' }}>
                        <th style={{ padding: '6px 8px', textAlign: 'left', color: 'var(--text-muted)', fontWeight: 600 }}>Dönem</th>
                        <th style={{ padding: '6px 8px', textAlign: 'left', color: 'var(--text-muted)', fontWeight: 600 }}>Tarife</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--text-muted)', fontWeight: 600 }}>Durum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {editHistory.map((h, i) => {
                        const color = h.status === 'ACTIVE' ? 'var(--accent-green)' : h.status === 'EXPIRED' ? 'var(--accent-red)' : h.status === 'APPROVED' ? 'var(--accent-blue, #3b82f6)' : 'var(--accent-orange)';
                        const label = h.status === 'ACTIVE' ? 'Aktif' : h.status === 'EXPIRED' ? 'Süresi Dolmuş' : h.status === 'APPROVED' ? 'Ödeme Bekleniyor' : h.status === 'PENDING' ? 'Onay Bekleniyor' : h.status === 'CANCELLED' ? 'İptal' : h.status;
                        return (
                          <tr key={h.id} style={{ borderTop: i > 0 ? '1px solid var(--border-color)' : 'none' }}>
                            <td style={{ padding: '6px 8px' }}>{new Date(h.startDate).toLocaleDateString('tr-TR')} — {new Date(h.endDate).toLocaleDateString('tr-TR')}</td>
                            <td style={{ padding: '6px 8px', color: 'var(--text-secondary)' }}>{h.tariffName}</td>
                            <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                              <span style={{ padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 600, color, background: `${color}18`, border: `1px solid ${color}33` }}>{label}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Ödeme & Fatura Geçmişi */}
              <label style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, display: 'block' }}>Ödeme & Fatura Geçmişi</label>
              {editInvoices.length === 0 ? (
                <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Ödeme kaydı yok</div>
              ) : (
                <div style={{ borderRadius: 8, border: '1px solid var(--border-color)', overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-secondary)' }}>
                        <th style={{ padding: '6px 8px', textAlign: 'left', color: 'var(--text-muted)', fontWeight: 600 }}>Tarih</th>
                        <th style={{ padding: '6px 8px', textAlign: 'left', color: 'var(--text-muted)', fontWeight: 600 }}>Yöntem</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--text-muted)', fontWeight: 600 }}>Tutar</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--text-muted)', fontWeight: 600 }}>Ödeme</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--text-muted)', fontWeight: 600 }}>Fatura</th>
                      </tr>
                    </thead>
                    <tbody>
                      {editInvoices.map((p, i) => {
                        const payColor = p.status === 'COMPLETED' ? 'var(--accent-green)' : p.status === 'FAILED' ? 'var(--accent-red)' : p.status === 'REFUNDED' ? 'var(--text-muted)' : 'var(--accent-orange)';
                        const payLabel = p.status === 'COMPLETED' ? 'Başarılı' : p.status === 'FAILED' ? 'Başarısız' : p.status === 'REFUNDED' ? 'İade' : 'Bekliyor';
                        const methodLabel = p.paymentMethod === 'ONLINE_HALKBANK' ? 'Halkbank 3D' : p.paymentMethod === 'ONLINE_IYZICO' ? 'iyzico' : p.paymentMethod === 'KENTKART' ? 'KentKart' : p.paymentMethod === 'TEMASSIZ_KART' ? 'Temassız Kart' : p.paymentMethod === 'FREE' ? 'Ücretsiz' : p.paymentMethod;
                        const inv = p.invoice;
                        const invColor = !inv ? 'var(--text-muted)' : inv.status === 'SUCCEEDED' ? 'var(--accent-green)' : inv.status === 'FAILED' ? 'var(--accent-red)' : 'var(--accent-blue)';
                        const invLabel = !inv ? '—' : inv.status === 'SUCCEEDED' ? (inv.invoiceNumber || 'Başarılı') : inv.status === 'FAILED' ? 'Başarısız' : inv.status === 'SENT' ? 'Gönderildi' : 'Bekliyor';
                        return (
                          <tr key={p.id} style={{ borderTop: i > 0 ? '1px solid var(--border-color)' : 'none' }}>
                            <td style={{ padding: '6px 8px', color: 'var(--text-secondary)' }}>
                              {new Date(p.paidAt || p.createdAt).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                            </td>
                            <td style={{ padding: '6px 8px', color: 'var(--text-secondary)' }}>{methodLabel}</td>
                            <td style={{ padding: '6px 8px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: p.status === 'COMPLETED' ? 'var(--accent-green)' : 'var(--text-secondary)' }}>
                              ₺{parseFloat(p.amount).toFixed(2)}
                            </td>
                            <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                              <span style={{ padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 600, color: payColor, background: `${payColor}18`, border: `1px solid ${payColor}33` }}>{payLabel}</span>
                            </td>
                            <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                              {inv && inv.pdfUrl ? (
                                <a href={inv.pdfUrl} target="_blank" rel="noopener noreferrer" style={{ padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 600, color: invColor, background: `${invColor}18`, border: `1px solid ${invColor}33`, textDecoration: 'none', display: 'inline-block' }}>{invLabel}</a>
                              ) : (
                                <span style={{ padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 600, color: invColor, background: !inv ? 'transparent' : `${invColor}18`, border: !inv ? 'none' : `1px solid ${invColor}33` }}>{invLabel}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              </>)}
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setEditModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleEdit}>Kaydet</button>
            </div>
          </div>
        </div>
      )}

      {/* Aktivasyon Modal */}
      {activateModal && (
        <div className="modal-overlay" onClick={() => setActivateModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <div className="modal-header">
              <h3>Aboneliği Aktifleştir</h3>
              <button className="modal-close" onClick={() => setActivateModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-secondary)', marginBottom: 16, fontSize: 13 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Plaka:</span>
                  <span className="plate-badge">{activateModal.plateNumber}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Ad Soyad:</span>
                  <span style={{ fontWeight: 600 }}>{activateModal.name}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Şube:</span>
                  <span>{activateModal.branch?.name}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Tarife:</span>
                  <span>{activateModal.tariff?.name}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}>
                  <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>Tutar:</span>
                  {activateStaff ? (
                    <span>
                      <span style={{ textDecoration: 'line-through', color: 'var(--text-muted)', marginRight: 6 }}>₺{Number(activateModal.tariff?.price || 0).toFixed(0)}</span>
                      <span style={{ color: 'var(--accent-green)', fontWeight: 700 }}>₺{(Number(activateModal.tariff?.price || 0) * 0.75).toFixed(0)}</span>
                      <span style={{ fontSize: 11, color: 'var(--accent-green)', marginLeft: 4 }}>(%25 personel indirimi)</span>
                    </span>
                  ) : (
                    <span style={{ fontWeight: 700 }}>₺{Number(activateModal.tariff?.price || 0).toFixed(0)}</span>
                  )}
                </div>
              </div>

              <div style={{ padding: 10, borderRadius: 8, background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.15)', marginBottom: 16 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={activateStaff}
                    onChange={(e) => setActivateStaff(e.target.checked)}
                    style={{ width: 18, height: 18, cursor: 'pointer' }}
                  />
                  <div>
                    <span style={{ fontWeight: 600 }}>Belediye Personeli</span>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                      {activateModal.isStaff ? 'Müşteri personel olarak başvurmuş' : 'Müşteri personel olarak başvurmamış'}
                      {' — gerekirse düzeltin'}
                    </div>
                  </div>
                </label>
              </div>

              <div className="form-group">
                <label>Belediye Fiş Numarası</label>
                <input
                  className="form-input"
                  placeholder="Fiş numarasını girin"
                  value={receiptNumber}
                  onChange={(e) => setReceiptNumber(e.target.value)}
                  autoFocus
                />
                <small style={{ color: 'var(--text-muted)', marginTop: 4, display: 'block' }}>
                  Müşterinin belediye veznisinden aldığı fiş numarasını girin. Abonelik aktifleştirilecek ve plaka kameralara eklenecektir.
                </small>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setActivateModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={handleActivate} disabled={activating || !receiptNumber.trim()}>
                <CheckCircle size={14} />
                {activating ? 'Aktifleştiriliyor...' : 'Aktifleştir'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Yenileme Modal */}
      {renewModal && (() => {
        const base = renewModal.endDate && new Date(renewModal.endDate) > new Date() ? new Date(renewModal.endDate) : new Date();
        const newEnd = new Date(base); newEnd.setMonth(newEnd.getMonth() + renewMonths);
        const monthlyPrice = Number(renewModal.tariff?.price || 0) * (renewModal.isStaff ? 0.75 : 1);
        const totalPrice = monthlyPrice * renewMonths;
        return (
          <div className="modal-overlay" onClick={() => setRenewModal(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
              <div className="modal-header">
                <h3>Aboneliği Yenile</h3>
                <button className="modal-close" onClick={() => setRenewModal(null)}><X size={18} /></button>
              </div>
              <div className="modal-body">
                <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-secondary)', marginBottom: 14, fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Plaka:</span>
                    <span className="plate-badge">{renewModal.plateNumber}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Abone:</span>
                    <span style={{ fontWeight: 600 }}>{renewModal.name}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Tarife:</span>
                    <span>{renewModal.tariff?.name}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--text-muted)' }}>Mevcut Bitiş:</span>
                    <span style={{ fontFamily: "'JetBrains Mono',monospace" }}>{renewModal.endDate ? new Date(renewModal.endDate).toLocaleDateString('tr-TR') : '-'}</span>
                  </div>
                </div>

                <label style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, display: 'block' }}>Yenileme Süresi</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginBottom: 14 }}>
                  {[1, 3, 6, 12].map(m => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setRenewMonths(m)}
                      style={{
                        padding: '10px 8px', fontSize: 13, fontWeight: 700,
                        borderRadius: 6, cursor: 'pointer',
                        border: `2px solid ${renewMonths === m ? 'var(--accent-cyan)' : 'var(--border)'}`,
                        background: renewMonths === m ? 'rgba(14,165,233,0.12)' : 'transparent',
                        color: renewMonths === m ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                        transition: 'all 0.15s',
                      }}
                    >
                      {m} Ay
                    </button>
                  ))}
                </div>

                {/* Kapı (NFC Validatör) */}
                {(() => {
                  const branchGates = gates.filter(g => g.branchId === renewModal.branchId && g.serialBridgeUrl && g.isActive);
                  return (
                    <div style={{ marginBottom: 14 }}>
                      <label style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, display: 'block' }}>
                        <Nfc size={13} style={{ verticalAlign: 'middle', marginRight: 4, color: 'var(--accent-green)' }} />
                        NFC Validatör Kapısı
                      </label>
                      {branchGates.length === 0 ? (
                        <div style={{ padding: 10, borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', color: 'var(--accent-red)', fontSize: 12 }}>
                          Bu şubede validatörlü aktif kapı bulunamadı — ödeme alınamaz
                        </div>
                      ) : (
                        <SearchableSelect
                          value={renewGateId}
                          onChange={setRenewGateId}
                          options={branchGates.map(g => ({ value: g.id, label: g.name, description: g.serialBridgeUrl }))}
                          placeholder="Kapı seçin"
                          searchPlaceholder="Kapı ara..."
                        />
                      )}
                    </div>
                  );
                })()}

                <div style={{ padding: 14, borderRadius: 8, background: 'rgba(52,211,153,0.08)', border: '1px solid rgba(52,211,153,0.25)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13 }}>
                    <span style={{ color: 'var(--text-secondary)' }}>Yeni Bitiş Tarihi:</span>
                    <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-green)' }}>
                      {newEnd.toLocaleDateString('tr-TR')}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 8, borderTop: '1px dashed rgba(52,211,153,0.3)' }}>
                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Toplam Tutar:</span>
                    <div style={{ textAlign: 'right' }}>
                      <span style={{ fontSize: 18, fontWeight: 800, color: 'var(--accent-green)' }}>₺{totalPrice.toFixed(0)}</span>
                      {renewModal.isStaff && (
                        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>%25 personel indirimi uygulandı</div>
                      )}
                      <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 1 }}>₺{monthlyPrice.toFixed(0)}/ay × {renewMonths} ay</div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-outline" onClick={() => setRenewModal(null)}>İptal</button>
                <button className="btn btn-primary" onClick={handleConfirmRenew} disabled={!renewGateId}>
                  <Nfc size={14} /> NFC ile Tahsil Et (₺{totalPrice.toFixed(0)})
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* NFC Ödeme Progress Modalı */}
      {nfcState && (
        <div className="modal-overlay">
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <div className="modal-header">
              <h3>NFC ile Ödeme</h3>
              {nfcState.status !== 'waiting' && (
                <button className="modal-close" onClick={() => setNfcState(null)}><X size={18} /></button>
              )}
            </div>
            <div className="modal-body" style={{ textAlign: 'center', padding: '28px 24px' }}>
              {nfcState.status === 'waiting' && (
                <>
                  <div style={{ width: 80, height: 80, margin: '0 auto 16px', borderRadius: '50%', background: 'rgba(52,211,153,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Nfc size={40} style={{ color: 'var(--accent-green)' }} />
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--accent-green)', marginBottom: 6 }}>Kart Bekleniyor</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14 }}>
                    Müşteri <strong>{nfcState.gate?.name}</strong> validatörüne kartını okutsun
                  </div>
                  <div style={{ padding: 12, borderRadius: 8, background: 'var(--bg-secondary)', marginBottom: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Plaka:</span>
                      <span className="plate-badge">{nfcState.plate}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Tutar:</span>
                      <span style={{ fontSize: 18, fontWeight: 800, color: 'var(--accent-green)' }}>₺{nfcState.amount} <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)' }}>({nfcState.months} ay)</span></span>
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    <Loader size={11} className="spinner" style={{ display: 'inline-block', verticalAlign: 'middle', marginRight: 4 }} />
                    İşleniyor, lütfen bekleyin...
                  </div>
                </>
              )}
              {nfcState.status === 'success' && (
                <>
                  <div style={{ width: 80, height: 80, margin: '0 auto 16px', borderRadius: '50%', background: 'rgba(52,211,153,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <CheckCircle size={46} style={{ color: 'var(--accent-green)' }} />
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--accent-green)', marginBottom: 6 }}>Ödeme Başarılı</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    <strong>{nfcState.plate}</strong> — ₺{nfcState.amount} tahsil edildi
                  </div>
                  {nfcState.newEndDate && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                      Yeni bitiş: {new Date(nfcState.newEndDate).toLocaleDateString('tr-TR')}
                    </div>
                  )}
                </>
              )}
              {nfcState.status === 'failed' && (
                <>
                  <div style={{ width: 80, height: 80, margin: '0 auto 16px', borderRadius: '50%', background: 'rgba(239,68,68,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <X size={46} style={{ color: 'var(--accent-red)' }} />
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--accent-red)', marginBottom: 6 }}>Ödeme Başarısız</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)', padding: '0 16px' }}>
                    {nfcState.error || 'Validatörden yanıt alınamadı'}
                  </div>
                </>
              )}
            </div>
            {nfcState.status !== 'waiting' && (
              <div className="modal-footer">
                <button className="btn btn-primary" onClick={() => setNfcState(null)} style={{ width: '100%', justifyContent: 'center' }}>Kapat</button>
              </div>
            )}
          </div>
        </div>
      )}

      {showImport && (
        <BulkImportModal
          title="Toplu Abone Import"
          description="Excel dosyasından toplu abone ekleyin. İlk satır başlık olarak atlanır."
          templateColumns={[
            { header: 'Plaka', example: '25ABC123' },
            { header: 'Ad Soyad', example: 'Ahmet Yılmaz' },
            { header: 'Telefon', example: '05551234567' },
            { header: 'E-posta', example: 'ahmet@mail.com' },
            { header: 'Başlangıç', example: '2026-04-18' },
            { header: 'Bitiş', example: '2026-05-18' },
          ]}
          extraFields={
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              {!isOperator && (
                <select className="form-select" value={form.branchId} onChange={e => setForm(f => ({ ...f, branchId: e.target.value }))} style={{ flex: 1, fontSize: 11 }}>
                  <option value="">Şube seçin</option>
                  {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <select className="form-select" value={form.tariffId} onChange={e => setForm(f => ({ ...f, tariffId: e.target.value }))} style={{ flex: 1, fontSize: 11 }}>
                <option value="">Tarife seçin</option>
                {tariffs.filter(t => t.type !== 'HOURLY').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
          }
          onUpload={(file) => {
            if (!form.branchId || !form.tariffId) throw new Error('Şube ve tarife seçimi zorunlu');
            return api.bulkImportSubscribers(file, form.branchId, form.tariffId);
          }}
          onClose={() => { setShowImport(false); loadSubscribers(); }}
        />
      )}
    </div>
  );
}
