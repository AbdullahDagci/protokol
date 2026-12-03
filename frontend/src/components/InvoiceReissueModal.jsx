import { useState, useEffect } from 'react';
import { User, Building2, X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';

/**
 * Fatura Yeniden Düzenleme Modalı
 * - Tab 1: Şahıs (TC) → e-Arşiv
 * - Tab 2: Kurumsal (VKN) → otomatik e-Fatura / e-Arşiv tespiti
 *
 * Props:
 *   invoice: { id, invoiceNumber, totalAmount, plateNumber, ... }
 *   onClose: () => void
 *   onSuccess: () => void  (listenin yenilenmesi için)
 */
export default function InvoiceReissueModal({ invoice, onClose, onSuccess }) {
  const notify = useNotification();
  const [tab, setTab] = useState('personal'); // 'personal' | 'corporate'
  const [submitting, setSubmitting] = useState(false);

  // Şahıs form
  const [personal, setPersonal] = useState({
    name: '', tcNo: '', address: '', city: '', district: '', email: '', phone: '',
  });

  // Kurumsal form
  const [corp, setCorp] = useState({
    companyName: '', taxNo: '', taxOffice: '', address: '', email: '', phone: '',
  });

  // e-Fatura check durumu
  const [efaturaCheck, setEfaturaCheck] = useState(null); // { checking, registered, aliases, error, checkedVkn }
  const [selectedAlias, setSelectedAlias] = useState('');
  const [documentType, setDocumentType] = useState('EARSIV'); // EARSIV | EFATURA (kurumsal tab için)

  // VKN değiştiğinde debounce ile e-Fatura kontrolü
  useEffect(() => {
    if (tab !== 'corporate') return;
    const vkn = corp.taxNo.trim();
    if (vkn.length !== 10 && vkn.length !== 11) {
      setEfaturaCheck(null);
      setSelectedAlias('');
      setDocumentType('EARSIV');
      return;
    }
    if (efaturaCheck?.checkedVkn === vkn) return; // zaten kontrol edildi

    const t = setTimeout(async () => {
      setEfaturaCheck({ checking: true, checkedVkn: vkn });
      try {
        const result = await api.checkEFaturaUser(vkn);
        setEfaturaCheck({ ...result, checking: false, checkedVkn: vkn });
        if (result.registered && result.aliases?.length > 0) {
          setSelectedAlias(result.aliases[0]);
          setDocumentType('EFATURA'); // Varsayılan: e-Fatura
        } else {
          setSelectedAlias('');
          setDocumentType('EARSIV');
        }
      } catch (err) {
        setEfaturaCheck({ checking: false, registered: false, aliases: [], error: err.message, checkedVkn: vkn });
      }
    }, 600);
    return () => clearTimeout(t);
  }, [corp.taxNo, tab]);

  const handlePersonalSubmit = async () => {
    if (!personal.name.trim()) { notify.error('Ad Soyad zorunlu'); return; }
    if (!/^\d{11}$/.test(personal.tcNo)) { notify.error('TC Kimlik No 11 haneli olmalı'); return; }
    setSubmitting(true);
    try {
      await api.reissuePersonalInvoice(invoice.id, personal);
      notify.success(`Şahıs faturası kesildi: ${personal.name}`);
      onSuccess?.();
      onClose();
    } catch (err) {
      notify.error(err.message || 'Fatura kesilemedi');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCorporateSubmit = async () => {
    if (!corp.companyName.trim()) { notify.error('Firma unvanı zorunlu'); return; }
    if (corp.taxNo.length !== 10 && corp.taxNo.length !== 11) { notify.error('VKN 10 veya 11 haneli olmalı'); return; }
    if (documentType === 'EFATURA' && !selectedAlias) { notify.error('e-Fatura için PK alias seçmelisiniz'); return; }
    setSubmitting(true);
    try {
      await api.reissueCorporateInvoice(invoice.id, {
        ...corp,
        documentType,
        receiverAlias: documentType === 'EFATURA' ? selectedAlias : null,
      });
      notify.success(`${documentType === 'EFATURA' ? 'e-Fatura' : 'Kurumsal e-Arşiv'} kesildi: ${corp.companyName}`);
      onSuccess?.();
      onClose();
    } catch (err) {
      notify.error(err.message || 'Fatura kesilemedi');
    } finally {
      setSubmitting(false);
    }
  };

  if (!invoice) return null;

  return (
    <div className="modal-overlay" onClick={onClose} style={{ zIndex: 150 }}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 600, width: '92vw' }}>
        <div className="modal-header">
          <h3 style={{ margin: 0 }}>Fatura Bilgilerini Değiştir</h3>
          <button className="modal-close" onClick={onClose}><X size={18} /></button>
        </div>

        {/* Özet */}
        <div style={{ padding: 12, margin: '12px 20px 0', borderRadius: 8, background: 'rgba(14,165,233,0.08)', border: '1px solid rgba(14,165,233,0.2)', fontSize: 13 }}>
          <strong>Mevcut:</strong> {invoice.invoiceNumber} — <strong>₺{parseFloat(invoice.totalAmount).toFixed(2)}</strong>
          {invoice.plateNumber && <> — <strong>{invoice.plateNumber}</strong></>}
          <div style={{ marginTop: 4, fontSize: 11, color: 'var(--accent-orange)', fontWeight: 600 }}>
            Münferit fatura iptal edilip seçtiğiniz bilgilerle yeni fatura kesilecek.
          </div>
        </div>

        {/* Sekmeler */}
        <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', margin: '16px 0 0' }}>
          <button
            onClick={() => setTab('personal')}
            style={{
              flex: 1, padding: '10px 14px', background: tab === 'personal' ? 'rgba(14,165,233,0.12)' : 'transparent',
              border: 'none', borderBottom: tab === 'personal' ? '2px solid var(--accent-cyan)' : '2px solid transparent',
              cursor: 'pointer', fontSize: 13, fontWeight: 700, color: tab === 'personal' ? 'var(--accent-cyan)' : 'var(--text-secondary)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            }}
          >
            <User size={15} /> Şahıs (TC)
          </button>
          <button
            onClick={() => setTab('corporate')}
            style={{
              flex: 1, padding: '10px 14px', background: tab === 'corporate' ? 'rgba(168,85,247,0.12)' : 'transparent',
              border: 'none', borderBottom: tab === 'corporate' ? '2px solid #a855f7' : '2px solid transparent',
              cursor: 'pointer', fontSize: 13, fontWeight: 700, color: tab === 'corporate' ? '#a855f7' : 'var(--text-secondary)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            }}
          >
            <Building2 size={15} /> Kurumsal (VKN)
          </button>
        </div>

        <div className="modal-body" style={{ padding: 20 }}>
          {/* ---------- Şahıs Sekmesi ---------- */}
          {tab === 'personal' && (
            <>
              <div className="form-row">
                <div className="form-group" style={{ flex: 2 }}>
                  <label>Ad Soyad *</label>
                  <input className="form-input" placeholder="Ahmet Yılmaz" value={personal.name}
                    onChange={(e) => setPersonal(f => ({ ...f, name: e.target.value }))} autoFocus />
                </div>
                <div className="form-group">
                  <label>TC Kimlik No *</label>
                  <input className="form-input" placeholder="11 hane" value={personal.tcNo}
                    onChange={(e) => setPersonal(f => ({ ...f, tcNo: e.target.value.replace(/\D/g, '').slice(0, 11) }))}
                    maxLength={11} style={{ fontFamily: "'JetBrains Mono',monospace" }} />
                </div>
              </div>
              <div className="form-group">
                <label>Adres</label>
                <input className="form-input" placeholder="Ev/iş adresi" value={personal.address}
                  onChange={(e) => setPersonal(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>İl</label>
                  <input className="form-input" placeholder="Erzurum" value={personal.city}
                    onChange={(e) => setPersonal(f => ({ ...f, city: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>İlçe</label>
                  <input className="form-input" placeholder="Yakutiye" value={personal.district}
                    onChange={(e) => setPersonal(f => ({ ...f, district: e.target.value }))} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" type="email" placeholder="ad@ornek.com" value={personal.email}
                    onChange={(e) => setPersonal(f => ({ ...f, email: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" placeholder="05XX..." value={personal.phone}
                    onChange={(e) => setPersonal(f => ({ ...f, phone: e.target.value }))} />
                </div>
              </div>
            </>
          )}

          {/* ---------- Kurumsal Sekmesi ---------- */}
          {tab === 'corporate' && (
            <>
              <div className="form-row">
                <div className="form-group" style={{ flex: 2 }}>
                  <label>Firma Unvanı *</label>
                  <input className="form-input" placeholder="ABC Ltd. Şti." value={corp.companyName}
                    onChange={(e) => setCorp(f => ({ ...f, companyName: e.target.value }))} autoFocus />
                </div>
                <div className="form-group">
                  <label>VKN *</label>
                  <input className="form-input" placeholder="10 hane" value={corp.taxNo}
                    onChange={(e) => setCorp(f => ({ ...f, taxNo: e.target.value.replace(/\D/g, '').slice(0, 11) }))}
                    maxLength={11} style={{ fontFamily: "'JetBrains Mono',monospace" }} />
                </div>
              </div>

              {/* e-Fatura kontrol sonucu */}
              {efaturaCheck && (
                <div style={{
                  padding: 10, marginBottom: 12, borderRadius: 6, fontSize: 12,
                  background: efaturaCheck.checking ? 'rgba(100,116,139,0.08)'
                            : efaturaCheck.registered ? 'rgba(34,197,94,0.08)'
                            : 'rgba(234,179,8,0.08)',
                  border: `1px solid ${efaturaCheck.checking ? 'var(--border)'
                            : efaturaCheck.registered ? 'rgba(34,197,94,0.3)'
                            : 'rgba(234,179,8,0.3)'}`,
                }}>
                  {efaturaCheck.checking ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Loader2 size={14} className="spin" /> GİB e-Fatura mükellef sorgulanıyor...
                    </span>
                  ) : efaturaCheck.registered ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-green)', fontWeight: 700 }}>
                        <CheckCircle2 size={14} /> Bu VKN e-Fatura mükellefi — e-Fatura kesilebilir
                      </div>
                      {efaturaCheck.aliases?.length > 0 && (
                        <div style={{ marginTop: 8 }}>
                          <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)' }}>Alıcı PK (posta kutusu):</label>
                          <select
                            value={selectedAlias}
                            onChange={(e) => setSelectedAlias(e.target.value)}
                            className="form-input"
                            style={{ marginTop: 4, fontFamily: "'JetBrains Mono',monospace", fontSize: 11 }}
                          >
                            {efaturaCheck.aliases.map(a => <option key={a} value={a}>{a}</option>)}
                          </select>
                        </div>
                      )}
                      <div style={{ marginTop: 10, display: 'flex', gap: 14 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 12 }}>
                          <input type="radio" checked={documentType === 'EFATURA'} onChange={() => setDocumentType('EFATURA')} /> e-Fatura
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 12 }}>
                          <input type="radio" checked={documentType === 'EARSIV'} onChange={() => setDocumentType('EARSIV')} /> e-Arşiv (kurumsal)
                        </label>
                      </div>
                    </>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-orange)', fontWeight: 600 }}>
                      <AlertCircle size={14} /> Bu VKN e-Fatura mükellefi değil — e-Arşiv (kurumsal) olarak kesilecek
                      {efaturaCheck.error && <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 4 }}>({efaturaCheck.error})</span>}
                    </div>
                  )}
                </div>
              )}

              <div className="form-group">
                <label>Vergi Dairesi</label>
                <input className="form-input" placeholder="Yakutiye VD" value={corp.taxOffice}
                  onChange={(e) => setCorp(f => ({ ...f, taxOffice: e.target.value }))} />
              </div>
              <div className="form-group">
                <label>Adres</label>
                <input className="form-input" placeholder="Şirket adresi" value={corp.address}
                  onChange={(e) => setCorp(f => ({ ...f, address: e.target.value }))} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>E-posta</label>
                  <input className="form-input" type="email" placeholder="info@firma.com" value={corp.email}
                    onChange={(e) => setCorp(f => ({ ...f, email: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Telefon</label>
                  <input className="form-input" placeholder="0212..." value={corp.phone}
                    onChange={(e) => setCorp(f => ({ ...f, phone: e.target.value }))} />
                </div>
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose} disabled={submitting}>İptal</button>
          {tab === 'personal' ? (
            <button className="btn btn-primary" onClick={handlePersonalSubmit}
              disabled={submitting || !personal.name.trim() || !/^\d{11}$/.test(personal.tcNo)}>
              <User size={15} /> {submitting ? 'İşleniyor...' : 'Şahıs Faturası Kes'}
            </button>
          ) : (
            <button className="btn btn-primary" onClick={handleCorporateSubmit}
              disabled={submitting || !corp.companyName.trim() || (corp.taxNo.length !== 10 && corp.taxNo.length !== 11) || efaturaCheck?.checking}>
              <Building2 size={15} /> {submitting ? 'İşleniyor...' : documentType === 'EFATURA' ? 'e-Fatura Kes' : 'Kurumsal e-Arşiv Kes'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
