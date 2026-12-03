import { useState, useEffect } from 'react';
import { Camera, Plus, Wifi, WifiOff, RefreshCw, DoorOpen, DoorClosed, X, Search, Pencil, ArrowUpDown, CheckCircle, XCircle, AlertTriangle } from 'lucide-react';
import api from '../utils/api';
import { useNotification } from '../hooks/useNotification';
import SearchableSelect from '../components/SearchableSelect';

export default function CamerasPage() {
  const [cameras, setCameras] = useState([]);
  const [branches, setBranches] = useState([]);
  const [gates, setGates] = useState([]);
  const [filterBranch, setFilterBranch] = useState('');
  const [filterType, setFilterType] = useState('');
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingCamera, setEditingCamera] = useState(null);
  const [testing, setTesting] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [barrierLoading, setBarrierLoading] = useState(null);
  const [syncLoading, setSyncLoading] = useState(null);
  const [pushTesting, setPushTesting] = useState(null);
  const [pushResult, setPushResult] = useState(null);
  const defaultForm = { branchId: '', gateId: '', name: '', ipAddress: '', port: 80, username: 'admin', password: '', type: 'ENTRY', model: 'DS-2CD7A26G0/P-IZHS' };
  const [form, setForm] = useState(defaultForm);
  const notify = useNotification();

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    const [c, b, g] = await Promise.all([api.getCameras(), api.getBranches(), api.getGates()]);
    setCameras(c);
    setBranches(b);
    setGates(g);
  };

  const openAddModal = () => {
    setEditingCamera(null);
    setForm(defaultForm);
    setShowModal(true);
  };

  const openEditModal = (cam) => {
    setEditingCamera(cam);
    setForm({
      branchId: cam.branchId || '',
      gateId: cam.gateId || '',
      name: cam.name || '',
      ipAddress: cam.ipAddress || '',
      port: cam.port || 80,
      username: cam.username || 'admin',
      password: '',
      type: cam.type || 'ENTRY',
      model: cam.model || '',
    });
    setShowModal(true);
  };

  const closeModal = () => {
    setShowModal(false);
    setEditingCamera(null);
    setForm(defaultForm);
  };

  const handleSave = async () => {
    try {
      if (editingCamera) {
        const updateData = { ...form };
        if (!updateData.password) delete updateData.password;
        await api.updateCamera(editingCamera.id, updateData);
        notify.success('Kamera güncellendi');
      } else {
        await api.createCamera(form);
        notify.success('Kamera eklendi');
      }
      closeModal();
      loadData();
    } catch (err) { notify.error(err.message); }
  };

  const handleTest = async (id) => {
    setTesting(id);
    setTestResult(null);
    try {
      const result = await api.testCamera(id);
      setTestResult({ id, ...result });
      if (result.success) loadData();
    } catch (err) {
      setTestResult({ id, success: false, error: err.message });
    }
    setTesting(null);
  };

  const handleSyncWhitelist = async (id) => {
    setSyncLoading(id);
    try {
      const result = await api.syncWhitelist(id);
      notify.success(`Senkronizasyon: ${result.success} başarılı, ${result.failed} hatalı`);
    } catch (err) { notify.error(err.message); }
    finally { setSyncLoading(null); }
  };

  const handleOpenBarrier = async (id) => {
    setBarrierLoading(id + '-open');
    try {
      const result = await api.openBarrier(id);
      result.success ? notify.success(result.message) : notify.error(result.message);
    } catch (err) { notify.error(err.message); }
    finally { setBarrierLoading(null); }
  };

  const handleCloseBarrier = async (id) => {
    setBarrierLoading(id + '-close');
    try {
      const result = await api.closeBarrier(id);
      result.success ? notify.success(result.message) : notify.error(result.message);
    } catch (err) { notify.error(err.message); }
    finally { setBarrierLoading(null); }
  };

  const handleTestPush = async (id) => {
    setPushTesting(id);
    setPushResult(null);
    try {
      // Sunucu IP'sini window.location.hostname'den al
      const serverIp = window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname;
      const result = await api.testCameraPush(id, serverIp);
      setPushResult({ id, ...result });
      if (result.serverToCamera) loadData();
    } catch (err) {
      setPushResult({ id, serverToCamera: false, error: err.message });
    }
    setPushTesting(null);
  };

  const filtered = cameras.filter((cam) => {
    const matchBranch = !filterBranch || cam.branchId === filterBranch;
    const matchType = !filterType || cam.type === filterType;
    const matchSearch = !search || cam.name.toLowerCase().includes(search.toLowerCase()) || cam.ipAddress.includes(search);
    return matchBranch && matchType && matchSearch;
  });

  return (
    <div className="fade-in">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flex: 1 }}>
          <div className="search-bar">
            <Search size={16} />
            <input placeholder="Kamera adı veya IP ara..." value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div style={{ width: 'auto', minWidth: 160 }}>
            <SearchableSelect
              value={filterBranch}
              onChange={(v) => setFilterBranch(v)}
              options={[{ value: '', label: 'Tüm Şubeler' }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
              placeholder="Tüm Şubeler"
              searchPlaceholder="Şube ara..."
            />
          </div>
          <select className="form-select" style={{ width: 'auto', minWidth: 130 }} value={filterType} onChange={(e) => setFilterType(e.target.value)}>
            <option value="">Tüm Tipler</option>
            <option value="ENTRY">Giriş</option>
            <option value="EXIT">Çıkış</option>
            <option value="BOTH">Giriş/Çıkış</option>
          </select>
        </div>
        <button className="btn btn-primary" onClick={openAddModal}><Plus size={16} /> Kamera Ekle</button>
      </div>

      {/* Test sonucu alert */}
      {testResult && (
        <div className={`alert ${testResult.success ? 'alert-success' : ''}`} style={{
          marginBottom: 16,
          ...(testResult.success ? {} : { background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.2)', color: 'var(--accent-red)' }),
        }}>
          {testResult.success
            ? `Bağlantı başarılı — ${testResult.deviceName} (${testResult.model})`
            : `Bağlantı hatası: ${testResult.error}`}
          <span style={{ marginLeft: 8, cursor: 'pointer', opacity: 0.6 }} onClick={() => setTestResult(null)}>x</span>
        </div>
      )}

      {/* Push Test sonucu */}
      {pushResult && (
        <div className="card" style={{ marginBottom: 16, border: '1px solid var(--border)' }}>
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ fontSize: 13, fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
              <ArrowUpDown size={14} /> Kamera ↔ Sunucu Bağlantı Test Sonucu
            </h3>
            <span style={{ cursor: 'pointer', opacity: 0.6, fontSize: 12 }} onClick={() => setPushResult(null)}>Kapat x</span>
          </div>
          <div className="card-body" style={{ padding: 16 }}>
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
              {/* Sunucu → Kamera */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {pushResult.serverToCamera
                  ? <CheckCircle size={16} style={{ color: 'var(--accent-green)' }} />
                  : <XCircle size={16} style={{ color: 'var(--accent-red)' }} />}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Sunucu → Kamera</div>
                  <div style={{ fontSize: 11, color: pushResult.serverToCamera ? 'var(--accent-green)' : 'var(--accent-red)' }}>
                    {pushResult.serverToCamera
                      ? `Başarılı (${pushResult.deviceName || ''} ${pushResult.model || ''})`
                      : `Başarısız: ${pushResult.serverToCameraError || pushResult.error || ''}`}
                  </div>
                </div>
              </div>

              {/* HTTP Listening Ayarı */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {pushResult.httpListening?.configured
                  ? <CheckCircle size={16} style={{ color: 'var(--accent-green)' }} />
                  : pushResult.httpListening?.hosts?.length > 0
                    ? <AlertTriangle size={16} style={{ color: 'var(--accent-yellow)' }} />
                    : <XCircle size={16} style={{ color: 'var(--accent-red)' }} />}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>HTTP Listening Ayarı</div>
                  <div style={{ fontSize: 11, color: pushResult.httpListening?.configured ? 'var(--accent-green)' : 'var(--accent-yellow)' }}>
                    {pushResult.httpListening?.configured
                      ? `Doğru yapılandırılmış — ${pushResult.httpListening.matchingHost?.ipAddress}:${pushResult.httpListening.matchingHost?.port}`
                      : pushResult.httpListening?.hosts?.length > 0
                        ? `Sunucu IP eşleşmedi. Mevcut: ${pushResult.httpListening.hosts.map(h => h.ipAddress + ':' + h.port).join(', ')}`
                        : pushResult.httpListening?.error || 'Yapılandırılmamış'}
                  </div>
                </div>
              </div>

              {/* Manual Capture */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {pushResult.manualCapture
                  ? <CheckCircle size={16} style={{ color: 'var(--accent-green)' }} />
                  : <AlertTriangle size={16} style={{ color: 'var(--accent-yellow)' }} />}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Manual Capture Tetikleme</div>
                  <div style={{ fontSize: 11, color: pushResult.manualCapture ? 'var(--accent-green)' : 'var(--text-muted)' }}>
                    {pushResult.manualCapture
                      ? 'Tetiklendi — ANPR Test sayfasında Gerçek Kamera Trafiği sekmesini kontrol edin'
                      : pushResult.manualCaptureError || 'Desteklenmiyor'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-body" style={{ padding: 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Durum</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Kamera Adı</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Şube</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Kapı</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>IP Adresi</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Tip</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontWeight: 600 }}>Model</th>
                <th style={{ padding: '10px 14px', textAlign: 'center', fontWeight: 600 }}>Bariyer</th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 600 }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)', fontSize: 13 }}>
                    <Camera size={28} style={{ opacity: 0.3, marginBottom: 8, display: 'block', margin: '0 auto 8px' }} />
                    Kamera bulunamadı
                  </td>
                </tr>
              ) : (
                filtered.map((cam) => {
                  const isOnline = cam.lastSeen && (Date.now() - new Date(cam.lastSeen).getTime()) < 300000;
                  const typeColor = cam.type === 'ENTRY' ? 'var(--accent-green)' : cam.type === 'EXIT' ? 'var(--accent-red)' : 'var(--accent-cyan)';
                  const typeLabel = cam.type === 'ENTRY' ? 'Giriş' : cam.type === 'EXIT' ? 'Çıkış' : 'Giriş/Çıkış';
                  const typeIcon = cam.type === 'ENTRY' ? '↓' : cam.type === 'EXIT' ? '↑' : '↕';

                  return (
                    <tr key={cam.id} style={{ borderBottom: '1px solid var(--border)' }}>
                      {/* Durum */}
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {isOnline ? <Wifi size={14} style={{ color: 'var(--accent-green)' }} /> : <WifiOff size={14} style={{ color: 'var(--accent-red)' }} />}
                          <span style={{ fontSize: 11, fontWeight: 600, color: isOnline ? 'var(--accent-green)' : 'var(--accent-red)' }}>
                            {isOnline ? 'Çevrimiçi' : 'Çevrimdışı'}
                          </span>
                        </div>
                      </td>
                      {/* Kamera Adı */}
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Camera size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                          <span style={{ fontWeight: 600, fontSize: 13 }}>{cam.name}</span>
                        </div>
                      </td>
                      {/* Şube */}
                      <td style={{ padding: '12px 14px', fontSize: 12, color: 'var(--text-secondary)' }}>
                        {cam.branch?.name || '-'}
                      </td>
                      {/* Kapı */}
                      <td style={{ padding: '12px 14px', fontSize: 12, color: 'var(--text-secondary)' }}>
                        {cam.gate?.name || '-'}
                      </td>
                      {/* IP */}
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 12, fontWeight: 600 }}>
                          {cam.ipAddress}:{cam.port}
                        </span>
                      </td>
                      {/* Tip */}
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <span style={{
                          padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 600,
                          color: typeColor, background: `${typeColor}18`, border: `1px solid ${typeColor}33`,
                        }}>
                          {typeIcon} {typeLabel}
                        </span>
                      </td>
                      {/* Model */}
                      <td style={{ padding: '12px 14px', fontSize: 11, color: 'var(--text-secondary)' }}>
                        {cam.model || '-'}
                      </td>
                      {/* Bariyer */}
                      <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'center' }}>
                          <button
                            className="btn btn-sm btn-success"
                            style={{ padding: '2px 8px', fontSize: 10 }}
                            onClick={() => handleOpenBarrier(cam.id)}
                            disabled={barrierLoading === cam.id + '-open'}
                            title="Bariyer Aç"
                          >
                            {barrierLoading === cam.id + '-open' ? '...' : <DoorOpen size={13} />}
                          </button>
                          <button
                            className="btn btn-sm btn-danger"
                            style={{ padding: '2px 8px', fontSize: 10 }}
                            onClick={() => handleCloseBarrier(cam.id)}
                            disabled={barrierLoading === cam.id + '-close'}
                            title="Bariyer Kapat"
                          >
                            {barrierLoading === cam.id + '-close' ? '...' : <DoorClosed size={13} />}
                          </button>
                        </div>
                      </td>
                      {/* İşlem */}
                      <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                          <button className="btn btn-sm btn-outline" onClick={() => openEditModal(cam)} title="Düzenle">
                            <Pencil size={12} />
                          </button>
                          <button className="btn btn-sm btn-outline" onClick={() => handleTest(cam.id)} disabled={testing === cam.id} title="Sunucu→Kamera Test">
                            {testing === cam.id ? '...' : <Wifi size={12} />}
                          </button>
                          <button className="btn btn-sm btn-outline" onClick={() => handleTestPush(cam.id)} disabled={pushTesting === cam.id} title="Kamera↔Sunucu Bağlantı Testi" style={{ borderColor: 'var(--accent-yellow)', color: 'var(--accent-yellow)' }}>
                            {pushTesting === cam.id ? '...' : <ArrowUpDown size={12} />}
                          </button>
                          <button className="btn btn-sm btn-outline" onClick={() => handleSyncWhitelist(cam.id)} disabled={syncLoading === cam.id} title="Whitelist Senkronize">
                            {syncLoading === cam.id ? '...' : <RefreshCw size={12} />}
                          </button>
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

      {/* Kamera Ekleme / Düzenleme Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{editingCamera ? 'Kamera Düzenle' : 'Yeni Kamera Ekle'}</h3>
              <button className="modal-close" onClick={closeModal}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Şube</label>
                <SearchableSelect
                  value={form.branchId}
                  onChange={(v) => setForm({ ...form, branchId: v, gateId: '' })}
                  options={branches.map((b) => ({ value: b.id, label: b.name }))}
                  placeholder="Seçin"
                  searchPlaceholder="Şube ara..."
                />
              </div>
              <div className="form-group">
                <label>Kapı</label>
                <SearchableSelect
                  value={form.gateId}
                  onChange={(v) => setForm({ ...form, gateId: v })}
                  options={[{ value: '', label: 'Kapı Seçin (opsiyonel)' }, ...gates.filter((g) => g.branchId === form.branchId).map((g) => ({ value: g.id, label: g.name }))]}
                  placeholder="Kapı Seçin (opsiyonel)"
                  searchPlaceholder="Kapı ara..."
                />
              </div>
              <div className="form-group">
                <label>Kamera Adı</label>
                <input className="form-input" placeholder="Giriş Kamerası" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>IP Adresi</label>
                  <input className="form-input" placeholder="192.168.1.10" value={form.ipAddress} onChange={(e) => setForm({ ...form, ipAddress: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Port</label>
                  <input className="form-input" type="number" value={form.port} onChange={(e) => setForm({ ...form, port: parseInt(e.target.value) })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Kullanıcı Adı</label>
                  <input className="form-input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Şifre</label>
                  <input className="form-input" type="password" placeholder={editingCamera ? 'Değiştirmek için yeni şifre girin' : ''} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Tip</label>
                  <select className="form-select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                    <option value="ENTRY">Giriş Kamerası</option>
                    <option value="EXIT">Çıkış Kamerası</option>
                    <option value="BOTH">Giriş + Çıkış</option>
                  </select>
                </div>
                <div className="form-group">
                  <label>Model</label>
                  <input className="form-input" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-outline" onClick={closeModal}>İptal</button>
              <button className="btn btn-primary" onClick={handleSave}>{editingCamera ? 'Kaydet' : 'Ekle'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
