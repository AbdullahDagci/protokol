import { useState, useEffect, useCallback, useMemo } from 'react';
import { Send, Users, Filter, Clock, FileText, Plus, Pencil, Trash2, X, Eye, Lock } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import SearchableSelect from '../components/SearchableSelect';

const targets = [
  { value: 'ACTIVE_SUBSCRIBERS', label: 'Aktif Aboneler', icon: Users, desc: 'Aboneliği aktif olan tüm aboneler' },
  { value: 'EXPIRING_SUBSCRIBERS', label: 'Süresi Yaklaşan', icon: Filter, desc: 'N gün içinde bitecek aboneler' },
  { value: 'EXPIRED_SUBSCRIBERS', label: 'Süresi Dolmuş', icon: Clock, desc: 'Aboneliği sona ermiş' },
  { value: 'PENDING_SUBSCRIBERS', label: 'Onay Bekleyen', icon: Clock, desc: 'Başvurusu onay bekliyor' },
  { value: 'APPROVED_SUBSCRIBERS', label: 'Ödeme Bekleyen', icon: Clock, desc: 'Onaylı ama ödememiş' },
  { value: 'ALL_SUBSCRIBERS', label: 'Tüm Aboneler', icon: Users, desc: 'Durum fark etmez' },
];

const VARIABLES = [
  { key: 'ad', label: 'Ad Soyad', sample: 'Ahmet Yılmaz' },
  { key: 'plaka', label: 'Plaka', sample: '25ABC123' },
  { key: 'gun', label: 'Kalan Gün', sample: '5' },
  { key: 'tarih', label: 'Bitiş Tarihi', sample: '23.04.2026' },
  { key: 'tutar', label: 'Tutar', sample: '₺800' },
  { key: 'sube', label: 'Şube', sample: 'Aşağı Mumcu' },
];

export default function BulkSmsPage() {
  const notify = useNotification();
  const [branches, setBranches] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [recipients, setRecipients] = useState([]);
  const [recipientsLoading, setRecipientsLoading] = useState(false);

  const [form, setForm] = useState({
    templateId: '',
    target: 'ACTIVE_SUBSCRIBERS',
    branchId: '',
    days: 7,
    message: '',
    skipDedup: false,
  });

  const [tplModal, setTplModal] = useState(null); // {mode:'create'|'edit', template?}
  const [tplForm, setTplForm] = useState({ name: '', message: '', description: '' });

  useEffect(() => {
    Promise.all([api.getBranches(), api.getSmsTemplates()])
      .then(([br, tpl]) => { setBranches(br); setTemplates(tpl); })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const selectedTemplate = useMemo(() => templates.find(t => t.id === form.templateId), [templates, form.templateId]);

  // Şablon seçilince mesajı otomatik doldur
  useEffect(() => {
    if (selectedTemplate) setForm(f => ({ ...f, message: selectedTemplate.message }));
  }, [selectedTemplate?.id]);

  const loadRecipients = useCallback(async (target, branchId, days) => {
    setRecipientsLoading(true);
    try {
      const result = await api.bulkSmsPreview({ target, branchId, days });
      setRecipients(result.recipients || []);
    } catch (_) { setRecipients([]); }
    finally { setRecipientsLoading(false); }
  }, []);

  useEffect(() => { loadRecipients(form.target, form.branchId, form.days); }, [form.target, form.branchId, form.days, loadRecipients]);

  const reloadTemplates = async () => {
    try { setTemplates(await api.getSmsTemplates()); } catch (_) {}
  };

  // Canlı önizleme (ilk alıcıyla örnek substitution)
  const preview = useMemo(() => {
    if (!form.message || !recipients[0]) return '';
    const r = recipients[0];
    const end = r.endDate ? new Date(r.endDate) : null;
    const days = end ? Math.ceil((end - new Date()) / 86400000) : 0;
    return form.message
      .replace(/\{ad\}/g, r.name || '')
      .replace(/\{plaka\}/g, r.plateNumber || '')
      .replace(/\{gun\}/g, String(days))
      .replace(/\{tarih\}/g, end ? end.toLocaleDateString('tr-TR') : '')
      .replace(/\{tutar\}/g, r.tariff?.price ? `₺${Math.round(r.tariff.price)}` : '')
      .replace(/\{sube\}/g, r.branch?.name || '');
  }, [form.message, recipients]);

  const insertVariable = (v) => {
    setForm(f => ({ ...f, message: (f.message || '') + `{${v}}` }));
  };

  const handleSend = async () => {
    if (!form.message.trim()) { notify.error('Mesaj boş olamaz'); return; }
    if (recipients.length === 0) { notify.error('Alıcı yok'); return; }
    const tplName = selectedTemplate ? ` ("${selectedTemplate.name}" şablonu)` : '';
    if (!confirm(`${recipients.length} aboneye SMS gönderilecek${tplName}. Onaylıyor musunuz?`)) return;
    setSending(true);
    try {
      const result = await api.bulkSmsSend({
        target: form.target,
        branchId: form.branchId || undefined,
        days: form.days,
        templateId: form.templateId || undefined,
        message: form.templateId ? undefined : form.message,
        skipDedup: form.skipDedup,
      });
      const parts = [];
      if (result.sentCount) parts.push(`${result.sentCount} gönderildi`);
      if (result.failCount) parts.push(`${result.failCount} başarısız`);
      if (result.skippedCount) parts.push(`${result.skippedCount} dedup atlandı`);
      notify.success(parts.join(' • ') || 'Gönderildi');
    } catch (err) { notify.error(err.message); }
    finally { setSending(false); }
  };

  // Şablon CRUD
  const openTplCreate = () => { setTplForm({ name: '', message: '', description: '' }); setTplModal({ mode: 'create' }); };
  const openTplEdit = (t) => { setTplForm({ name: t.name, message: t.message, description: t.description || '' }); setTplModal({ mode: 'edit', template: t }); };
  const saveTpl = async () => {
    if (!tplForm.message.trim() || (tplModal.mode === 'create' && !tplForm.name.trim())) {
      notify.error('Ad ve mesaj zorunlu'); return;
    }
    try {
      if (tplModal.mode === 'create') {
        await api.createSmsTemplate(tplForm);
        notify.success('Şablon oluşturuldu');
      } else {
        await api.updateSmsTemplate(tplModal.template.id, tplForm);
        notify.success('Şablon güncellendi');
      }
      setTplModal(null);
      reloadTemplates();
    } catch (err) { notify.error(err.message); }
  };
  const deleteTpl = async (t) => {
    if (!confirm(`"${t.name}" şablonunu silmek istediğinize emin misiniz?`)) return;
    try {
      await api.deleteSmsTemplate(t.id);
      notify.success('Şablon silindi');
      if (form.templateId === t.id) setForm(f => ({ ...f, templateId: '', message: '' }));
      reloadTemplates();
    } catch (err) { notify.error(err.message); }
  };

  const charCount = form.message.length;
  const smsCount = charCount === 0 ? 0 : charCount <= 160 ? 1 : Math.ceil(charCount / 153);
  const totalSms = recipients.length * smsCount;

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>Yükleniyor...</div>;

  return (
    <div className="fade-in" style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
      {/* Sol: Form */}
      <div className="card" style={{ flex: '1 1 420px', minWidth: 340 }}>
        <div style={{ padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h3 style={{ fontSize: 16, margin: 0 }}>Toplu SMS</h3>
          </div>

          {/* Şablon Seçici */}
          <div className="form-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <label style={{ margin: 0 }}>SMS Şablonu</label>
              <button className="btn btn-sm btn-outline" onClick={openTplCreate} style={{ padding: '3px 8px', fontSize: 11 }}>
                <Plus size={12} /> Yeni Şablon
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <div
                onClick={() => setForm(f => ({ ...f, templateId: '', message: '' }))}
                style={{
                  padding: 8, borderRadius: 6, cursor: 'pointer', fontSize: 12,
                  border: `2px solid ${!form.templateId ? 'var(--accent-cyan)' : 'var(--border)'}`,
                  background: !form.templateId ? 'rgba(14,165,233,0.08)' : 'transparent',
                  color: !form.templateId ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                  fontWeight: 600,
                }}
              >
                <FileText size={12} style={{ marginRight: 4 }} /> Serbest Mesaj
              </div>
              {templates.map(t => (
                <div
                  key={t.id}
                  onClick={() => setForm(f => ({ ...f, templateId: t.id }))}
                  style={{
                    padding: 8, borderRadius: 6, cursor: 'pointer', fontSize: 12, position: 'relative',
                    border: `2px solid ${form.templateId === t.id ? 'var(--accent-cyan)' : 'var(--border)'}`,
                    background: form.templateId === t.id ? 'rgba(14,165,233,0.08)' : 'transparent',
                    color: form.templateId === t.id ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                    fontWeight: 600,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {t.isSystem ? <Lock size={11} /> : <FileText size={11} />}
                    <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.name}</span>
                  </div>
                  {!t.isSystem && (
                    <div style={{ display: 'flex', gap: 2, position: 'absolute', top: 2, right: 2 }} onClick={(e) => e.stopPropagation()}>
                      <button onClick={() => openTplEdit(t)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'var(--text-muted)' }} title="Düzenle"><Pencil size={10} /></button>
                      <button onClick={() => deleteTpl(t)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: 'var(--accent-red)' }} title="Sil"><Trash2 size={10} /></button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Hedef Kitle */}
          <div className="form-group">
            <label>Hedef Kitle</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              {targets.map(t => (
                <div
                  key={t.value}
                  onClick={() => setForm(f => ({ ...f, target: t.value }))}
                  style={{
                    padding: 8, borderRadius: 6, cursor: 'pointer', fontSize: 11,
                    border: `2px solid ${form.target === t.value ? 'var(--accent-blue,#3b82f6)' : 'var(--border)'}`,
                    background: form.target === t.value ? 'rgba(59,130,246,0.08)' : 'transparent',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 2 }}>
                    <t.icon size={11} style={{ color: form.target === t.value ? 'var(--accent-blue,#3b82f6)' : 'var(--text-muted)' }} />
                    <span style={{ fontWeight: 600 }}>{t.label}</span>
                  </div>
                  <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>{t.desc}</span>
                </div>
              ))}
            </div>
          </div>

          {/* EXPIRING için gün seçimi */}
          {form.target === 'EXPIRING_SUBSCRIBERS' && (
            <div className="form-group">
              <label>Kalan Gün</label>
              <div style={{ display: 'flex', gap: 6 }}>
                {[3, 7, 15, 30].map(d => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setForm(f => ({ ...f, days: d }))}
                    style={{
                      flex: 1, padding: '6px', fontSize: 12, fontWeight: 700, borderRadius: 5,
                      border: `2px solid ${form.days === d ? 'var(--accent-cyan)' : 'var(--border)'}`,
                      background: form.days === d ? 'rgba(14,165,233,0.1)' : 'transparent',
                      color: form.days === d ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                      cursor: 'pointer',
                    }}
                  >{d} gün</button>
                ))}
              </div>
            </div>
          )}

          {/* Şube */}
          <div className="form-group">
            <label>Şube <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(opsiyonel)</span></label>
            <SearchableSelect
              value={form.branchId}
              onChange={(v) => setForm(f => ({ ...f, branchId: v }))}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map(b => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
            />
          </div>

          {/* Mesaj + Değişkenler */}
          <div className="form-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <label style={{ margin: 0 }}>Mesaj {selectedTemplate?.isSystem && <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 400 }}>(sistem şablonu — kopyası gönderilir)</span>}</label>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {VARIABLES.map(v => (
                  <button
                    key={v.key}
                    type="button"
                    onClick={() => insertVariable(v.key)}
                    title={`Örnek: ${v.sample}`}
                    style={{ padding: '2px 6px', fontSize: 10, fontWeight: 600, borderRadius: 4, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.25)', color: 'var(--accent-cyan)', cursor: 'pointer' }}
                  >
                    {`{${v.key}}`}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              className="form-input"
              rows={4}
              placeholder="Mesaj metnini yazın veya şablon seçin..."
              value={form.message}
              onChange={(e) => setForm(f => ({ ...f, message: e.target.value }))}
              style={{ resize: 'vertical', minHeight: 80, fontFamily: 'inherit' }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
              <small style={{ color: charCount > 612 ? 'var(--accent-red)' : 'var(--text-muted)' }}>{charCount} karakter — {smsCount} SMS/kişi</small>
              {recipients.length > 0 && <small style={{ color: 'var(--text-muted)' }}>Toplam: <strong>{totalSms}</strong> SMS</small>}
            </div>
          </div>

          {/* Önizleme */}
          {preview && (
            <div style={{ padding: 10, borderRadius: 8, background: 'rgba(14,165,233,0.06)', border: '1px dashed rgba(14,165,233,0.3)', marginBottom: 14 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent-cyan)', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Eye size={11} /> ÖNİZLEME (ilk alıcı: {recipients[0]?.name})
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-primary)', whiteSpace: 'pre-wrap' }}>{preview}</div>
            </div>
          )}

          {/* Dedup skip */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, fontSize: 12, color: 'var(--text-secondary)' }}>
            <input type="checkbox" checked={form.skipDedup} onChange={(e) => setForm(f => ({ ...f, skipDedup: e.target.checked }))} />
            24 saat kontrolünü atla (aynı şablonu tekrar gönder)
          </label>

          <button
            className="btn btn-primary"
            onClick={handleSend}
            disabled={sending || !form.message.trim() || charCount > 612 || recipients.length === 0}
            style={{ width: '100%', justifyContent: 'center' }}
          >
            <Send size={16} />
            {sending ? 'Gönderiliyor...' : `${recipients.length} Kişiye Gönder (${totalSms} SMS)`}
          </button>
        </div>
      </div>

      {/* Sağ: Alıcı Listesi */}
      <div className="card" style={{ flex: '1 1 300px', minWidth: 280 }}>
        <div style={{ padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h3 style={{ fontSize: 16, margin: 0 }}>Alıcılar</h3>
            <span style={{
              padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 700,
              background: recipients.length > 0 ? 'rgba(59,130,246,0.1)' : 'var(--bg-secondary)',
              color: recipients.length > 0 ? 'var(--accent-blue,#3b82f6)' : 'var(--text-muted)',
            }}>
              {recipientsLoading ? '...' : recipients.length} kişi
            </span>
          </div>
          {recipientsLoading ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Yükleniyor...</div>
          ) : recipients.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>Alıcı yok</div>
          ) : (
            <div style={{ maxHeight: 500, overflowY: 'auto', borderRadius: 8, border: '1px solid var(--border)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: 'var(--bg-secondary)', position: 'sticky', top: 0 }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--text-muted)', fontWeight: 600 }}>Ad</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--text-muted)', fontWeight: 600 }}>Plaka</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)', fontWeight: 600 }}>Telefon</th>
                  </tr>
                </thead>
                <tbody>
                  {recipients.map((r, i) => (
                    <tr key={r.id || i} style={{ borderTop: i > 0 ? '1px solid var(--border)' : 'none' }}>
                      <td style={{ padding: '6px 10px', fontWeight: 500 }}>{r.name}</td>
                      <td style={{ padding: '6px 10px' }}><span className="plate-badge" style={{ fontSize: 10, padding: '1px 6px' }}>{r.plateNumber}</span></td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: "'JetBrains Mono',monospace", color: 'var(--text-secondary)' }}>{r.phone}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Şablon Oluştur/Düzenle Modal */}
      {tplModal && (
        <div className="modal-overlay" onClick={() => setTplModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3>{tplModal.mode === 'create' ? 'Yeni SMS Şablonu' : 'Şablonu Düzenle'}</h3>
              <button className="modal-close" onClick={() => setTplModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Şablon Adı</label>
                <input className="form-input" value={tplForm.name} onChange={(e) => setTplForm(f => ({ ...f, name: e.target.value }))} placeholder="Örn. Kış Kampanyası" disabled={tplModal.template?.isSystem} />
              </div>
              <div className="form-group">
                <label>Açıklama <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(opsiyonel)</span></label>
                <input className="form-input" value={tplForm.description} onChange={(e) => setTplForm(f => ({ ...f, description: e.target.value }))} />
              </div>
              <div className="form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ margin: 0 }}>Mesaj</label>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {VARIABLES.map(v => (
                      <button key={v.key} type="button" onClick={() => setTplForm(f => ({ ...f, message: (f.message || '') + `{${v.key}}` }))} style={{ padding: '2px 6px', fontSize: 10, fontWeight: 600, borderRadius: 4, background: 'rgba(14,165,233,0.1)', border: '1px solid rgba(14,165,233,0.25)', color: 'var(--accent-cyan)', cursor: 'pointer' }}>
                        {`{${v.key}}`}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea className="form-input" rows={4} value={tplForm.message} onChange={(e) => setTplForm(f => ({ ...f, message: e.target.value }))} placeholder="Sayin {ad}, {plaka} plakali aracinizin aboneligi {gun} gun sonra sona erecektir." style={{ minHeight: 100, fontFamily: 'inherit' }} />
                <small style={{ color: 'var(--text-muted)' }}>{tplForm.message.length} karakter</small>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setTplModal(null)}>İptal</button>
              <button className="btn btn-primary" onClick={saveTpl}>Kaydet</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
