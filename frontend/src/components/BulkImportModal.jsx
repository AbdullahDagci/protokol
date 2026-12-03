import { useState, useRef } from 'react';
import { Upload, X, FileSpreadsheet, Loader2, CheckCircle, AlertTriangle } from 'lucide-react';

/**
 * Toplu import modal bileşeni (Excel dosyası yükleme)
 * @param {string} title - Modal başlığı
 * @param {string} description - Açıklama metni
 * @param {Array} templateColumns - Şablon sütunları [{header, example}]
 * @param {function} onUpload - (file) => Promise<{imported, skipped, errors, total}>
 * @param {function} onClose - Modal kapatma
 * @param {React.ReactNode} extraFields - Ek form alanları (şube/tarife seçimi vb.)
 */
export default function BulkImportModal({ title, description, templateColumns, onUpload, onClose, extraFields }) {
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const inputRef = useRef();

  const handleFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.name.match(/\.(xlsx|xls|csv)$/i)) {
      setError('Sadece Excel (.xlsx, .xls) veya CSV dosyası yükleyebilirsiniz');
      return;
    }
    setFile(f);
    setError(null);
    setResult(null);
  };

  const handleUpload = async () => {
    if (!file) return;
    setLoading(true);
    setError(null);
    try {
      const res = await onUpload(file);
      setResult(res);
    } catch (err) {
      setError(err.message || 'Yükleme hatası');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3><FileSpreadsheet size={18} style={{ marginRight: 6 }} />{title}</h3>
          <button className="modal-close" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>{description}</p>

          {/* Şablon bilgisi */}
          <div style={{ background: 'var(--bg-secondary)', borderRadius: 6, padding: 10, marginBottom: 12, fontSize: 11 }}>
            <strong>Excel sütun sırası:</strong>
            <table style={{ width: '100%', marginTop: 6, borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {templateColumns.map((c, i) => (
                    <th key={i} style={{ textAlign: 'left', padding: '2px 6px', borderBottom: '1px solid var(--border)', color: 'var(--accent-cyan)', fontSize: 10 }}>{c.header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  {templateColumns.map((c, i) => (
                    <td key={i} style={{ padding: '2px 6px', fontSize: 10, color: 'var(--text-muted)', fontStyle: 'italic' }}>{c.example}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>

          {/* Ek form alanları */}
          {extraFields}

          {/* Dosya seçimi */}
          <div
            onClick={() => inputRef.current?.click()}
            style={{
              border: '2px dashed var(--border)', borderRadius: 8, padding: 20, textAlign: 'center',
              cursor: 'pointer', transition: 'border-color 0.2s',
              background: file ? 'rgba(34,197,94,0.05)' : 'transparent',
              borderColor: file ? 'var(--accent-green)' : 'var(--border)',
            }}
          >
            <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} style={{ display: 'none' }} />
            <Upload size={24} style={{ color: file ? 'var(--accent-green)' : 'var(--text-muted)', marginBottom: 6 }} />
            <div style={{ fontSize: 12, color: file ? 'var(--accent-green)' : 'var(--text-muted)' }}>
              {file ? file.name : 'Excel dosyası seçmek için tıklayın'}
            </div>
            {file && <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>{(file.size / 1024).toFixed(0)} KB</div>}
          </div>

          {/* Hata */}
          {error && (
            <div style={{ marginTop: 10, padding: 8, background: 'rgba(248,113,113,0.1)', borderRadius: 6, fontSize: 11, color: 'var(--accent-red)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangle size={14} /> {error}
            </div>
          )}

          {/* Sonuç */}
          {result && (
            <div style={{ marginTop: 10, padding: 10, background: 'rgba(34,197,94,0.08)', borderRadius: 6, fontSize: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-green)', fontWeight: 600, marginBottom: 6 }}>
                <CheckCircle size={14} /> Import Tamamlandı
              </div>
              <div style={{ display: 'flex', gap: 16, fontSize: 11 }}>
                <span><strong>{result.imported}</strong> eklendi</span>
                <span><strong>{result.skipped}</strong> atlandı</span>
                <span>Toplam: <strong>{result.total}</strong></span>
              </div>
              {result.errors?.length > 0 && (
                <div style={{ marginTop: 6, fontSize: 10, color: 'var(--accent-orange)' }}>
                  {result.errors.slice(0, 5).map((e, i) => <div key={i}>Satır {e.row}: {e.message}</div>)}
                  {result.errors.length > 5 && <div>...ve {result.errors.length - 5} hata daha</div>}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Kapat</button>
          <button className="btn btn-primary" onClick={handleUpload} disabled={!file || loading}>
            {loading ? <><Loader2 size={14} className="spin" /> Yükleniyor...</> : <><Upload size={14} /> Yükle</>}
          </button>
        </div>
      </div>
    </div>
  );
}
