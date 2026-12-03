import { useNavigate } from 'react-router-dom';

export default function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      height: '60vh', textAlign: 'center', padding: 40,
    }}>
      <h1 style={{ fontSize: 64, fontWeight: 800, color: 'var(--accent-cyan)', marginBottom: 8 }}>404</h1>
      <p style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Sayfa Bulunamadi</p>
      <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 24 }}>
        Aradiginiz sayfa mevcut degil veya tasinmis olabilir.
      </p>
      <button
        onClick={() => navigate('/')}
        style={{
          padding: '10px 28px', background: 'var(--accent-cyan)', color: '#fff',
          border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer',
        }}
      >
        Ana Sayfaya Dön
      </button>
    </div>
  );
}
