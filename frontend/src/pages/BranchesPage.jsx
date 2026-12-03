import { useState, useEffect } from 'react';
import { MapPin, Plus, X, Edit3, Trash2, QrCode, Download, Printer } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';

const emptyForm = { name: '', address: '', capacity: '', subscriberCapacity: '', paymentEnabled: false, invoiceEnabled: false, vatRate: 20 };

export default function BranchesPage() {
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingBranch, setEditingBranch] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [qrModal, setQrModal] = useState(null); // { branch, dataUrl, url }
  const notify = useNotification();

  const openQrModal = async (branch) => {
    try {
      const res = await api.getBranchQr(branch.id);
      setQrModal({ branch, dataUrl: res.dataUrl, url: res.url });
    } catch (err) {
      notify.error('QR kodu alınamadı: ' + err.message);
    }
  };

  const downloadQr = () => {
    if (!qrModal) return;
    const a = document.createElement('a');
    a.href = qrModal.dataUrl;
    a.download = `parknet-qr-${qrModal.branch.name.replace(/[^a-zA-Z0-9]/g, '_')}.png`;
    a.click();
  };

  const printQr = () => {
    if (!qrModal) return;
    const w = window.open('', '_blank', 'width=600,height=800');
    w.document.write(`
      <html><head><title>QR Kod — ${qrModal.branch.name}</title>
      <style>body{font-family:'Segoe UI',system-ui,sans-serif;margin:0;padding:40px;text-align:center;background:#fff}
      .card{max-width:480px;margin:0 auto;padding:40px 30px;border:2px solid #1a3a6e;border-radius:16px}
      h1{color:#1a3a6e;font-size:22px;margin:0 0 6px}
      h2{color:#4b5563;font-size:14px;font-weight:500;margin:0 0 24px}
      img{width:100%;max-width:380px;height:auto;display:block;margin:0 auto}
      .info{margin-top:20px;color:#1a2744;font-size:14px;line-height:1.6}
      .info strong{color:#1a3a6e}
      .url{margin-top:12px;font-family:monospace;font-size:11px;color:#6b7a90;word-break:break-all}
      @media print { body { padding: 0 } .card { border: none } }</style>
      </head><body><div class="card">
      <h1>${qrModal.branch.name}</h1>
      <h2>Abonelik Kayıt QR Kodu</h2>
      <img src="${qrModal.dataUrl}" alt="QR"/>
      <div class="info"><strong>QR'ı Okutarak Hızlı Abonelik</strong><br>Telefonunuzun kamerasıyla QR kodunu okutup abone başvurusu yapabilirsiniz.</div>
      <div class="url">${qrModal.url}</div>
      </div><script>window.onload=()=>setTimeout(()=>window.print(),200)</script></body></html>
    `);
    w.document.close();
  };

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
    setForm({ name: branch.name, address: branch.address || '', capacity: branch.capacity || '', subscriberCapacity: branch.subscriberCapacity || '', paymentEnabled: branch.paymentEnabled || false, invoiceEnabled: branch.invoiceEnabled || false, vatRate: branch.vatRate ?? 20 });
    setEditingBranch(branch);
    setShowModal(true);
  };

  const handleSave = async () => {
    try {
      if (editingBranch) {
        await api.updateBranch(editingBranch.id, { ...form, capacity: Number(form.capacity), subscriberCapacity: form.subscriberCapacity ? Number(form.subscriberCapacity) : null, vatRate: Number(form.vatRate) });
      } else {
        await api.createBranch({ ...form, capacity: Number(form.capacity), subscriberCapacity: form.subscriberCapacity ? Number(form.subscriberCapacity) : null, vatRate: Number(form.vatRate) });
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
        <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Tüm otopark şubelerinizi buradan yönetin</p>
        <button className="btn btn-primary" onClick={openCreateModal}><Plus size={16} /> Yeni Şube</button>
      </div>

      <div className="card">
        <div className="card-body" style={{ padding: 0 }}>
          <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Şube Adı</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Adres</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Kapasite</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Dolu</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Boş</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Doluluk</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Abone</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Kamera</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Ödeme</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Fatura</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Durum</th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 600 }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {branches.length === 0 ? (
                <tr>
                  <td colSpan={12} style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)', fontSize: 13 }}>
                    Henüz şube eklenmemiş
                  </td>
                </tr>
              ) : (
                branches.map((b) => {
                  const pct = b.occupancyRate || 0;
                  const color = pct > 85 ? 'var(--accent-red)' : pct > 60 ? 'var(--accent-yellow)' : 'var(--accent-green)';
                  const statusLabel = pct > 85 ? 'Yoğun' : pct > 60 ? 'Normal' : 'Boş';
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
                      <td style={{ padding: '12px 14px', textAlign: 'center', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 14, color: 'var(--accent-cyan)' }}>
                        {b.capacity}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 14, color: 'var(--accent-orange)' }}>
                        {b.occupied}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 14, color: 'var(--accent-green)' }}>
                        {b.available}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'center' }}>
                          <div style={{ width: 60, height: 6, borderRadius: 3, background: 'var(--border)', overflow: 'hidden' }}>
                            <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 3 }} />
                          </div>
                          <span style={{ fontSize: 12, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace", color, minWidth: 32 }}>%{pct}</span>
                        </div>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, fontSize: 14, color: 'var(--accent-purple)' }}>
                        {b.activeSubscribers || 0}{b.subscriberCapacity ? <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>/{b.subscriberCapacity}</span> : ''}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center', fontFamily: "'JetBrains Mono',monospace", fontWeight: 600, color: 'var(--accent-purple)' }}>
                        {b.cameras?.length || 0}
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <span style={{
                          padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                          color: b.paymentEnabled ? 'var(--accent-green)' : 'var(--accent-orange)',
                          background: b.paymentEnabled ? 'var(--accent-green)18' : 'var(--accent-orange)18',
                          border: `1px solid ${b.paymentEnabled ? 'var(--accent-green)' : 'var(--accent-orange)'}33`,
                        }}>
                          {b.paymentEnabled ? 'Aktif' : 'Test Modu'}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <span style={{
                          padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                          color: b.invoiceEnabled ? 'var(--accent-green)' : 'var(--text-muted)',
                          background: b.invoiceEnabled ? 'var(--accent-green)18' : 'var(--border)',
                          border: `1px solid ${b.invoiceEnabled ? 'var(--accent-green)' : 'var(--border)'}33`,
                        }}>
                          {b.invoiceEnabled ? 'Aktif' : 'Kapalı'}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <span style={{
                          padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                          color, background: `${color}18`, border: `1px solid ${color}33`,
                        }}>
                          {statusLabel}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button className="btn btn-sm btn-outline" onClick={() => openQrModal(b)} title="Abone Kayıt QR Kodu"><QrCode size={13} /></button>
                          <button className="btn btn-sm btn-outline" onClick={() => openEditModal(b)} title="Düzenle"><Edit3 size={13} /></button>
                          <button className="btn btn-sm btn-danger" onClick={() => handleDelete(b.id)} title="Sil"><Trash2 size={13} /></button>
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
                <div className="form-group">
                  <label>Abone Kapasitesi</label>
                  <input className="form-input" type="number" placeholder="Sınırsız" value={form.subscriberCapacity} onChange={(e) => setForm({ ...form, subscriberCapacity: e.target.value })} />
                  <small style={{ color: 'var(--text-muted)', marginTop: 2, display: 'block', fontSize: 11 }}>Boş bırakılırsa sınırsız</small>
                </div>
              </div>
              <div className="form-row">
                <div className="form-group" style={{ flex: 1 }}>
                  <label>Adres</label>
                  <input className="form-input" placeholder="Atatürk Cad. No:1, Erzurum" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group" style={{ flex: 1 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
                    <input
                      type="checkbox"
                      checked={form.paymentEnabled}
                      onChange={(e) => setForm({ ...form, paymentEnabled: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                    <span>Ödeme Aktif</span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                      {form.paymentEnabled ? '— Çıkışta ücret tahsil edilir' : '— Test modu: ödeme alınmadan bariyer açılır'}
                    </span>
                  </label>
                </div>
              </div>
              <div className="form-row">
                <div className="form-group" style={{ flex: 1 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
                    <input
                      type="checkbox"
                      checked={form.invoiceEnabled}
                      onChange={(e) => setForm({ ...form, invoiceEnabled: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                    <span>e-Arşiv Fatura</span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                      {form.invoiceEnabled ? '— Ödeme sonrası otomatik e-Arşiv fatura kesilir' : '— Fatura kesilmez'}
                    </span>
                  </label>
                </div>
              </div>
              {form.invoiceEnabled && (
                <div className="form-row">
                  <div className="form-group" style={{ maxWidth: 200 }}>
                    <label>KDV Oranı (%)</label>
                    <input className="form-input" type="number" min="0" max="100" value={form.vatRate} onChange={(e) => setForm({ ...form, vatRate: e.target.value })} />
                  </div>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setShowModal(false)}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>Kaydet</button>
            </div>
          </div>
        </div>
      )}

      {qrModal && (
        <div className="modal-overlay" onClick={() => setQrModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <div className="modal-header">
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <QrCode size={18} /> {qrModal.branch.name} — QR Kodu
              </h3>
              <button className="btn btn-sm btn-outline" onClick={() => setQrModal(null)}><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ textAlign: 'center' }}>
              <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: '0 0 16px' }}>
                Müşteriler QR kodunu okutup abone başvurusu yaptığında şube otomatik seçilir.
              </p>
              <div style={{ display: 'inline-block', padding: 12, background: '#fff', borderRadius: 12, border: '2px solid var(--border)' }}>
                <img src={qrModal.dataUrl} alt="QR" style={{ display: 'block', width: 280, height: 280 }} />
              </div>
              <div style={{ marginTop: 12, fontSize: 11, fontFamily: 'monospace', color: 'var(--text-muted)', wordBreak: 'break-all', padding: '6px 10px', background: 'var(--surface-2)', borderRadius: 6 }}>
                {qrModal.url}
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setQrModal(null)}>Kapat</button>
              <button className="btn btn-outline" onClick={printQr}><Printer size={14} /> Yazdır</button>
              <button className="btn btn-primary" onClick={downloadQr}><Download size={14} /> PNG İndir</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
