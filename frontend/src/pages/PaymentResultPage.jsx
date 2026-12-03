/**
 * İyzico Ödeme Sonuç Sayfası
 * İyzico callback'ten sonra yönlendirilen sayfa.
 * URL: /abone-odeme-sonuc?status=success|failed|error&id=...
 */
import { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, AlertCircle, ArrowLeft, RefreshCw, Home } from 'lucide-react';
import api from '../utils/api';

const C = {
  primary: '#1a3a6e',
  primaryDark: '#15305c',
  green: '#059669', greenSoft: '#10b981', greenBg: 'rgba(5,150,105,0.08)', greenBorder: 'rgba(5,150,105,0.2)',
  red: '#dc2626', redSoft: '#ef4444', redBg: 'rgba(220,38,38,0.06)', redBorder: 'rgba(220,38,38,0.15)',
  orange: '#ea580c', orangeSoft: '#f97316', orangeBg: 'rgba(234,88,12,0.08)', orangeBorder: 'rgba(234,88,12,0.2)',
  text: '#1a2744', textMuted: '#6b7a90', border: '#d1d9e6', bg: '#f7f9fc',
};

const keyframes = `
@keyframes pr-pop { 0% { transform: scale(0.4); opacity: 0; } 60% { transform: scale(1.08); opacity: 1; } 100% { transform: scale(1); } }
@keyframes pr-pulse { 0%, 100% { box-shadow: 0 0 0 0 var(--pulse-color); } 50% { box-shadow: 0 0 0 14px transparent; } }
@keyframes pr-fade-up { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
@keyframes pr-spin { to { transform: rotate(360deg); } }
`;

function IconBadge({ color, colorSoft, bg, border, children }) {
  return (
    <div
      style={{
        width: 96, height: 96, margin: '0 auto 20px',
        borderRadius: '50%',
        background: `radial-gradient(circle at 30% 30%, ${bg}, transparent 70%), linear-gradient(135deg, ${bg} 0%, rgba(255,255,255,0) 100%)`,
        border: `1px solid ${border}`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        animation: 'pr-pop 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) both, pr-pulse 2.4s ease-out infinite',
        '--pulse-color': bg,
        position: 'relative',
      }}
    >
      <div style={{
        width: 64, height: 64, borderRadius: '50%',
        background: `linear-gradient(135deg, ${color} 0%, ${colorSoft} 100%)`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxShadow: `0 8px 20px -6px ${color}80`,
      }}>
        {children}
      </div>
    </div>
  );
}

function PrimaryButton({ href, onClick, icon: Icon, children }) {
  const Tag = href ? 'a' : 'button';
  return (
    <Tag
      href={href}
      onClick={onClick}
      type={href ? undefined : 'button'}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        width: '100%', padding: '13px 16px', border: 'none',
        borderRadius: 10,
        background: `linear-gradient(135deg, ${C.primary} 0%, ${C.primaryDark} 100%)`,
        color: '#fff', textDecoration: 'none', fontSize: 14, fontWeight: 600,
        cursor: 'pointer',
        boxShadow: '0 6px 16px -4px rgba(26,58,110,0.4)',
        transition: 'transform 0.15s ease, box-shadow 0.15s ease',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-1px)'; e.currentTarget.style.boxShadow = '0 10px 22px -6px rgba(26,58,110,0.5)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.transform = 'translateY(0)'; e.currentTarget.style.boxShadow = '0 6px 16px -4px rgba(26,58,110,0.4)'; }}
    >
      {Icon && <Icon size={16} strokeWidth={2.5} />}
      {children}
    </Tag>
  );
}

function GhostButton({ href, icon: Icon, children }) {
  return (
    <a
      href={href}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        width: '100%', padding: '12px 16px',
        borderRadius: 10, background: 'transparent',
        color: C.textMuted, textDecoration: 'none', fontSize: 13, fontWeight: 600,
        border: `1px solid ${C.border}`,
        transition: 'background 0.15s ease, color 0.15s ease, border-color 0.15s ease',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = C.bg; e.currentTarget.style.color = C.text; e.currentTarget.style.borderColor = '#b8c3d4'; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = C.textMuted; e.currentTarget.style.borderColor = C.border; }}
    >
      {Icon && <Icon size={15} strokeWidth={2.5} />}
      {children}
    </a>
  );
}

export default function PaymentResultPage() {
  const params = new URLSearchParams(window.location.search);
  const status = params.get('status');
  const subscriberId = params.get('id');

  const [subscriber, setSubscriber] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (subscriberId) {
      api.getSubscriptionPaymentStatus(subscriberId)
        .then(data => setSubscriber(data))
        .catch(() => {})
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, [subscriberId]);

  const isSuccess = status === 'success' && subscriber?.onlinePaymentStatus === 'SUCCESS';
  const isFailed = status === 'failed' || (subscriber && subscriber.onlinePaymentStatus === 'FAILED');

  return (
    <div
      className="login-page"
      style={{
        minHeight: '100vh', padding: '20px 16px',
        background: 'linear-gradient(135deg, #eef2f8 0%, #dbe4ee 50%, #c8d6e5 100%)',
      }}
    >
      <style>{keyframes}</style>

      <div
        style={{
          background: '#fff',
          borderRadius: 18,
          padding: '40px 32px 32px',
          width: '100%',
          maxWidth: 440,
          boxShadow: '0 20px 60px -20px rgba(26,39,68,0.25), 0 8px 24px -12px rgba(26,39,68,0.12)',
          border: '1px solid rgba(209,217,230,0.6)',
          textAlign: 'center',
          animation: 'pr-fade-up 0.4s ease-out both',
        }}
      >
        <img
          src="/ebb-logo.png"
          alt="EBB"
          style={{ width: 64, height: 64, objectFit: 'contain', marginBottom: 24, opacity: 0.92 }}
        />

        {loading ? (
          <div style={{ padding: '24px 0 12px' }}>
            <div
              style={{
                width: 36, height: 36, margin: '0 auto 16px',
                border: `3px solid ${C.border}`,
                borderTopColor: C.primary,
                borderRadius: '50%',
                animation: 'pr-spin 0.8s linear infinite',
              }}
            />
            <p style={{ color: C.textMuted, fontSize: 14, margin: 0 }}>Ödeme durumu kontrol ediliyor...</p>
          </div>
        ) : isSuccess ? (
          <>
            <IconBadge color={C.green} colorSoft={C.greenSoft} bg={C.greenBg} border={C.greenBorder}>
              <CheckCircle2 size={36} color="#fff" strokeWidth={2.5} />
            </IconBadge>
            <h2 style={{ color: C.text, fontSize: 24, fontWeight: 700, margin: '0 0 8px', letterSpacing: '-0.02em' }}>
              Ödeme Başarılı
            </h2>
            <p style={{ color: C.textMuted, fontSize: 14, margin: '0 0 24px', lineHeight: 1.5 }}>
              Aboneliğiniz başarıyla aktifleştirildi.
            </p>
            {subscriber && (
              <div
                style={{
                  background: C.greenBg,
                  border: `1px solid ${C.greenBorder}`,
                  borderRadius: 12,
                  padding: '14px 16px',
                  marginBottom: 24,
                  textAlign: 'left',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, marginBottom: 8 }}>
                  <span style={{ color: C.textMuted }}>Bitiş Tarihi</span>
                  <span style={{ fontWeight: 700, color: C.text }}>
                    {new Date(subscriber.endDate).toLocaleDateString('tr-TR')}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
                  <span style={{ color: C.textMuted }}>Durum</span>
                  <span
                    style={{
                      fontWeight: 700, color: C.green,
                      background: '#fff', padding: '2px 10px', borderRadius: 999,
                      fontSize: 12, border: `1px solid ${C.greenBorder}`,
                    }}
                  >
                    Aktif
                  </span>
                </div>
              </div>
            )}
            <PrimaryButton href="/abone-kayit" icon={Home}>Ana Sayfaya Dön</PrimaryButton>
          </>
        ) : isFailed ? (
          <>
            <IconBadge color={C.red} colorSoft={C.redSoft} bg={C.redBg} border={C.redBorder}>
              <XCircle size={36} color="#fff" strokeWidth={2.5} />
            </IconBadge>
            <h2 style={{ color: C.text, fontSize: 24, fontWeight: 700, margin: '0 0 8px', letterSpacing: '-0.02em' }}>
              Ödeme Başarısız
            </h2>
            <p style={{ color: C.textMuted, fontSize: 14, margin: '0 0 20px', lineHeight: 1.5 }}>
              Ödeme işlemi tamamlanamadı.<br />
              Lütfen tekrar deneyin ya da kart bilgilerinizi kontrol edin.
            </p>
            <div
              style={{
                background: C.redBg,
                border: `1px solid ${C.redBorder}`,
                borderRadius: 10,
                padding: '10px 14px',
                marginBottom: 24,
                fontSize: 12,
                color: C.red,
                textAlign: 'left',
                display: 'flex', alignItems: 'flex-start', gap: 8,
              }}
            >
              <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span style={{ lineHeight: 1.5 }}>
                Kartınızdan herhangi bir tutar tahsil edilmedi.
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <PrimaryButton
                href={subscriber?.plateNumber ? `/abone-kayit?retry=${encodeURIComponent(subscriber.plateNumber)}` : '/abone-kayit'}
                icon={RefreshCw}
              >
                Tekrar Dene
              </PrimaryButton>
              <GhostButton href="/abone-kayit" icon={ArrowLeft}>Ana Sayfa</GhostButton>
            </div>
          </>
        ) : (
          <>
            <IconBadge color={C.orange} colorSoft={C.orangeSoft} bg={C.orangeBg} border={C.orangeBorder}>
              <AlertCircle size={36} color="#fff" strokeWidth={2.5} />
            </IconBadge>
            <h2 style={{ color: C.text, fontSize: 24, fontWeight: 700, margin: '0 0 8px', letterSpacing: '-0.02em' }}>
              Bilinmeyen Durum
            </h2>
            <p style={{ color: C.textMuted, fontSize: 14, margin: '0 0 24px', lineHeight: 1.5 }}>
              Ödeme durumu alınamadı. Lütfen başvuru sorgulama ekranından kontrol edin.
            </p>
            <PrimaryButton href="/abone-kayit" icon={ArrowLeft}>Sorgulama Sayfasına Git</PrimaryButton>
          </>
        )}

        <p
          style={{
            marginTop: 24, paddingTop: 20,
            borderTop: `1px solid ${C.border}`,
            fontSize: 11, color: C.textMuted,
            letterSpacing: '0.02em',
          }}
        >
          Erzurum Büyükşehir Belediyesi · Otopark Sistemi
        </p>
      </div>
    </div>
  );
}
