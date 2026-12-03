import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import api from '../utils/api';

export default function LoginPage() {
  const [step, setStep] = useState('credentials'); // 'credentials' | 'otp'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [otpEnabled, setOtpEnabled] = useState(false); // backend /auth/config; false → SMS/OTP yazıları gizli
  const { login, setUserAfterOtp } = useAuth();
  const navigate = useNavigate();

  // OTP adımı state
  const [tempToken, setTempToken] = useState('');
  const [phoneMasked, setPhoneMasked] = useState('');
  const [otp, setOtp] = useState('');
  const [otpExpiresAt, setOtpExpiresAt] = useState(null);
  const [countdown, setCountdown] = useState(0);
  const [resendCooldown, setResendCooldown] = useState(0);
  const otpInputRef = useRef(null);

  // OTP countdown
  useEffect(() => {
    if (!otpExpiresAt) return;
    const tick = () => {
      const ms = new Date(otpExpiresAt).getTime() - Date.now();
      setCountdown(Math.max(0, Math.ceil(ms / 1000)));
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [otpExpiresAt]);

  // Resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setInterval(() => setResendCooldown(v => Math.max(0, v - 1)), 1000);
    return () => clearInterval(t);
  }, [resendCooldown]);

  useEffect(() => {
    if (step === 'otp' && otpInputRef.current) otpInputRef.current.focus();
  }, [step]);

  // OTP açık mı? (buton/metni gerçeğe göre göster)
  useEffect(() => {
    api.get('/auth/config').then(c => setOtpEnabled(!!c.otpEnabled)).catch(() => {});
  }, []);

  const handleCredentialsSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await login(email, password);
      if (data.requiresOtp) {
        setTempToken(data.tempToken);
        setPhoneMasked(data.phoneMasked);
        setOtpExpiresAt(data.expiresAt);
        setResendCooldown(60);
        setStep('otp');
      } else {
        navigate('/');
      }
    } catch (err) {
      setError(err.message || 'Giriş başarısız');
    } finally {
      setLoading(false);
    }
  };

  const handleOtpSubmit = async (e) => {
    e.preventDefault();
    if (otp.length !== 6) { setError('6 haneli kodu girin'); return; }
    setError('');
    setLoading(true);
    try {
      const data = await api.verifyOtp(tempToken, otp);
      if (setUserAfterOtp) setUserAfterOtp(data.user);
      navigate('/');
    } catch (err) {
      setError(err.message || 'Kod doğrulanamadı');
      setOtp('');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendCooldown > 0 || loading) return;
    setError('');
    setLoading(true);
    try {
      const data = await api.resendOtp(tempToken);
      setOtpExpiresAt(data.expiresAt);
      setResendCooldown(60);
      setOtp('');
      if (otpInputRef.current) otpInputRef.current.focus();
    } catch (err) {
      setError(err.message || 'Kod tekrar gönderilemedi');
    } finally {
      setLoading(false);
    }
  };

  const goBack = () => {
    setStep('credentials');
    setOtp('');
    setTempToken('');
    setError('');
  };

  return (
    <div className="login-page">
      <div className="login-card fade-in">
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <img src="/ebb-logo.png" alt="Erzurum Büyükşehir Belediyesi" style={{ width: 140, height: 140, objectFit: 'contain', marginBottom: 12 }} />
          <h2 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>Erzurum Büyükşehir Belediyesi</h2>
          <h1 style={{ marginBottom: 4 }}>ParkNet</h1>
          <p>Otopark Yönetim Sistemi</p>
        </div>

        {error && <div className="alert" style={{ background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)', color: 'var(--accent-red)' }}>{error}</div>}

        {step === 'credentials' && (
          <form onSubmit={handleCredentialsSubmit}>
            <div className="form-group">
              <label>Kullanıcı Adı / E-posta / Telefon</label>
              <input
                className="form-input"
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="kullanıcı adı, e-posta veya telefon"
                required
                autoFocus
                autoComplete="username"
              />
            </div>
            <div className="form-group">
              <label>Şifre</label>
              <input
                className="form-input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                autoComplete="current-password"
              />
            </div>
            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}>
              {loading
                ? (otpEnabled ? 'Kod gönderiliyor...' : 'Giriş yapılıyor...')
                : (otpEnabled ? 'SMS Kodu Gönder' : 'Giriş Yap')}
            </button>
          </form>
        )}

        {step === 'otp' && (
          <form onSubmit={handleOtpSubmit}>
            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 4 }}>
                SMS ile doğrulama kodu gönderildi
              </div>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', fontFamily: "'JetBrains Mono',monospace" }}>
                {phoneMasked}
              </div>
              {countdown > 0 && (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                  Kod süresi: {Math.floor(countdown / 60)}:{String(countdown % 60).padStart(2, '0')}
                </div>
              )}
            </div>

            <div className="form-group">
              <label>6 Haneli Kod</label>
              <input
                ref={otpInputRef}
                className="form-input"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="• • • • • •"
                style={{ textAlign: 'center', letterSpacing: 8, fontSize: 22, fontFamily: "'JetBrains Mono',monospace", fontWeight: 700 }}
                autoComplete="one-time-code"
                required
              />
            </div>

            <button className="btn btn-primary" type="submit" disabled={loading || otp.length !== 6} style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}>
              {loading ? 'Doğrulanıyor...' : 'Doğrula ve Giriş Yap'}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, fontSize: 12 }}>
              <button type="button" onClick={goBack} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}>
                ← Geri dön
              </button>
              <button
                type="button"
                onClick={handleResend}
                disabled={resendCooldown > 0 || loading}
                style={{ background: 'none', border: 'none', color: resendCooldown > 0 ? 'var(--text-muted)' : 'var(--accent-cyan)', cursor: resendCooldown > 0 ? 'default' : 'pointer', padding: 0, textDecoration: resendCooldown > 0 ? 'none' : 'underline' }}
              >
                {resendCooldown > 0 ? `Tekrar gönder (${resendCooldown}s)` : 'Kodu tekrar gönder'}
              </button>
            </div>
          </form>
        )}

        {step === 'credentials' && otpEnabled && (
          <p style={{ textAlign: 'center', marginTop: 20, fontSize: 12, color: 'var(--text-muted)' }}>
            Güvenliğiniz için hesabınıza SMS doğrulama kodu gönderilecektir.
          </p>
        )}
      </div>
    </div>
  );
}
