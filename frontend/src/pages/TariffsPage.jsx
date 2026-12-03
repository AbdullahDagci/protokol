// ============= TariffsPage.jsx =============
import { useState, useEffect } from 'react';
import { Check, Clock, Edit3, Plus, Trash2, X } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';

const TYPE_LABELS = { HOURLY: 'Saatlik', DAILY: 'Günlük', WEEKLY: 'Haftalık', MONTHLY: 'Aylık', YEARLY: 'Yıllık' };
const TYPE_COLORS = { HOURLY: '#22d3ee', DAILY: '#a78bfa', WEEKLY: '#f472b6', MONTHLY: '#34d399', YEARLY: '#fbbf24' };
const VEHICLE_LABELS = { BINEK: 'Binek', BUYUK: 'Büyük Araç' };
const DAY_LABELS = { ALL: 'Her Gün', WEEKDAY: 'Hafta İçi', WEEKEND: 'Hafta Sonu' };
const DAY_TYPES = [
  { value: 'ALL', label: 'Her Gün' },
  { value: 'WEEKDAY', label: 'Hafta İçi' },
  { value: 'WEEKEND', label: 'Hafta Sonu' },
];
const DAY_COLORS = { ALL: '#3b82f6', WEEKDAY: '#8b5cf6', WEEKEND: '#f59e0b' };

const EMPTY_FORM = {
  name: '', type: 'HOURLY', price: '', unit: 'saat', description: '',
  vehicleType: '', minMinutes: '', maxMinutes: '',
  validStartTime: '', validEndTime: '', validDays: '', sortOrder: 0,
};

export default function TariffsPage() {
  const [tariffs, setTariffs] = useState([]);
  const [filterType, setFilterType] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const notify = useNotification();

  // Zaman kuralları modal state
  const [selectedTariff, setSelectedTariff] = useState(null);
  const [timeRules, setTimeRules] = useState([]);
  const [activeTab, setActiveTab] = useState('ALL');
  const [showRuleForm, setShowRuleForm] = useState(false);
  const [ruleForm, setRuleForm] = useState({ dayType: 'ALL', startHour: 0, endHour: 1, price: '' });

  const loadData = () => api.getTariffs().then(setTariffs).catch(() => {});
  useEffect(() => { loadData(); }, []);

  const filtered = tariffs.filter(t => !filterType || t.type === filterType);

  // ========== CRUD ==========
  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowModal(true);
  };

  const openEdit = (t) => {
    setEditingId(t.id);
    setForm({
      name: t.name, type: t.type, price: t.price.toString(), unit: t.unit,
      description: t.description || '', vehicleType: t.vehicleType || '',
      minMinutes: t.minMinutes ?? '', maxMinutes: t.maxMinutes ?? '',
      validStartTime: t.validStartTime || '', validEndTime: t.validEndTime || '',
      validDays: t.validDays || '', sortOrder: t.sortOrder,
    });
    setShowModal(true);
  };

  const handleSave = async () => {
    if (!form.name || !form.price) return notify.error('Ad ve fiyat zorunlu');
    try {
      const data = {
        name: form.name, type: form.type, price: parseFloat(form.price), unit: form.unit,
        description: form.description || null, sortOrder: parseInt(form.sortOrder) || 0,
        vehicleType: form.vehicleType || null,
        validStartTime: form.validStartTime || null,
        validEndTime: form.validEndTime || null,
        validDays: form.validDays || null,
        minMinutes: form.minMinutes !== '' ? parseInt(form.minMinutes) : null,
        maxMinutes: form.maxMinutes !== '' ? parseInt(form.maxMinutes) : null,
      };
      if (editingId) {
        await api.updateTariff(editingId, data);
        notify.success('Tarife güncellendi');
      } else {
        await api.createTariff(data);
        notify.success('Tarife oluşturuldu');
      }
      setShowModal(false);
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleDelete = async (id) => {
    if (!confirm('Bu tarifeyi silmek istediğinize emin misiniz?')) return;
    try {
      const res = await api.deleteTariff(id);
      notify.success(res.message || 'Tarife silindi');
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  // ========== ZAMAN KURALLARI ==========
  const openTimeRules = async (tariff) => {
    setSelectedTariff(tariff);
    setActiveTab('ALL');
    try { setTimeRules(await api.getTimeRules(tariff.id)); } catch (err) { notify.error(err.message); }
  };

  const closeTimeRules = () => { setSelectedTariff(null); setTimeRules([]); setShowRuleForm(false); };

  const handleAddRule = async () => {
    if (!ruleForm.price || ruleForm.price <= 0) return notify.error('Geçerli bir fiyat girin');
    if (ruleForm.startHour >= ruleForm.endHour) return notify.error('Başlangıç saati bitiş saatinden küçük olmalı');
    try {
      const rule = await api.createTimeRule(selectedTariff.id, {
        dayType: ruleForm.dayType, startHour: parseInt(ruleForm.startHour),
        endHour: parseInt(ruleForm.endHour), price: parseFloat(ruleForm.price),
      });
      setTimeRules([...timeRules, rule]);
      setShowRuleForm(false);
      setRuleForm({ dayType: 'ALL', startHour: 0, endHour: 1, price: '' });
    } catch (err) { notify.error(err.message); }
  };

  const handleDeleteRule = async (ruleId) => {
    try { await api.deleteTimeRule(selectedTariff.id, ruleId); setTimeRules(timeRules.filter(r => r.id !== ruleId)); } catch (err) { notify.error(err.message); }
  };

  const filteredRules = timeRules.filter(r => activeTab === 'ALL_VIEW' || r.dayType === activeTab);

  const getHourBlocks = () => {
    const blocks = [];
    for (let h = 0; h < 24; h++) {
      const rule = timeRules.find(r => (activeTab === 'ALL_VIEW' || r.dayType === activeTab) && h >= r.startHour && h < r.endHour);
      blocks.push({ hour: h, rule });
    }
    return blocks;
  };

  const set = (key, val) => setForm(f => ({ ...f, [key]: val }));

  return (
    <div className="fade-in">
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <select className="form-select" style={{ width: 'auto', minWidth: 160 }}
            value={filterType} onChange={e => setFilterType(e.target.value)}>
            <option value="">Tüm Tipler</option>
            <option value="HOURLY">Saatlik</option>
            <option value="MONTHLY">Aylık</option>
            <option value="DAILY">Günlük</option>
            <option value="WEEKLY">Haftalık</option>
            <option value="YEARLY">Yıllık</option>
          </select>
        </div>
        <button className="btn btn-primary" onClick={openCreate} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Plus size={16} /> Yeni Tarife
        </button>
      </div>

      {/* Tablo */}
      <div className="card">
        <DataTable
          columns={[
            { key: 'name', label: 'Tarife Adı', style: { fontWeight: 600 } },
            { key: 'type', label: 'Tip', render: (v) => (
              <span style={{ background: (TYPE_COLORS[v] || '#3b82f6') + '20', color: TYPE_COLORS[v] || '#3b82f6', padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 600 }}>
                {TYPE_LABELS[v] || v}
              </span>
            )},
            { key: 'price', label: 'Fiyat', render: (v, row) => parseFloat(v) === 0
              ? <span style={{ color: 'var(--accent-green)', fontWeight: 700 }}>ÜCRETSİZ</span>
              : `₺${parseFloat(v).toLocaleString('tr-TR')} / ${row.unit}`,
              style: { fontFamily: "'JetBrains Mono',monospace", fontWeight: 700 }
            },
            { key: 'vehicleType', label: 'Araç Tipi', render: (v) => v ? (
              <span style={{ background: v === 'BINEK' ? '#3b82f620' : '#f59e0b20', color: v === 'BINEK' ? '#3b82f6' : '#f59e0b', padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 600 }}>{VEHICLE_LABELS[v]}</span>
            ) : <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Tümü</span> },
            { key: 'validStartTime', label: 'Geçerli Saat', render: (v, row) => v && row.validEndTime
              ? `${v} - ${row.validEndTime}`
              : <span style={{ color: 'var(--text-muted)' }}>-</span>,
              style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 13 }
            },
            { key: 'validDays', label: 'Geçerli Gün', render: (v) => v ? (
              <span style={{ background: (DAY_COLORS[v] || '#3b82f6') + '20', color: DAY_COLORS[v] || '#3b82f6', padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 600 }}>{DAY_LABELS[v]}</span>
            ) : <span style={{ color: 'var(--text-muted)' }}>-</span> },
            { key: 'minMinutes', label: 'Kademe (dk)', render: (v, row) => v != null && row.maxMinutes != null
              ? `${v} - ${row.maxMinutes}`
              : <span style={{ color: 'var(--text-muted)' }}>-</span>,
              style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 13 }
            },
            { key: '_actions', label: 'İşlem', headerStyle: { textAlign: 'center' }, render: (_, t) => (
              <div style={{ display: 'flex', gap: 6, justifyContent: 'center' }}>
                <button className="btn btn-sm btn-outline" onClick={() => openEdit(t)} title="Düzenle"><Edit3 size={13} /></button>
                {t.type === 'HOURLY' && (
                  <button className="btn btn-sm btn-outline" onClick={() => openTimeRules(t)} title="Zaman Kuralları" style={{ position: 'relative' }}>
                    <Clock size={13} />
                    {t.timeRules?.length > 0 && (
                      <span style={{ position: 'absolute', top: -6, right: -6, background: TYPE_COLORS.HOURLY, color: '#fff', borderRadius: 10, padding: '0 5px', fontSize: 10, fontWeight: 700 }}>{t.timeRules.length}</span>
                    )}
                  </button>
                )}
                <button className="btn btn-sm btn-danger" onClick={() => handleDelete(t.id)} title="Sil"><Trash2 size={13} /></button>
              </div>
            )},
          ]}
          data={filtered}
          searchPlaceholder="Tarife ara..."
          emptyMessage="Tarife bulunamadı"
          defaultPageSize={20}
        />
      </div>

      {/* Oluştur / Düzenle Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 600, width: '95%' }}>
            <div className="modal-header">
              <h3>{editingId ? 'Tarife Düzenle' : 'Yeni Tarife'}</h3>
              <button className="modal-close" onClick={() => setShowModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body" style={{ padding: 20 }}>
              <div className="form-row" style={{ display: 'flex', gap: 12 }}>
                <div className="form-group" style={{ flex: 2 }}>
                  <label>Tarife Adı</label>
                  <input className="form-input" value={form.name} onChange={e => set('name', e.target.value)} placeholder="Örn: 0-1 Saat" />
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Tip</label>
                  <select className="form-select" value={form.type} onChange={e => set('type', e.target.value)}>
                    <option value="HOURLY">Saatlik</option>
                    <option value="MONTHLY">Aylık</option>
                    <option value="DAILY">Günlük</option>
                    <option value="WEEKLY">Haftalık</option>
                    <option value="YEARLY">Yıllık</option>
                  </select>
                </div>
              </div>
              <div className="form-row" style={{ display: 'flex', gap: 12 }}>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Fiyat (₺)</label>
                  <input className="form-input" type="number" step="0.01" value={form.price} onChange={e => set('price', e.target.value)} placeholder="0.00" />
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Birim</label>
                  <select className="form-select" value={form.unit} onChange={e => set('unit', e.target.value)}>
                    <option value="saat">Saat</option>
                    <option value="gün">Gün</option>
                    <option value="ay">Ay</option>
                    <option value="yıl">Yıl</option>
                  </select>
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Sıra No</label>
                  <input className="form-input" type="number" value={form.sortOrder} onChange={e => set('sortOrder', e.target.value)} />
                </div>
              </div>
              <div className="form-row" style={{ display: 'flex', gap: 12 }}>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Araç Tipi</label>
                  <select className="form-select" value={form.vehicleType} onChange={e => set('vehicleType', e.target.value)}>
                    <option value="">Tümü</option>
                    <option value="BINEK">Binek</option>
                    <option value="BUYUK">Büyük Araç</option>
                  </select>
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Geçerli Günler</label>
                  <select className="form-select" value={form.validDays} onChange={e => set('validDays', e.target.value)}>
                    <option value="">Kısıtlama Yok</option>
                    <option value="ALL">Her Gün</option>
                    <option value="WEEKDAY">Hafta İçi</option>
                    <option value="WEEKEND">Hafta Sonu</option>
                  </select>
                </div>
              </div>
              <div className="form-row" style={{ display: 'flex', gap: 12 }}>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Geçerli Başlangıç Saati</label>
                  <input className="form-input" type="time" value={form.validStartTime} onChange={e => set('validStartTime', e.target.value)} />
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Geçerli Bitiş Saati</label>
                  <input className="form-input" type="time" value={form.validEndTime} onChange={e => set('validEndTime', e.target.value)} />
                </div>
              </div>
              {form.type === 'HOURLY' && (
                <div className="form-row" style={{ display: 'flex', gap: 12 }}>
                  <div className="form-group" style={{ flex: 1 }}>
                    <label>Min Dakika</label>
                    <input className="form-input" type="number" value={form.minMinutes} onChange={e => set('minMinutes', e.target.value)} placeholder="0" />
                  </div>
                  <div className="form-group" style={{ flex: 1 }}>
                    <label>Max Dakika</label>
                    <input className="form-input" type="number" value={form.maxMinutes} onChange={e => set('maxMinutes', e.target.value)} placeholder="60" />
                  </div>
                </div>
              )}
              <div className="form-group">
                <label>Açıklama (Opsiyonel)</label>
                <input className="form-input" value={form.description} onChange={e => set('description', e.target.value)} placeholder="Tarife hakkında not..." />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>{editingId ? 'Güncelle' : 'Kaydet'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Zaman Kuralları Modal */}
      {selectedTariff && (
        <div className="modal-overlay" onClick={closeTimeRules}>
          <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 700, width: '95%' }}>
            <div className="modal-header">
              <h3>{selectedTariff.name} - Zaman Kuralları</h3>
              <button className="modal-close" onClick={closeTimeRules}><X size={18} /></button>
            </div>
            <div className="modal-body" style={{ padding: 20 }}>
              {/* Tablar */}
              <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                {DAY_TYPES.map(dt => (
                  <button key={dt.value}
                    className={`btn btn-sm ${activeTab === dt.value ? 'btn-primary' : 'btn-outline'}`}
                    onClick={() => setActiveTab(dt.value)}
                    style={activeTab === dt.value ? { background: DAY_COLORS[dt.value] } : {}}>
                    {dt.label}
                  </button>
                ))}
              </div>

              {/* 24 Saatlik Timeline Grid */}
              <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(24, 1fr)',
                gap: 1, marginBottom: 20, background: 'var(--border)', borderRadius: 8, overflow: 'hidden',
              }}>
                {getHourBlocks().map(({ hour, rule }) => (
                  <div key={hour} style={{
                    textAlign: 'center', padding: '8px 0', fontSize: 10,
                    background: rule ? DAY_COLORS[rule.dayType] + '30' : 'var(--bg-secondary)',
                    borderBottom: rule ? `3px solid ${DAY_COLORS[rule.dayType]}` : '3px solid transparent',
                  }}
                    title={rule ? `${hour}:00-${rule.endHour}:00 | ₺${parseFloat(rule.price).toFixed(2)}/saat` : `${hour}:00 - Varsayılan fiyat`}>
                    <div style={{ fontWeight: 700, fontFamily: "'JetBrains Mono',monospace" }}>
                      {String(hour).padStart(2, '0')}
                    </div>
                    {rule && (
                      <div style={{ fontSize: 9, color: DAY_COLORS[rule.dayType], fontWeight: 600, marginTop: 2 }}>
                        ₺{parseFloat(rule.price).toFixed(0)}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Kural Listesi */}
              <div style={{ marginBottom: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <h4 style={{ margin: 0, fontSize: 14, color: 'var(--text-secondary)' }}>
                    Tanımlı Kurallar ({filteredRules.length})
                  </h4>
                  <button className="btn btn-sm btn-primary" onClick={() => {
                    setRuleForm({ dayType: activeTab === 'ALL_VIEW' ? 'ALL' : activeTab, startHour: 0, endHour: 1, price: '' });
                    setShowRuleForm(true);
                  }}>
                    <Plus size={14} /> Kural Ekle
                  </button>
                </div>

                {filteredRules.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)', fontSize: 13 }}>
                    Bu tarife için zaman kuralı tanımlanmamış.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {filteredRules
                      .sort((a, b) => a.startHour - b.startHour)
                      .map(rule => (
                        <div key={rule.id} style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                          background: 'var(--bg-secondary)', borderRadius: 8, padding: '10px 14px',
                          borderLeft: `4px solid ${DAY_COLORS[rule.dayType]}`,
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                            <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 14 }}>
                              {String(rule.startHour).padStart(2, '0')}:00 - {String(rule.endHour).padStart(2, '0')}:00
                            </span>
                            <span style={{
                              background: DAY_COLORS[rule.dayType] + '20', color: DAY_COLORS[rule.dayType],
                              padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                            }}>
                              {DAY_TYPES.find(d => d.value === rule.dayType)?.label}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <span style={{
                              fontFamily: "'JetBrains Mono',monospace", fontWeight: 800, fontSize: 16,
                              color: DAY_COLORS[rule.dayType],
                            }}>
                              ₺{parseFloat(rule.price).toFixed(2)}
                            </span>
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>/saat</span>
                            <button className="btn btn-sm btn-danger" onClick={() => handleDeleteRule(rule.id)} style={{ padding: '4px 8px' }}>
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              {/* Kural Ekleme Formu */}
              {showRuleForm && (
                <div style={{ background: 'var(--bg-secondary)', borderRadius: 8, padding: 16, border: '1px solid var(--border)' }}>
                  <h4 style={{ margin: '0 0 12px', fontSize: 14 }}>Yeni Zaman Kuralı</h4>
                  <div className="form-row" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                    <div className="form-group" style={{ flex: 1, minWidth: 120 }}>
                      <label style={{ fontSize: 12 }}>Gün Tipi</label>
                      <select className="form-select" value={ruleForm.dayType}
                        onChange={e => setRuleForm({ ...ruleForm, dayType: e.target.value })}>
                        {DAY_TYPES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                      </select>
                    </div>
                    <div className="form-group" style={{ flex: 1, minWidth: 80 }}>
                      <label style={{ fontSize: 12 }}>Başlangıç Saati</label>
                      <select className="form-select" value={ruleForm.startHour}
                        onChange={e => setRuleForm({ ...ruleForm, startHour: parseInt(e.target.value) })}>
                        {Array.from({ length: 24 }, (_, i) => (
                          <option key={i} value={i}>{String(i).padStart(2, '0')}:00</option>
                        ))}
                      </select>
                    </div>
                    <div className="form-group" style={{ flex: 1, minWidth: 80 }}>
                      <label style={{ fontSize: 12 }}>Bitiş Saati</label>
                      <select className="form-select" value={ruleForm.endHour}
                        onChange={e => setRuleForm({ ...ruleForm, endHour: parseInt(e.target.value) })}>
                        {Array.from({ length: 24 }, (_, i) => (
                          <option key={i + 1} value={i + 1}>{String(i + 1).padStart(2, '0')}:00</option>
                        ))}
                      </select>
                    </div>
                    <div className="form-group" style={{ flex: 1, minWidth: 100 }}>
                      <label style={{ fontSize: 12 }}>Saatlik Ücret (₺)</label>
                      <input className="form-input" type="number" step="0.01" placeholder="0.00"
                        value={ruleForm.price} onChange={e => setRuleForm({ ...ruleForm, price: e.target.value })} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                    <button className="btn btn-sm btn-outline" onClick={() => setShowRuleForm(false)}>İptal</button>
                    <button className="btn btn-sm btn-primary" onClick={handleAddRule}>Kaydet</button>
                  </div>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={closeTimeRules}>Kapat</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
