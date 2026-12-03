import { useState, useEffect } from 'react';
import { CheckCircle, Search, RefreshCw } from 'lucide-react';
import api from '../utils/api';
import { formatPlate } from '../utils/formatPlate';

// Light theme colors for public page (no CSS var dependency)
const C = {
  primary: '#1a3a6e',
  primaryLight: '#2563eb',
  bg: '#f7f9fc',
  border: '#d1d9e6',
  text: '#1a2744',
  textSecondary: '#4b5563',
  textMuted: '#6b7a90',
  green: '#059669',
  greenBg: 'rgba(5,150,105,0.08)',
  greenBorder: 'rgba(5,150,105,0.2)',
  red: '#dc2626',
  redBg: 'rgba(220,38,38,0.06)',
  redBorder: 'rgba(220,38,38,0.15)',
  orange: '#ea580c',
  orangeBg: 'rgba(234,88,12,0.08)',
  orangeBorder: 'rgba(234,88,12,0.2)',
  purple: '#6d28d9',
  purpleBg: 'rgba(109,40,217,0.06)',
  purpleBorder: 'rgba(109,40,217,0.15)',
};

export default function SubscriptionRegisterPage() {
  const [branches, setBranches] = useState([]);
  const [tariffs, setTariffs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(null);
  const [error, setError] = useState('');

  // Form
  const [form, setForm] = useState({
    plateNumber: '', name: '', phone: '', email: '', tcNo: '',
    branchId: '', tariffId: '', vehicleType: 'BINEK', isStaff: false,
  });

  // Durum sorgulama — QR ile gelinmişse (?sube=...) varsayılan olarak Sorgula sekmesi açık
  const _hasQrBranch = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('sube');
  const [queryMode, setQueryMode] = useState(!!_hasQrBranch);
  const [queryPlate, setQueryPlate] = useState('');
  const [queryResult, setQueryResult] = useState(null);
  const [queryError, setQueryError] = useState('');
  const [querying, setQuerying] = useState(false);

  // Ödeme
  const [paymentLoading, setPaymentLoading] = useState(false);

  // Yenileme
  const [renewLoading, setRenewLoading] = useState(false);
  const [renewSuccess, setRenewSuccess] = useState(null);
  const [renewTariffId, setRenewTariffId] = useState('');

  // Sözleşme onay
  const [acceptedDocs, setAcceptedDocs] = useState({});
  const [renewAcceptedDocs, setRenewAcceptedDocs] = useState({});
  const [agreementModal, setAgreementModal] = useState(null);
  const [showCheckout, setShowCheckout] = useState(false);
  const [checkoutType, setCheckoutType] = useState(null);

  // Fatura bilgileri
  const [billing, setBilling] = useState({
    type: 'BIREYSEL', // BIREYSEL | KURUMSAL
    address: '', city: 'Erzurum', district: '',
    companyName: '', taxNo: '', taxOffice: '',
  });

  const requiredDoc = { label: 'Mesafeli Satış Sözleşmesi', url: '/mesafeli-satis-sozlesmesi.html' };
  const infoDocs = [
    { label: 'İptal ve İade Şartları', url: '/iptal-ve-iade.html' },
    { label: 'Gizlilik ve Güvenlik Politikası', url: '/gizlilik-ve-guvenlik-politikasi.html' },
  ];
  const allAccepted = !!acceptedDocs[requiredDoc.url];
  const allRenewAccepted = !!renewAcceptedDocs[requiredDoc.url];


  // Bu sayfa uzun form içerdiğinden global overflow:hidden'ı geçersiz kıl
  useEffect(() => {
    const root = document.getElementById('root');
    document.documentElement.style.overflow = 'auto';
    document.body.style.overflow = 'auto';
    if (root) root.style.overflow = 'auto';
    return () => {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      if (root) root.style.overflow = '';
    };
  }, []);

  // QR'dan gelen şube parametresi (?sube=<branchId>)
  const qrBranchId = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('sube') || ''
    : '';

  useEffect(() => {
    async function load() {
      try {
        const [br, tr] = await Promise.all([api.getPublicBranches(), api.getPublicTariffs()]);
        setBranches(br);
        setTariffs(tr);
        // QR'dan gelen şubeyi otomatik seç
        if (qrBranchId && br.some(b => b.id === qrBranchId)) {
          setForm(prev => ({ ...prev, branchId: qrBranchId }));
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  // Ödeme başarısız sonrası "Tekrar Dene" — ?retry=<plaka> ile gelip otomatik sorgula ve checkout aç
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const retryPlate = params.get('retry');
    if (!retryPlate || loading) return;
    const plate = retryPlate.replace(/\s/g, '');
    setQueryMode(true);
    setQueryPlate(plate);
    (async () => {
      setQuerying(true);
      setQueryError('');
      try {
        const result = await api.checkSubscriptionStatus(plate);
        setQueryResult(result);
        if (result.canPay) {
          setCheckoutType('pay');
          setShowCheckout(true);
        } else if (result.canRenew) {
          setCheckoutType('renew');
          setShowCheckout(true);
        }
      } catch (err) {
        setQueryError(err.message);
      } finally {
        setQuerying(false);
        // URL'yi temizle ki yenilemede tekrar tetiklemesin
        window.history.replaceState({}, '', '/abone-kayit');
      }
    })();
  }, [loading]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const result = await api.registerSubscription({
        ...form,
        plateNumber: form.plateNumber.replace(/\s/g, ''),
      });
      setSuccess(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuery = async (e) => {
    e.preventDefault();
    setQueryError('');
    setQueryResult(null);
    setRenewSuccess(null);
    setQuerying(true);
    try {
      const result = await api.checkSubscriptionStatus(queryPlate.replace(/\s/g, ''));
      setQueryResult(result);
    } catch (err) {
      setQueryError(err.message);
    } finally {
      setQuerying(false);
    }
  };

  // Banka sayfasına form POST ile yönlendir (3D Pay Hosting)
  const redirectToBank = (gatewayUrl, formParams) => {
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = gatewayUrl;
    Object.entries(formParams).forEach(([key, value]) => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = key;
      input.value = value || '';
      form.appendChild(input);
    });
    document.body.appendChild(form);
    form.submit();
  };

  const handleInitPayment = async (subscriberId) => {
    setPaymentLoading(true);
    try {
      const id = subscriberId || queryResult.id;
      const result = await api.initiateSubscriptionPayment(id, billing);
      // Banka sayfasına yönlendir
      redirectToBank(result.gatewayUrl, result.formParams);
    } catch (err) {
      setQueryError(err.message);
      setPaymentLoading(false);
    }
  };

  const handleRenew = async () => {
    setRenewLoading(true);
    setQueryError('');
    setRenewSuccess(null);
    let renewalId = null;
    try {
      // 1. Yenileme kaydı oluştur (APPROVED)
      const result = await api.renewSubscription(queryResult.id, renewTariffId || undefined);
      renewalId = result.id;
      setRenewSuccess(result);
      // 2. Direkt banka sayfasına yönlendir
      const payment = await api.initiateSubscriptionPayment(result.id, billing);
      redirectToBank(payment.gatewayUrl, payment.formParams);
    } catch (err) {
      // Ödeme başlatılamazsa oluşturulan kaydı geri al
      if (renewalId) {
        try { await api.cancelRenewal(renewalId); } catch (_) {}
        setRenewSuccess(null);
      }
      setQueryError(err.message);
      setRenewLoading(false);
    }
  };

  const renewSelectedTariff = tariffs.find(t => t.id === renewTariffId);
  const renewPrice = (() => {
    const t = renewSelectedTariff || (queryResult && { price: queryResult.tariffBasePrice || queryResult.tariffPrice });
    if (!t) return 0;
    const base = Number(t.price);
    return queryResult?.isStaff ? base * 0.75 : base;
  })();

  const selectedBranch = branches.find(b => b.id === form.branchId);
  const selectedTariff = tariffs.find(t => t.id === form.tariffId);

  if (loading) {
    return (
      <div className="login-page">
        <div className="login-card fade-in" style={{ textAlign: 'center', padding: 40, color: C.textMuted }}>
          Yükleniyor...
        </div>
      </div>
    );
  }

  // ========== CHECKOUT TAM SAYFA ==========
  if (showCheckout && queryResult) {
    const isRenew = checkoutType === 'renew';
    const isResumePending = checkoutType === 'renew-pending';
    const price = (isRenew || isResumePending) ? (queryResult.pendingRenewal?.amount ?? renewPrice) : Number(queryResult.tariffPrice);
    const tariffName = queryResult.tariffName;
    const accepted = (isRenew || isResumePending) ? allRenewAccepted : allAccepted;
    const setAccepted = (isRenew || isResumePending)
      ? (v) => setRenewAcceptedDocs(v ? { [requiredDoc.url]: true } : {})
      : (v) => setAcceptedDocs(v ? { [requiredDoc.url]: true } : {});
    const billingValid = billing.address.trim() && billing.city.trim() && billing.district.trim()
      && (billing.type === 'BIREYSEL' || (billing.companyName.trim() && billing.taxNo.trim() && billing.taxOffice.trim()));
    const canPay = accepted && billingValid;
    const loading = isRenew ? renewLoading : paymentLoading;
    const handleResumePending = async () => {
      setPaymentLoading(true);
      try {
        const payment = await api.initiateSubscriptionPayment(queryResult.pendingRenewal.id, billing);
        redirectToBank(payment.gatewayUrl, payment.formParams);
      } catch (err) {
        setQueryError(err.message);
        setPaymentLoading(false);
      }
    };
    const onPay = isResumePending ? handleResumePending : (isRenew ? handleRenew : () => handleInitPayment());

    return (
      <div style={{ minHeight: '100vh', background: '#f1f3f6', fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif' }}>
        {/* Header */}
        <div style={{ background: '#fff', borderBottom: '1px solid #e0e0e0', padding: '12px 0' }}>
          <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <img src="/ebb-logo.png" alt="EBB" style={{ height: 36, objectFit: 'contain' }} />
              <span style={{ fontSize: 16, fontWeight: 700, color: C.primary }}>ParkNet</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
              <span style={{ fontSize: 13, color: '#22c55e', fontWeight: 600 }}>GÜVENLİ ÖDEME</span>
            </div>
          </div>
        </div>

        {/* İçerik */}
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 20px', display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>

          {/* Sol Kolon — Fatura + Sözleşmeler */}
          <div style={{ flex: '1 1 600px', minWidth: 0 }}>

            {/* Fatura Bilgileri */}
            <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e0e0e0', overflow: 'hidden', marginBottom: 16 }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #e0e0e0' }}>
                <h2 style={{ fontSize: 16, fontWeight: 700, color: C.text, margin: 0 }}>Fatura Bilgileri</h2>
              </div>
              <div style={{ padding: 20 }}>
                {/* Bireysel / Kurumsal seçimi */}
                <div style={{ display: 'flex', gap: 0, marginBottom: 20, border: `1px solid ${C.border}`, borderRadius: 8, overflow: 'hidden' }}>
                  {['BIREYSEL', 'KURUMSAL'].map(t => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setBilling(b => ({ ...b, type: t }))}
                      style={{
                        flex: 1, padding: '10px 0', border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                        background: billing.type === t ? C.primary : '#fff',
                        color: billing.type === t ? '#fff' : C.textSecondary,
                      }}
                    >
                      {t === 'BIREYSEL' ? 'Bireysel' : 'Kurumsal'}
                    </button>
                  ))}
                </div>

                {/* Kurumsal alanlar */}
                {billing.type === 'KURUMSAL' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4, display: 'block' }}>Firma Adı *</label>
                      <input
                        value={billing.companyName}
                        onChange={e => setBilling(b => ({ ...b, companyName: e.target.value }))}
                        placeholder="Firma adı"
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 6, border: `1px solid ${C.border}`, fontSize: 13, boxSizing: 'border-box' }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 12 }}>
                      <div style={{ flex: 1 }}>
                        <label style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4, display: 'block' }}>Vergi Dairesi *</label>
                        <input
                          value={billing.taxOffice}
                          onChange={e => setBilling(b => ({ ...b, taxOffice: e.target.value }))}
                          placeholder="Vergi dairesi"
                          style={{ width: '100%', padding: '10px 12px', borderRadius: 6, border: `1px solid ${C.border}`, fontSize: 13, boxSizing: 'border-box' }}
                        />
                      </div>
                      <div style={{ flex: 1 }}>
                        <label style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4, display: 'block' }}>Vergi No *</label>
                        <input
                          value={billing.taxNo}
                          onChange={e => setBilling(b => ({ ...b, taxNo: e.target.value }))}
                          placeholder="Vergi numarası"
                          maxLength={11}
                          style={{ width: '100%', padding: '10px 12px', borderRadius: 6, border: `1px solid ${C.border}`, fontSize: 13, boxSizing: 'border-box' }}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Ortak adres alanları */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', gap: 12 }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4, display: 'block' }}>İl *</label>
                      <input
                        value={billing.city}
                        onChange={e => setBilling(b => ({ ...b, city: e.target.value }))}
                        placeholder="İl"
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 6, border: `1px solid ${C.border}`, fontSize: 13, boxSizing: 'border-box' }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4, display: 'block' }}>İlçe *</label>
                      <input
                        value={billing.district}
                        onChange={e => setBilling(b => ({ ...b, district: e.target.value }))}
                        placeholder="İlçe"
                        style={{ width: '100%', padding: '10px 12px', borderRadius: 6, border: `1px solid ${C.border}`, fontSize: 13, boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4, display: 'block' }}>Adres *</label>
                    <textarea
                      value={billing.address}
                      onChange={e => setBilling(b => ({ ...b, address: e.target.value }))}
                      placeholder="Mahalle, sokak, bina no, daire no"
                      rows={2}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: 6, border: `1px solid ${C.border}`, fontSize: 13, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Sözleşmeler */}
            <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e0e0e0', overflow: 'hidden' }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #e0e0e0' }}>
                <h2 style={{ fontSize: 16, fontWeight: 700, color: C.text, margin: 0 }}>Sözleşmeler ve Formlar</h2>
              </div>
              <div style={{ padding: 20 }}>
                {[
                  { title: 'Mesafeli Satış Sözleşmesi', url: '/mesafeli-satis-sozlesmesi.html' },
                  { title: 'İptal ve İade Şartları', url: '/iptal-ve-iade.html' },
                  { title: 'Gizlilik ve Güvenlik Politikası', url: '/gizlilik-ve-guvenlik-politikasi.html' },
                ].map((doc, i) => (
                  <div key={doc.url} style={{ marginBottom: i < 2 ? 20 : 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 8 }}>{doc.title}</div>
                    <div style={{ border: '1px solid #e8e8e8', borderRadius: 6, background: '#fafafa', overflow: 'hidden' }}>
                      <iframe src={doc.url} title={doc.title} style={{ width: '100%', height: 220, border: 'none', display: 'block' }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Geri butonu */}
            <button
              onClick={() => { setShowCheckout(false); setCheckoutType(null); }}
              style={{ marginTop: 16, background: 'none', border: 'none', color: C.textMuted, fontSize: 13, cursor: 'pointer', padding: 0 }}
            >
              ← Geri Dön
            </button>
          </div>

          {/* Sağ Kolon — Ödeme Özeti (sticky) */}
          <div style={{ flex: '0 0 340px', position: 'sticky', top: 24 }}>
            <div style={{ background: '#fff', borderRadius: 8, border: '1px solid #e0e0e0', overflow: 'hidden' }}>
              <div style={{ padding: '16px 20px', borderBottom: '1px solid #e0e0e0' }}>
                <h2 style={{ fontSize: 16, fontWeight: 700, color: C.text, margin: 0 }}>Ödeme Özeti</h2>
              </div>
              <div style={{ padding: 20 }}>
                {/* Abone Bilgileri */}
                <div style={{ marginBottom: 16, fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: C.textMuted }}>Plaka</span>
                    <span style={{ color: C.text, fontWeight: 600 }}>{queryResult.plateNumber}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: C.textMuted }}>Otopark</span>
                    <span style={{ color: C.text }}>{queryResult.branchName}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: C.textMuted }}>Tarife</span>
                    <span style={{ color: C.text }}>{tariffName}</span>
                  </div>
                </div>

                <div style={{ borderTop: '1px solid #e0e0e0', paddingTop: 12, marginBottom: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                    <span style={{ color: C.textMuted }}>Abonelik Ücreti</span>
                    <span style={{ color: C.text }}>₺{price.toFixed(0)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 18, fontWeight: 700, paddingTop: 10, borderTop: '1px solid #e0e0e0' }}>
                    <span style={{ color: C.text }}>Toplam</span>
                    <span style={{ color: '#ea580c' }}>₺{price.toFixed(0)}</span>
                  </div>
                </div>

                {/* Ödeme Yap butonu */}
                <button
                  onClick={onPay}
                  disabled={!canPay || loading}
                  style={{
                    width: '100%', padding: '14px 0', borderRadius: 8, border: 'none',
                    background: canPay ? C.primary : '#94a3b8', color: '#fff', fontSize: 15, fontWeight: 700,
                    cursor: !canPay || loading ? 'not-allowed' : 'pointer',
                    opacity: !canPay || loading ? 0.6 : 1,
                    marginBottom: 12,
                  }}
                >
                  {loading ? 'Ödeme formu hazırlanıyor...' : 'Ödeme Yap'}
                </button>

                {/* Onay checkbox */}
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 12, color: C.textSecondary, lineHeight: 1.5 }}>
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                    style={{ marginTop: 2, width: 16, height: 16, cursor: 'pointer', flexShrink: 0 }}
                  />
                  <span>
                    <a href="/mesafeli-satis-sozlesmesi.html" target="_blank" rel="noopener" style={{ color: C.primary, textDecoration: 'underline' }}>Mesafeli Satış Sözleşmesi</a>'ni okudum ve kabul ediyorum.
                  </span>
                </label>
              </div>
            </div>

            {/* Güvenli Alışveriş */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, color: C.textMuted }}>Güvenli Alışveriş</span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <svg width="30" height="18" viewBox="0 0 26 16"><circle cx="9" cy="8" r="7.5" fill="#EB001B" opacity="0.9"/><circle cx="17" cy="8" r="7.5" fill="#F79E1B" opacity="0.9"/><path d="M13 2.5a7.5 7.5 0 0 1 0 11" fill="#FF5F00"/></svg>
                <svg width="34" height="18" viewBox="0 0 30 16"><rect width="30" height="16" rx="2" fill="#1A1F71"/><text x="15" y="11" textAnchor="middle" fill="#fff" fontSize="9" fontWeight="bold" fontFamily="Arial">VISA</text></svg>
                <svg width="34" height="18" viewBox="0 0 30 16"><rect width="30" height="16" rx="2" fill="#0055A5"/><text x="15" y="11" textAnchor="middle" fill="#fff" fontSize="7" fontWeight="bold" fontFamily="Arial">TROY</text></svg>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="login-page" style={{ minHeight: '100vh', height: 'auto', alignItems: 'flex-start', padding: '40px 0', overflow: 'auto' }}>
      <div className="login-card fade-in" style={{ maxWidth: 520, width: '100%' }}>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <img src="/ebb-logo.png" alt="EBB" style={{ width: 100, height: 100, objectFit: 'contain', marginBottom: 8 }} />
          <h1 style={{ fontSize: 20, marginBottom: 4, color: C.text }}>ParkNet Abone Kayıt</h1>
          <p style={{ fontSize: 13, color: C.textMuted, marginBottom: 0 }}>Erzurum Büyükşehir Belediyesi Otopark Abonelik Sistemi</p>
        </div>

        {/* Tab: Kayıt / Sorgulama */}
        <div style={{ display: 'flex', gap: 0, marginBottom: 20, borderRadius: 8, overflow: 'hidden', border: `1px solid ${C.border}` }}>
          <button
            onClick={() => { setQueryMode(false); setSuccess(null); }}
            style={{
              flex: 1, padding: '10px 0', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600,
              background: !queryMode ? C.primary : 'transparent',
              color: !queryMode ? '#fff' : C.textSecondary,
            }}
          >
            Yeni Başvuru
          </button>
          <button
            onClick={() => setQueryMode(true)}
            style={{
              flex: 1, padding: '10px 0', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600,
              background: queryMode ? C.primary : 'transparent',
              color: queryMode ? '#fff' : C.textSecondary,
            }}
          >
            Başvuru Sorgula
          </button>
        </div>

        {/* Sorgulama modu */}
        {queryMode && (
          <div>
            <form onSubmit={handleQuery}>
              <div className="form-group">
                <label>Plaka Numarası</label>
                <input
                  className="form-input"
                  placeholder="25 ABC 1234"
                  value={queryPlate}
                  onChange={(e) => setQueryPlate(formatPlate(e.target.value))}
                  maxLength={12}
                  required
                />
              </div>
              <button className="btn btn-primary" type="submit" disabled={querying} style={{ width: '100%', justifyContent: 'center' }}>
                <Search size={16} />
                {querying ? 'Sorgulanıyor...' : 'Sorgula'}
              </button>
            </form>

            {queryError && (
              <div style={{ marginTop: 16, padding: 12, borderRadius: 8, background: C.redBg, border: `1px solid ${C.redBorder}`, color: C.red, fontSize: 13 }}>
                {queryError}
              </div>
            )}

            {queryResult && (
              <div style={{ marginTop: 16, padding: 16, borderRadius: 8, background: C.bg, border: `1px solid ${C.border}` }}>
                <div style={{ display: 'grid', gap: 8, fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Plaka:</span>
                    <span style={{ fontWeight: 700, color: C.text }}>{queryResult.plateNumber}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Ad Soyad:</span>
                    <span style={{ color: C.text }}>{queryResult.name}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Otopark:</span>
                    <span style={{ color: C.text }}>{queryResult.branchName}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Tarife:</span>
                    <span style={{ color: C.text }}>{queryResult.tariffName}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Tutar:</span>
                    {queryResult.isStaff ? (
                      <span>
                        <span style={{ textDecoration: 'line-through', color: C.textMuted, marginRight: 6 }}>₺{Number(queryResult.tariffBasePrice).toFixed(0)}</span>
                        <span style={{ color: C.green, fontWeight: 700 }}>₺{Number(queryResult.tariffPrice).toFixed(0)}</span>
                        <span style={{ fontSize: 11, color: C.green, marginLeft: 4 }}>(%25 personel indirimi)</span>
                      </span>
                    ) : (
                      <span style={{ fontWeight: 700, color: C.text }}>₺{Number(queryResult.tariffPrice).toFixed(0)}</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Durum:</span>
                    <span style={{
                      padding: '2px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                      color: queryResult.status === 'ACTIVE' ? C.green : queryResult.status === 'APPROVED' ? '#2563eb' : queryResult.status === 'EXPIRED' ? C.red : C.orange,
                      background: queryResult.status === 'ACTIVE' ? C.greenBg : queryResult.status === 'APPROVED' ? 'rgba(37,99,235,0.08)' : queryResult.status === 'EXPIRED' ? C.redBg : C.orangeBg,
                    }}>
                      {queryResult.statusLabel}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: C.textMuted }}>Başvuru Tarihi:</span>
                    <span style={{ color: C.text }}>{new Date(queryResult.createdAt).toLocaleDateString('tr-TR')}</span>
                  </div>
                  {queryResult.activatedAt && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: C.textMuted }}>Aktivasyon:</span>
                      <span style={{ color: C.text }}>{new Date(queryResult.activatedAt).toLocaleDateString('tr-TR')}</span>
                    </div>
                  )}
                </div>

                {/* Ödeme butonu — sadece APPROVED durumunda */}
                {queryResult.canPay && (
                  <div style={{ marginTop: 16 }}>
                    <div style={{ padding: 12, borderRadius: 8, background: 'rgba(37,99,235,0.07)', border: '1px solid rgba(37,99,235,0.2)', fontSize: 13, color: '#1e40af', marginBottom: 12 }}>
                      Başvurunuz onaylandı. Aboneliğinizi aktifleştirmek için aşağıdan online ödeme yapabilirsiniz.
                    </div>
                    <button
                      onClick={() => { setCheckoutType('pay'); setShowCheckout(true); }}
                      style={{
                        width: '100%', padding: '14px 0', borderRadius: 8, border: 'none',
                        background: C.primary, color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer',
                      }}
                    >
                      Ödemeye Geç — ₺{Number(queryResult.tariffPrice).toFixed(0)}
                    </button>
                  </div>
                )}

                {queryResult.pendingRenewal && !renewSuccess && (
                  <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.3)' }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#a16207', marginBottom: 4 }}>⏳ Bekleyen ödemeniz var</div>
                    <div style={{ fontSize: 12, color: C.textMuted, marginBottom: 10 }}>
                      ₺{queryResult.pendingRenewal.amount} — {new Date(queryResult.pendingRenewal.createdAt).toLocaleString('tr-TR', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}
                      'de başlatıldı. Banka sayfası açılmadıysa "Devam Et"e basın.
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        onClick={() => { setCheckoutType('renew-pending'); setShowCheckout(true); }}
                        style={{
                          flex: 1, padding: '12px 0', borderRadius: 8, border: 'none',
                          background: '#d97706', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer',
                        }}
                      >Ödemeye Devam Et — ₺{queryResult.pendingRenewal.amount}</button>
                      <button
                        onClick={async () => {
                          if (!confirm('Bekleyen ödeme iptal edilip yeni yenileme başlatılacak. Emin misiniz?')) return;
                          try { await api.cancelRenewal(queryResult.pendingRenewal.id); } catch (_) {}
                          // Status'u yeniden çek
                          const fresh = await api.getSubscriptionStatus(queryResult.plateNumber).catch(() => null);
                          if (fresh) setQueryResult(fresh);
                        }}
                        style={{
                          padding: '12px 16px', borderRadius: 8, border: '1px solid rgba(220,38,38,0.3)',
                          background: 'transparent', color: '#dc2626', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                        }}
                      >İptal Et</button>
                    </div>
                  </div>
                )}

                {(queryResult.status === 'ACTIVE' || queryResult.status === 'EXPIRED') && !renewSuccess && !queryResult.pendingRenewal && (
                  <div style={{ marginTop: 12 }}>
                    {queryResult.status === 'ACTIVE' && (
                      <div style={{ padding: 12, borderRadius: 8, background: C.greenBg, border: `1px solid ${C.greenBorder}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <CheckCircle size={16} color={C.green} />
                          <span style={{ fontSize: 13, color: C.green, fontWeight: 600 }}>Aboneliğiniz aktif</span>
                        </div>
                        <span style={{ fontSize: 12, color: C.textMuted }}>
                          Bitiş: {new Date(queryResult.endDate).toLocaleDateString('tr-TR')}
                        </span>
                      </div>
                    )}
                    {queryResult.status === 'EXPIRED' && (
                      <div style={{ padding: 12, borderRadius: 8, background: C.redBg, border: `1px solid ${C.redBorder}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 13, color: C.red, fontWeight: 600 }}>Aboneliğinizin süresi dolmuş</span>
                        <span style={{ fontSize: 12, color: C.textMuted }}>
                          {new Date(queryResult.endDate).toLocaleDateString('tr-TR')}
                        </span>
                      </div>
                    )}
                    {queryResult.canRenew && (
                      <div style={{ marginTop: 10 }}>
                        <div className="form-group" style={{ marginBottom: 8 }}>
                          <label style={{ fontSize: 12, color: C.textMuted, marginBottom: 4, display: 'block' }}>Tarife</label>
                          <select
                            className="form-select"
                            value={renewTariffId}
                            onChange={(e) => setRenewTariffId(e.target.value)}
                            style={{ fontSize: 13 }}
                          >
                            <option value="">Mevcut tarife ({queryResult.tariffName})</option>
                            {tariffs
                              .filter(t => t.id !== queryResult.tariffId && (!t.vehicleType || t.vehicleType === (queryResult.vehicleType || 'BINEK')))
                              .map(t => (
                                <option key={t.id} value={t.id}>{t.name} — ₺{t.price}</option>
                              ))}
                          </select>
                          {queryResult.isStaff && (
                            <small style={{ color: C.green, marginTop: 4, display: 'block', fontWeight: 600 }}>
                              Personel indirimi ile: ₺{renewPrice.toFixed(0)}
                            </small>
                          )}
                        </div>
                        <button
                          onClick={() => { setCheckoutType('renew'); setShowCheckout(true); }}
                          style={{
                            width: '100%', padding: '14px 0', borderRadius: 8, border: 'none',
                            background: C.primary, color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                          }}
                        >
                          <RefreshCw size={16} />
                          {queryResult.status === 'EXPIRED' ? 'Aboneliğimi Yenile' : 'Aboneliğimi Uzat'} — ₺{renewPrice.toFixed(0)}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {renewSuccess && !renewLoading && (
                  <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: 'rgba(37,99,235,0.07)', border: '1px solid rgba(37,99,235,0.2)', fontSize: 13, color: '#1e40af' }}>
                    Banka ödeme sayfasına yönlendiriliyorsunuz...
                  </div>
                )}
              </div>
            )}

          </div>
        )}

        {/* Kayıt formu */}
        {!queryMode && !success && (
          <form onSubmit={handleSubmit}>
            {error && (
              <div style={{ marginBottom: 16, padding: 12, borderRadius: 8, background: C.redBg, border: `1px solid ${C.redBorder}`, color: C.red, fontSize: 13 }}>
                {error}
              </div>
            )}

            <div className="form-group">
              <label>Otopark {qrBranchId && selectedBranch ? '(QR ile seçildi)' : 'Seçin'}</label>
              <select
                className="form-select"
                value={form.branchId}
                onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                required
                disabled={!!(qrBranchId && selectedBranch)}
                style={qrBranchId && selectedBranch ? { background: C.greenBg, borderColor: C.greenBorder, color: C.text, cursor: 'not-allowed', fontWeight: 600 } : undefined}
              >
                <option value="">Otopark seçin...</option>
                {branches.map(b => (
                  <option key={b.id} value={b.id} disabled={b.isFull}>
                    {b.name} {b.subscriberCapacity ? `(${b.available} kontenjan)` : ''} {b.isFull ? '— DOLU' : ''}
                  </option>
                ))}
              </select>
              {selectedBranch && selectedBranch.subscriberCapacity && (
                <small style={{ color: selectedBranch.isFull ? C.red : C.textMuted, marginTop: 4, display: 'block' }}>
                  Kapasite: {selectedBranch.currentSubscribers}/{selectedBranch.subscriberCapacity}
                </small>
              )}
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>Plaka</label>
                <input className="form-input" placeholder="25 ABC 1234" value={form.plateNumber} onChange={(e) => setForm({ ...form, plateNumber: formatPlate(e.target.value) })} maxLength={12} required />
              </div>
              <div className="form-group">
                <label>Araç Tipi</label>
                <select className="form-select" value={form.vehicleType} onChange={(e) => setForm({ ...form, vehicleType: e.target.value, tariffId: '' })}>
                  <option value="BINEK">Binek</option>
                  <option value="BUYUK">Büyük Araç</option>
                </select>
              </div>
            </div>

            <div className="form-group">
              <label>Tarife</label>
              <select className="form-select" value={form.tariffId} onChange={(e) => setForm({ ...form, tariffId: e.target.value })} required>
                <option value="">Tarife seçin...</option>
                {tariffs
                  .filter(t => !t.vehicleType || t.vehicleType === form.vehicleType)
                  .map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name} — ₺{t.price}
                  </option>
                ))}
              </select>
              {form.isStaff && selectedTariff && (
                <small style={{ color: C.green, marginTop: 4, display: 'block', fontWeight: 600 }}>
                  Personel indirimi ile: ₺{(Number(selectedTariff.price) * 0.75).toFixed(0)}
                </small>
              )}
            </div>

            <div className="form-group">
              <label>Ad Soyad</label>
              <input className="form-input" placeholder="Ahmet Yılmaz" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </div>

            <div className="form-row">
              <div className="form-group">
                <label>Telefon</label>
                <input className="form-input" placeholder="0532 111 2233" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required />
              </div>
              <div className="form-group">
                <label>TC Kimlik No</label>
                <input className="form-input" placeholder="12345678901" value={form.tcNo} onChange={(e) => setForm({ ...form, tcNo: e.target.value })} maxLength={11} />
              </div>
            </div>

            <div className="form-group">
              <label>E-posta <span style={{ color: C.textMuted, fontWeight: 400 }}>(opsiyonel)</span></label>
              <input className="form-input" type="email" placeholder="ahmet@email.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </div>

            <div style={{ padding: 12, borderRadius: 8, background: C.purpleBg, border: `1px solid ${C.purpleBorder}`, marginBottom: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={form.isStaff}
                  onChange={(e) => setForm({ ...form, isStaff: e.target.checked })}
                  style={{ width: 18, height: 18, cursor: 'pointer' }}
                />
                <div>
                  <span style={{ fontWeight: 600, color: C.text }}>Belediye Personeliyim</span>
                  <div style={{ fontSize: 11, color: C.textMuted, marginTop: 2 }}>Personel indirimi (%25) uygulanır. Aktivasyon sırasında operatör tarafından doğrulanacaktır.</div>
                </div>
              </label>
            </div>

            <button className="btn btn-primary" type="submit" disabled={submitting || (selectedBranch && selectedBranch.isFull)} style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}>
              {submitting ? 'Gönderiliyor...' : 'Başvuru Yap'}
            </button>
          </form>
        )}

        {/* Başarı ekranı */}
        {!queryMode && success && (
          <div style={{ textAlign: 'center', padding: '20px 0' }}>
            <CheckCircle size={48} style={{ color: C.green, marginBottom: 16 }} />
            <h3 style={{ fontSize: 16, marginBottom: 8, color: C.text }}>Başvurunuz Alındı</h3>
            <p style={{ fontSize: 13, color: C.textSecondary, lineHeight: 1.6, marginBottom: 16 }}>
              <strong>{success.plateNumber}</strong> plakalı aracınız için abonelik başvurunuz kaydedilmiştir.
            </p>
            <div style={{ padding: 16, borderRadius: 8, background: C.greenBg, border: `1px solid ${C.greenBorder}`, fontSize: 13, color: C.text, lineHeight: 1.6 }}>
              Başvurunuz onaylandığında tarafınıza SMS iletilecektir. SMS ile iletilen linkten ödemenizi yapıp aboneliğinizi başlatabilirsiniz.
            </div>
            <button
              className="btn btn-outline"
              onClick={() => { setSuccess(null); setForm({ plateNumber: '', name: '', phone: '', email: '', tcNo: '', branchId: '', tariffId: '', vehicleType: 'BINEK', isStaff: false }); }}
              style={{ marginTop: 16 }}
            >
              Yeni Başvuru
            </button>
          </div>
        )}

        <div style={{ textAlign: 'center', marginTop: 20, paddingTop: 16, borderTop: `1px solid ${C.border}`, fontSize: 12, color: C.textMuted, display: 'flex', justifyContent: 'center', gap: 16, flexWrap: 'wrap' }}>
          <span style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setAgreementModal({ url: '/mesafeli-satis-sozlesmesi.html', title: 'Mesafeli Satış Sözleşmesi', target: null })}>Mesafeli Satış Sözleşmesi</span>
          <span style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setAgreementModal({ url: '/iptal-ve-iade.html', title: 'İptal ve İade Şartları', target: null })}>İptal ve İade Şartları</span>
          <span style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setAgreementModal({ url: '/gizlilik-ve-guvenlik-politikasi.html', title: 'Gizlilik ve Güvenlik Politikası', target: null })}>Gizlilik Politikası</span>
        </div>

      </div>

      {/* Sözleşme Önizleme Modal */}
      {agreementModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.5)', zIndex: 9999,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 16,
        }} onClick={() => setAgreementModal(null)}>
          <div style={{
            background: '#fff', borderRadius: 12, width: '100%', maxWidth: 600,
            maxHeight: '85vh', display: 'flex', flexDirection: 'column',
            boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          }} onClick={(e) => e.stopPropagation()}>
            <div style={{
              padding: '16px 20px', borderBottom: `1px solid ${C.border}`,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span style={{ fontWeight: 700, fontSize: 15, color: C.text }}>{agreementModal.title}</span>
              <button onClick={() => setAgreementModal(null)} style={{
                background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: C.textMuted, padding: '0 4px',
              }}>✕</button>
            </div>
            <div style={{ flex: 1, overflow: 'hidden' }}>
              <iframe
                src={agreementModal.url}
                title={agreementModal.title}
                style={{ width: '100%', height: '100%', border: 'none', minHeight: 400 }}
              />
            </div>
            <div style={{ padding: 16, borderTop: `1px solid ${C.border}`, display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button onClick={() => setAgreementModal(null)} style={{
                padding: '10px 20px', borderRadius: 8, border: `1px solid ${C.border}`,
                background: '#fff', color: C.textSecondary, fontSize: 13, cursor: 'pointer',
              }}>Kapat</button>
              {agreementModal.target && (
                <button onClick={() => {
                  if (agreementModal.target === 'pay') setAcceptedDocs(prev => ({ ...prev, [agreementModal.url]: true }));
                  if (agreementModal.target === 'renew') setRenewAcceptedDocs(prev => ({ ...prev, [agreementModal.url]: true }));
                  setAgreementModal(null);
                }} style={{
                  padding: '10px 20px', borderRadius: 8, border: 'none',
                  background: C.primary, color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                }}>Okudum, Onaylıyorum</button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
