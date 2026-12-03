import { useState } from 'react';
import { Search, Send, Mail, Printer, XCircle, Building2, X, ExternalLink, Copy, Check, Eye, Download, FileText, Edit } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import DataTable from '../components/DataTable';
import InvoiceReissueModal from '../components/InvoiceReissueModal';

const STATUS_LABELS = {
  QUEUED: 'Kuyrukta', SENT: 'Gonderildi', PROCESSING: 'Isleniyor',
  SIGNED: 'Imzalandi', SUCCEEDED: 'Basarili', FAILED: 'Basarisiz', CANCELLED: 'Iptal',
};
const STATUS_CLASS = {
  SUCCEEDED: 'var(--accent-green)', FAILED: 'var(--accent-red)', CANCELLED: 'var(--text-muted)',
  QUEUED: 'var(--accent-orange)', SENT: 'var(--accent-blue)', PROCESSING: 'var(--accent-blue)', SIGNED: 'var(--accent-cyan)',
};

export default function OperatorInvoicePage() {
  const notify = useNotification();

  // Plaka arama
  const [searchPlate, setSearchPlate] = useState('');
  const [invoices, setInvoices] = useState(null);
  const [searching, setSearching] = useState(false);

  // SMS modal
  const [smsModal, setSmsModal] = useState(null);
  const [smsPhone, setSmsPhone] = useState('');
  const [smsSending, setSmsSending] = useState(false);

  // Email modal
  const [emailModal, setEmailModal] = useState(null);
  const [emailAddr, setEmailAddr] = useState('');
  const [emailSending, setEmailSending] = useState(false);

  // Fatura yeniden düzenleme modalı (şahıs/kurumsal birleşik)
  const [reissueModal, setReissueModal] = useState(null); // invoice object
  // DEPRECATED: eski kurumsal modal (yeni InvoiceReissueModal ile değiştirildi)
  const [corpModal, setCorpModal] = useState(null);
  const [corpForm, setCorpForm] = useState({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' });
  const [corpSubmitting, setCorpSubmitting] = useState(false);

  // Onizleme modal
  const [previewInvoice, setPreviewInvoice] = useState(null);

  // Link kopyalama
  const [copiedId, setCopiedId] = useState(null);

  const handleSearch = async (e) => {
    e.preventDefault();
    if (!searchPlate.trim()) return;
    setSearching(true);
    setInvoices(null);
    try {
      const result = await api.getInvoicesByPlate(searchPlate.replace(/\s/g, ''));
      setInvoices(result);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setSearching(false);
    }
  };

  const refreshSearch = () => {
    if (searchPlate.trim()) handleSearch({ preventDefault: () => {} });
  };

  // SMS gonder
  const handleSendSms = async () => {
    if (!smsPhone.trim()) { notify.error('Telefon numarasi giriniz'); return; }
    setSmsSending(true);
    try {
      await api.deliverInvoiceSms(smsModal.id, smsPhone);
      notify.success('Fatura SMS olarak gonderildi');
      setSmsModal(null);
      setSmsPhone('');
      refreshSearch();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setSmsSending(false);
    }
  };

  // Email gonder
  const handleSendEmail = async () => {
    if (!emailAddr.trim()) { notify.error('E-posta adresi giriniz'); return; }
    setEmailSending(true);
    try {
      await api.deliverInvoiceEmail(emailModal.id, emailAddr);
      notify.success('Fatura e-posta olarak gonderildi');
      setEmailModal(null);
      setEmailAddr('');
      refreshSearch();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setEmailSending(false);
    }
  };

  // Kurumsal fatura
  const handleCorporateReissue = async () => {
    if (!corpForm.companyName || !corpForm.taxNo) { notify.error('Sirket unvani ve VKN zorunludur'); return; }
    setCorpSubmitting(true);
    try {
      await api.reissueCorporateInvoice(corpModal.id, corpForm);
      notify.success('Kurumsal fatura kesildi');
      setCorpModal(null);
      setCorpForm({ companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '' });
      refreshSearch();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setCorpSubmitting(false);
    }
  };

  // Fatura linkini kopyala
  const handleCopyLink = (invoice) => {
    const url = api.getInvoiceViewUrl(invoice.id);
    navigator.clipboard.writeText(url).then(() => {
      setCopiedId(invoice.id);
      notify.success('Fatura linki kopyalandi');
      setTimeout(() => setCopiedId(null), 2000);
    });
  };

  // Fatura goruntule
  const handleViewInvoice = (invoice) => {
    const url = api.getInvoiceViewUrl(invoice.id);
    window.open(url, '_blank');
  };

  const getPlate = (row) =>
    row.payment?.vehicleLog?.plateNumber || row.payment?.subscriber?.plateNumber || '-';

  const columns = [
    { key: 'invoiceNumber', label: 'Fatura No', render: (v) => (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, fontWeight: 600 }}>{v || '-'}</span>
    )},
    { key: 'documentType', label: 'Tip', render: (v) => {
      const isEFatura = v === 'EFATURA';
      return (
        <span style={{
          padding: '2px 8px', borderRadius: 10, fontSize: 10, fontWeight: 700,
          color: isEFatura ? '#a855f7' : 'var(--accent-cyan)',
          background: isEFatura ? 'rgba(168,85,247,0.12)' : 'rgba(14,165,233,0.12)',
          border: `1px solid ${isEFatura ? 'rgba(168,85,247,0.3)' : 'rgba(14,165,233,0.3)'}`,
          whiteSpace: 'nowrap',
        }}>
          {isEFatura ? 'e-Fatura' : 'e-Arşiv'}
        </span>
      );
    }},
    { key: 'buyerName', label: 'Alici', render: (v) => v || 'Muhtelif' },
    { key: 'totalAmount', label: 'Tutar', render: (v) => (
      <span style={{ fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color: 'var(--accent-green)' }}>
        {'\u20BA'}{parseFloat(v).toLocaleString('tr-TR', { minimumFractionDigits: 2 })}
      </span>
    )},
    { key: 'status', label: 'Durum', render: (v) => (
      <span style={{
        padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700,
        color: STATUS_CLASS[v] || 'var(--text-muted)',
        background: `color-mix(in srgb, ${STATUS_CLASS[v] || 'var(--text-muted)'} 12%, transparent)`,
      }}>
        {STATUS_LABELS[v] || v}
      </span>
    )},
    { key: 'createdAt', label: 'Tarih', render: (v) => v ? new Date(v).toLocaleString('tr-TR') : '-',
      style: { fontFamily: "'JetBrains Mono',monospace", fontSize: 12 },
    },
    { key: 'delivery', label: 'Teslimat', render: (_, row) => (
      <div style={{ display: 'flex', gap: 4, fontSize: 11 }}>
        {row.smsDelivered && <span style={{ padding: '1px 6px', borderRadius: 8, background: 'rgba(16,185,129,0.1)', color: 'var(--accent-green)', fontWeight: 600 }}>SMS</span>}
        {row.emailDelivered && <span style={{ padding: '1px 6px', borderRadius: 8, background: 'rgba(14,165,233,0.1)', color: 'var(--accent-blue)', fontWeight: 600 }}>E-posta</span>}
        {!row.smsDelivered && !row.emailDelivered && <span style={{ color: 'var(--text-muted)' }}>-</span>}
      </div>
    )},
    { key: 'actions', label: '', render: (_, row) => (
      <div style={{ display: 'flex', gap: 4 }}>
        {/* İZİBİZ Portal linki varsa göster */}
        {row.pdfUrl && (
          <a href={row.pdfUrl} target="_blank" rel="noreferrer" title="İZİBİZ Portal - Fatura Goruntule"
            style={{ padding: 4, borderRadius: 6, color: 'var(--accent-green)', cursor: 'pointer', display: 'inline-flex' }}>
            <FileText size={14} />
          </a>
        )}
        {(row.status === 'SUCCEEDED' || row.status === 'SENT') && (
          <>
            <button onClick={() => setPreviewInvoice(row)} title="Fatura Onizleme"
              style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-cyan)', cursor: 'pointer' }}>
              <Eye size={14} />
            </button>
            {row.ublXml && (
              <a href={`${api.getInvoiceXmlUrl(row.id)}?token=${encodeURIComponent(api.getToken())}`} target="_blank" rel="noreferrer"
                title="XML Indir" style={{ padding: 4, borderRadius: 6, color: 'var(--text-muted)', cursor: 'pointer', display: 'inline-flex' }}>
                <Download size={14} />
              </a>
            )}
            <button onClick={() => { setSmsModal(row); setSmsPhone(row.buyerPhone || ''); }} title="SMS Gonder"
              style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-blue)', cursor: 'pointer' }}>
              <Send size={14} />
            </button>
            <button onClick={() => { setEmailModal(row); setEmailAddr(row.buyerEmail || ''); }} title="E-posta Gonder"
              style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-purple, #a855f7)', cursor: 'pointer' }}>
              <Mail size={14} />
            </button>
          </>
        )}
        {(row.status === 'SUCCEEDED' || row.status === 'QUEUED' || row.status === 'SENT') && !row.buyerTaxNo && (
          <button onClick={() => setReissueModal(row)}
            title="Fatura Bilgilerini Değiştir (Şahıs / Kurumsal)"
            style={{ padding: 4, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--accent-cyan)', cursor: 'pointer' }}>
            <Edit size={14} />
          </button>
        )}
      </div>
    )},
  ];

  return (
    <div className="fade-in">
      {/* Arama */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ padding: '20px 24px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
            <Search size={20} style={{ color: 'var(--accent-blue)' }} />
            <h3 style={{ margin: 0, fontSize: 16 }}>Fatura Sorgulama</h3>
          </div>
          <form onSubmit={handleSearch} style={{ display: 'flex', gap: 10 }}>
            <input
              className="form-input"
              placeholder="Plaka numarasi giriniz (orn: 25AAA001)"
              value={searchPlate}
              onChange={(e) => setSearchPlate(e.target.value.toUpperCase())}
              style={{ flex: 1, padding: '10px 14px', fontSize: 15, fontWeight: 600, letterSpacing: 1 }}
            />
            <button type="submit" className="btn btn-primary" disabled={searching || !searchPlate.trim()}
              style={{ padding: '10px 24px', fontSize: 14 }}>
              <Search size={16} />
              {searching ? 'Araniyor...' : 'Sorgula'}
            </button>
            {invoices && (
              <button type="button" className="btn btn-outline" onClick={() => { setInvoices(null); setSearchPlate(''); }}
                style={{ padding: '10px 16px', fontSize: 14 }}>
                Temizle
              </button>
            )}
          </form>
        </div>
      </div>

      {/* Sonuclar */}
      {invoices !== null && (
        <div className="card">
          <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Search size={15} style={{ color: 'var(--accent-blue)' }} />
              <span style={{ fontWeight: 600, fontSize: 14 }}>
                <span className="plate-badge" style={{ fontSize: 14 }}>{searchPlate}</span>
              </span>
              <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{invoices.length} fatura bulundu</span>
            </div>
          </div>
          {invoices.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
              <Search size={40} style={{ opacity: 0.3, marginBottom: 12 }} />
              <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Fatura bulunamadi</div>
              <div style={{ fontSize: 13 }}>Bu plakaya ait fatura kaydina rastlanmadi.</div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              data={invoices}
              loading={false}
              emptyMessage=""
            />
          )}
        </div>
      )}

      {/* Arama yapilmadiysa bilgi */}
      {invoices === null && !searching && (
        <div className="card" style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
          <Printer size={48} style={{ opacity: 0.2, marginBottom: 16 }} />
          <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8, color: 'var(--text-secondary)' }}>Fatura Sorgulama Ekrani</div>
          <div style={{ fontSize: 13, maxWidth: 400, margin: '0 auto', lineHeight: 1.6 }}>
            Yukaridaki alana plaka numarasini girerek o plakaya ait faturalari sorgulayabilirsiniz.
            Faturalari goruntuleyebilir, yazdirilabilir, SMS veya e-posta olarak musteriye gonderebilirsiniz.
          </div>
        </div>
      )}

      {/* Fatura Onizleme Modal */}
      {previewInvoice && (
        <div className="modal-overlay" onClick={() => setPreviewInvoice(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 900, width: '95vw', height: '90vh', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-header" style={{ flexShrink: 0 }}>
              <h3>e-Fatura — {previewInvoice.invoiceNumber}</h3>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {previewInvoice.pdfUrl && (
                  <a href={previewInvoice.pdfUrl} target="_blank" rel="noreferrer" className="btn btn-outline"
                    style={{ padding: '4px 10px', fontSize: 12, textDecoration: 'none', color: 'var(--accent-green)' }}>
                    <FileText size={13} /> İZİBİZ Portal
                  </a>
                )}
                <a href={`${api.getInvoiceXmlUrl(previewInvoice.id)}?token=${encodeURIComponent(api.getToken())}`}
                  target="_blank" rel="noreferrer" className="btn btn-outline" style={{ padding: '4px 10px', fontSize: 12, textDecoration: 'none' }}>
                  <Download size={13} /> XML
                </a>
                <button className="btn btn-outline" onClick={() => {
                  const url = previewInvoice.pdfUrl || api.getInvoicePreviewUrl(previewInvoice.id);
                  window.open(url, '_blank');
                }} style={{ padding: '4px 10px', fontSize: 12 }}>
                  <ExternalLink size={13} /> Yeni Sekme
                </button>
                <button className="btn btn-primary" onClick={() => {
                  const iframe = document.getElementById('invoice-preview-frame');
                  if (iframe) { try { iframe.contentWindow.print(); } catch(e) { window.open(previewInvoice.pdfUrl || api.getInvoicePreviewUrl(previewInvoice.id), '_blank'); } }
                }} style={{ padding: '4px 10px', fontSize: 12 }}>
                  <Printer size={13} /> Yazdir
                </button>
                <button className="modal-close" onClick={() => setPreviewInvoice(null)}><X size={18} /></button>
              </div>
            </div>
            <div style={{ flex: 1, overflow: 'hidden', background: '#fff' }}>
              <iframe
                id="invoice-preview-frame"
                src={api.getInvoicePreviewUrl(previewInvoice.id)}
                style={{ width: '100%', height: '100%', border: 'none', borderRadius: '0 0 12px 12px' }}
                title="e-Fatura Onizleme"
              />
            </div>
          </div>
        </div>
      )}

      {/* SMS Modal */}
      {smsModal && (
        <div className="modal-overlay" onClick={() => setSmsModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h3>SMS ile Fatura Gonder</h3>
              <button className="modal-close" onClick={() => setSmsModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'rgba(14,165,233,0.08)', border: '1px solid rgba(14,165,233,0.2)', marginBottom: 16, fontSize: 13 }}>
                <strong>Fatura:</strong> {smsModal.invoiceNumber}<br />
                <strong>Tutar:</strong> {'\u20BA'}{parseFloat(smsModal.totalAmount).toFixed(2)}<br />
                <strong>Plaka:</strong> {getPlate(smsModal)}
              </div>
              <div className="form-group">
                <label>Telefon Numarasi</label>
                <input className="form-input" placeholder="0532 xxx xx xx" value={smsPhone}
                  onChange={(e) => setSmsPhone(e.target.value)} />
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                SMS iceriginde fatura detaylari ve goruntuleme linki yer alacaktir.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setSmsModal(null)}>Iptal</button>
              <button className="btn btn-primary" onClick={handleSendSms} disabled={smsSending || !smsPhone.trim()}>
                <Send size={15} />
                {smsSending ? 'Gonderiliyor...' : 'SMS Gonder'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Email Modal */}
      {emailModal && (
        <div className="modal-overlay" onClick={() => setEmailModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h3>E-posta ile Fatura Gonder</h3>
              <button className="modal-close" onClick={() => setEmailModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'rgba(168,85,247,0.08)', border: '1px solid rgba(168,85,247,0.2)', marginBottom: 16, fontSize: 13 }}>
                <strong>Fatura:</strong> {emailModal.invoiceNumber}<br />
                <strong>Tutar:</strong> {'\u20BA'}{parseFloat(emailModal.totalAmount).toFixed(2)}<br />
                <strong>Plaka:</strong> {getPlate(emailModal)}
              </div>
              <div className="form-group">
                <label>E-posta Adresi</label>
                <input className="form-input" type="email" placeholder="ornek@firma.com" value={emailAddr}
                  onChange={(e) => setEmailAddr(e.target.value)} />
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                E-posta iceriginde fatura detaylari ve goruntuleme linki yer alacaktir.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setEmailModal(null)}>Iptal</button>
              <button className="btn btn-primary" onClick={handleSendEmail} disabled={emailSending || !emailAddr.trim()}
                style={{ background: 'linear-gradient(135deg,#a855f7,#6366f1)' }}>
                <Mail size={15} />
                {emailSending ? 'Gonderiliyor...' : 'E-posta Gonder'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Kurumsal Fatura Modal */}
      {corpModal && (
        <div className="modal-overlay" onClick={() => setCorpModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-header">
              <h3>Kurumsal Fatura Duzenle</h3>
              <button className="modal-close" onClick={() => setCorpModal(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div style={{ padding: 12, borderRadius: 8, background: 'rgba(14,165,233,0.08)', border: '1px solid rgba(14,165,233,0.2)', marginBottom: 16, fontSize: 13 }}>
                <strong>Mevcut Fatura:</strong> {corpModal.invoiceNumber}<br />
                <strong>Tutar:</strong> {'\u20BA'}{parseFloat(corpModal.totalAmount).toFixed(2)}<br />
                <strong>Plaka:</strong> {getPlate(corpModal)}<br />
                <div style={{ marginTop: 8, color: 'var(--accent-orange)', fontWeight: 600, fontSize: 12 }}>
                  Muhtelif fatura iptal edilip kurumsal bilgilerle yeni fatura kesilecektir.
                </div>
              </div>
              <div className="form-group">
                <label>Sirket Unvani *</label>
                <input className="form-input" placeholder="ABC Ltd. Sti." value={corpForm.companyName}
                  onChange={(e) => setCorpForm(f => ({ ...f, companyName: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Vergi Numarasi (VKN) *</label>
                  <input className="form-input" placeholder="1234567890" value={corpForm.taxNo}
                    onChange={(e) => setCorpForm(f => ({ ...f, taxNo: e.target.value }))} maxLength={11} />
                </div>
                <div className="form-group">
                  <label>Vergi Dairesi</label>
                  <input className="form-input" placeholder="Yakutiye VD" value={corpForm.taxOffice}
                    onChange={(e) => setCorpForm(f => ({ ...f, taxOffice: e.target.value }))} />
                </div>
              </div>
              <div className="form-group">
                <label>Adres</label>
                <input className="form-input" placeholder="Sirket adresi" value={corpForm.address}
                  onChange={(e) => setCorpForm(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" type="email" placeholder="info@firma.com" value={corpForm.email}
                    onChange={(e) => setCorpForm(f => ({ ...f, email: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" placeholder="0532..." value={corpForm.phone}
                    onChange={(e) => setCorpForm(f => ({ ...f, phone: e.target.value }))} />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={() => setCorpModal(null)}>Iptal</button>
              <button className="btn btn-primary" onClick={handleCorporateReissue} disabled={corpSubmitting || !corpForm.companyName || !corpForm.taxNo}>
                <Building2 size={15} />
                {corpSubmitting ? 'Isleniyor...' : 'Kurumsal Fatura Kes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Yeni birleşik Şahıs/Kurumsal reissue modalı */}
      {reissueModal && (
        <InvoiceReissueModal
          invoice={{
            ...reissueModal,
            plateNumber: getPlate(reissueModal),
          }}
          onClose={() => setReissueModal(null)}
          onSuccess={refreshSearch}
        />
      )}
    </div>
  );
}
