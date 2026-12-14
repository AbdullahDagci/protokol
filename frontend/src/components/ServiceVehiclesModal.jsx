import { useState, useEffect, useMemo } from 'react';
import { X, Loader2, RefreshCw } from 'lucide-react';
import api from '../utils/api';
import SearchableSelect from './SearchableSelect';
import { useNotification } from '../hooks/useNotification';

const KINDS = [
  { value: '', label: 'Tüm Türler' },
  { value: '0', label: 'Kurum Aracı' },
  { value: '1', label: 'Kiralık Araç' },
  { value: '2', label: 'Şirket Aracı' },
];

const trLower = (s) => String(s || '').toLocaleLowerCase('tr');

/**
 * Protokol şubesi için araç servisinden (MİBOS) plaka seçip ücretsiz plaka olarak ekleme.
 * Eklenenler "Kurum" türünde kaydedilir.
 */
export default function ServiceVehiclesModal({ branchName, onClose }) {
  const notify = useNotification();
  const [vehicles, setVehicles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [department, setDepartment] = useState('');
  const [type, setType] = useState('');
  const [selected, setSelected] = useState(() => new Set());

  const load = async (refresh = false) => {
    setLoading(true); setError(null);
    try {
      const res = await api.getServiceVehicles(refresh);
      setVehicles(res.vehicles || []);
    } catch (err) { setError(err.message || 'Araç listesi alınamadı'); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const departments = useMemo(
    () => [...new Set(vehicles.map((v) => v.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr')),
    [vehicles],
  );

  const types = useMemo(
    () => [...new Set(vehicles.map((v) => v.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr')),
    [vehicles],
  );

  const filtered = useMemo(() => {
    const q = trLower(search).replace(/\s/g, '');
    return vehicles.filter((v) => {
      if (kind !== '' && String(v.vehicleKind) !== kind) return false;
      if (department && v.department !== department) return false;
      if (type && v.type !== type) return false;
      if (!q) return true;
      return v.plateNumber.toLowerCase().includes(q)
        || trLower(v.driver).replace(/\s/g, '').includes(q)
        || trLower(v.department).replace(/\s/g, '').includes(q)
        || trLower(v.firm).replace(/\s/g, '').includes(q)
        || trLower(v.brand).replace(/\s/g, '').includes(q);
    });
  }, [vehicles, search, kind, department, type]);

  const selectable = filtered;
  const allSelected = selectable.length > 0 && selectable.every((v) => selected.has(v.externalId));

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  const toggleAll = () => setSelected((prev) => {
    const next = new Set(prev);
    if (allSelected) selectable.forEach((v) => next.delete(v.externalId));
    else selectable.forEach((v) => next.add(v.externalId));
    return next;
  });

  const handleAdd = async () => {
    if (selected.size === 0) return;
    setSaving(true);
    try {
      const res = await api.addFreePlatesFromService([...selected]);
      notify.success(`${res.added} plaka eklendi${res.skipped ? `, ${res.skipped} zaten kayıtlıydı` : ''}`);
      setChanged(true);
      setSelected(new Set());
      await load();
    } catch (err) { notify.error(err.message); }
    finally { setSaving(false); }
  };

  return (
    <div className="modal-overlay" onClick={() => onClose(changed)}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 1400, width: '96vw', height: '92vh', maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div className="modal-header">
          <h3>Servisten Araç Ekle <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-muted)' }}>— {branchName}</span></h3>
          <button className="modal-close" onClick={() => onClose(changed)}><X size={18} /></button>
        </div>
        <div className="modal-body" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
            <input className="form-input" style={{ flex: '1 1 260px' }} placeholder="Plaka, sürücü, birim, firma veya marka ara..." value={search} onChange={(e) => setSearch(e.target.value)} />
            <div style={{ flex: '0 1 190px', minWidth: 160 }}>
              <SearchableSelect
                value={kind}
                onChange={(v) => setKind(v)}
                options={KINDS}
                placeholder="Tüm Türler"
                searchPlaceholder="Tür ara..."
              />
            </div>
            <div style={{ flex: '0 1 200px', minWidth: 170 }}>
              <SearchableSelect
                value={type}
                onChange={(v) => setType(v)}
                options={[{ value: '', label: 'Tüm Cinsler' }, ...types.map((t) => ({ value: t, label: t }))]}
                placeholder="Tüm Cinsler"
                searchPlaceholder="Cins ara..."
              />
            </div>
            <div style={{ flex: '1 1 320px', minWidth: 240 }}>
              <SearchableSelect
                value={department}
                onChange={(v) => setDepartment(v)}
                options={[{ value: '', label: 'Tüm Birimler (Daire Başkanlığı / Müdürlük)' }, ...departments.map((d) => ({ value: d, label: d }))]}
                placeholder="Tüm Birimler (Daire Başkanlığı / Müdürlük)"
                searchPlaceholder="Birim ara..."
              />
            </div>
            <button className="btn btn-outline" onClick={() => load(true)} disabled={loading} title="Listeyi servisten yenile"><RefreshCw size={14} /></button>
          </div>

          {loading ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}><Loader2 size={20} className="spin" /> Araç listesi alınıyor...</div>
          ) : error ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--accent-red)' }}>
              {error}
              <div style={{ marginTop: 10 }}><button className="btn btn-outline" onClick={() => load(true)}>Tekrar dene</button></div>
            </div>
          ) : (
            <div style={{ flex: 1, minHeight: 0, overflow: 'auto', border: '1px solid var(--border-color, #333)', borderRadius: 6 }}>
              <table className="data-table" style={{ width: '100%' }}>
                <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-card, #1e1e1e)' }}>
                  <tr>
                    <th style={{ width: 36 }}><input type="checkbox" checked={allSelected} onChange={toggleAll} title="Görünenlerin tümünü seç" /></th>
                    <th>Plaka</th><th>Sürücü</th><th>Araç Türü</th><th>Daire Başkanlığı / Müdürlük</th><th>Firma</th><th>Araç (marka · cins)</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>Kayıt bulunamadı</td></tr>}
                  {filtered.map((v) => (
                    <tr key={v.externalId} onClick={() => toggle(v.externalId)}>
                      <td><input type="checkbox" checked={selected.has(v.externalId)} onChange={() => toggle(v.externalId)} onClick={(e) => e.stopPropagation()} /></td>
                      <td><span className="plate-badge">{v.plateNumber}</span></td>
                      <td style={{ fontSize: 12, fontWeight: 600 }}>{v.driver || '-'}</td>
                      <td style={{ fontSize: 12 }}>{v.vehicleKindLabel}</td>
                      <td style={{ fontSize: 12 }}>{v.department || '-'}</td>
                      <td style={{ fontSize: 12 }}>{v.firm || '-'}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{[v.brand, v.type].filter(Boolean).join(' · ') || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!loading && !error && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
              {filtered.length} araç listeleniyor · {selected.size} seçili. Seçilenler <b>Kurum</b> olarak eklenir; elle eklenenler <b>Şahıs</b> olur.
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={() => onClose(changed)}>Kapat</button>
          <button className="btn btn-primary" onClick={handleAdd} disabled={saving || selected.size === 0}>
            {saving ? 'Ekleniyor...' : `Seçilenleri Ekle (${selected.size})`}
          </button>
        </div>
      </div>
    </div>
  );
}
