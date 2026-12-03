import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[ErrorBoundary]', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          height: '100vh', fontFamily: "'Segoe UI', system-ui, sans-serif",
          background: 'var(--bg-primary, #0f172a)', color: 'var(--text-primary, #e2e8f0)',
          padding: 40,
        }}>
          <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 12 }}>Bir hata olustu</h1>
          <p style={{ fontSize: 15, color: 'var(--text-muted, #94a3b8)', marginBottom: 24, textAlign: 'center', maxWidth: 500 }}>
            Uygulama beklenmedik bir hata ile karsilasti. Lütfen sayfayi yenileyin.
          </p>
          <button
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 28px', background: 'var(--accent-cyan, #0ea5e9)', color: '#fff',
              border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer',
            }}
          >
            Sayfayi Yenile
          </button>
          {process.env.NODE_ENV !== 'production' && this.state.error && (
            <pre style={{
              marginTop: 24, padding: 16, background: 'rgba(0,0,0,0.3)', borderRadius: 8,
              fontSize: 12, maxWidth: '90vw', overflow: 'auto', color: '#ef4444',
            }}>
              {this.state.error.toString()}
            </pre>
          )}
        </div>
      );
    }

    return this.props.children;
  }
}
