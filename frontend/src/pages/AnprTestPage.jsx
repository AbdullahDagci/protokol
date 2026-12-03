import { useState, useEffect, useCallback, useRef } from 'react';
import { Send, Shuffle, LogIn, LogOut, Trash2, Zap, CheckCircle, XCircle, AlertTriangle, Code, Eye, EyeOff, Radio, Wifi, WifiOff } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../hooks/useAuth';
import { useSocket } from '../hooks/useSocket';
import { formatPlate } from '../utils/formatPlate';

// Hikvision kameranın sunucuya gönderdiği XML formatını simüle et
function buildHikvisionXml(plateNumber) {
  const now = new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8"?>
<EventNotificationAlert version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
  <ipAddress>192.168.1.100</ipAddress>
  <portNo>80</portNo>
  <protocol>HTTP</protocol>
  <macAddress>aa:bb:cc:dd:ee:ff</macAddress>
  <channelID>1</channelID>
  <dateTime>${now}</dateTime>
  <activePostCount>1</activePostCount>
  <eventType>vehicleDetection</eventType>
  <eventState>active</eventState>
  <eventDescription>vehicleDetection alarm</eventDescription>
  <ANPR>
    <licensePlate>${plateNumber}</licensePlate>
    <confidence>95</confidence>
    <vehicleType>sedan</vehicleType>
    <vehicleColor>white</vehicleColor>
    <direction>forward</direction>
    <country>TR</country>
  </ANPR>
</EventNotificationAlert>`;
}

// Türkiye il kodları
const IL_KODLARI = [
  '01','06','07','09','10','16','20','21','22','25','26','27','31','33','34','35',
  '38','41','42','43','44','45','46','48','52','54','55','56','58','59','61','63','67','80',
];

const HARFLER = 'ABCDEFGHJKLMNPRSTUVYZ';

function rastgelePlaka() {
  const il = IL_KODLARI[Math.floor(Math.random() * IL_KODLARI.length)];
  const harfSayisi = Math.random() > 0.5 ? 3 : 2;
  let harfler = '';
  for (let i = 0; i < harfSayisi; i++) harfler += HARFLER[Math.floor(Math.random() * HARFLER.length)];
  const rakamSayisi = harfSayisi === 3 ? 2 : Math.random() > 0.5 ? 4 : 3;
  let rakamlar = '';
  for (let i = 0; i < rakamSayisi; i++) rakamlar += Math.floor(Math.random() * 10);
  if (rakamlar[0] === '0') rakamlar = String(Math.floor(Math.random() * 9) + 1) + rakamlar.slice(1);
  return `${il}${harfler}${rakamlar}`;
}

export default function AnprTestPage() {
  const [branches, setBranches] = useState([]);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [plate, setPlate] = useState('');
  const [sending, setSending] = useState(false);
  const [logs, setLogs] = useState([]);
  const { user } = useAuth();
  const { connected, lastAnprDebug, lastEvent, joinBranch, leaveBranch } = useSocket();

  // Seçilen branch room'a join et (event'leri almak için)
  useEffect(() => {
    if (!selectedBranch) return;
    joinBranch(selectedBranch);
    return () => leaveBranch(selectedBranch);
  }, [selectedBranch, joinBranch, leaveBranch]);

  // Gerçek kamera trafiği logları
  const [cameraLogs, setCameraLogs] = useState([]);
  const [selectedCameraLog, setSelectedCameraLog] = useState(null);
  const [activeTab, setActiveTab] = useState('simulated'); // 'simulated' | 'camera'

  // anpr-debug eventlerini dinle
  useEffect(() => {
    if (!lastAnprDebug) return;
    setCameraLogs((prev) => {
      // Aynı id'li mevcut kaydı güncelle (request → response/skipped/error)
      const existing = prev.find((l) => l.id === lastAnprDebug.id);
      if (existing) {
        const updated = prev.map((l) => l.id === lastAnprDebug.id ? { ...l, ...lastAnprDebug, events: [...(l.events || []), lastAnprDebug] } : l);
        // selectedCameraLog da güncelle
        if (selectedCameraLog?.id === lastAnprDebug.id) {
          const merged = { ...selectedCameraLog, ...lastAnprDebug, events: [...(selectedCameraLog.events || []), lastAnprDebug] };
          setSelectedCameraLog(merged);
        }
        return updated;
      }
      // Yeni istek
      const entry = { ...lastAnprDebug, events: [lastAnprDebug], _time: new Date() };
      return [entry, ...prev].slice(0, 100);
    });
  }, [lastAnprDebug]);

  const isOperator = user?.role === 'OPERATOR' && user?.branchId;

  useEffect(() => {
    api.getBranches().then((b) => {
      setBranches(b);
      if (isOperator) setSelectedBranch(user.branchId);
      else if (b.length > 0) setSelectedBranch(b[0].id);
    });
  }, []);

  const generatePlate = () => setPlate(rastgelePlaka());

  const addLog = useCallback((entry) => {
    setLogs((prev) => [{ id: Date.now(), time: new Date(), ...entry }, ...prev].slice(0, 50));
  }, []);

  const sendEvent = useCallback(async (direction) => {
    const p = plate.replace(/\s+/g, '').toUpperCase() || rastgelePlaka();
    if (!selectedBranch) return;
    setSending(true);

    // Kameranın göndereceği XML'i oluştur (gösterim amaçlı)
    const xmlPayload = buildHikvisionXml(p);
    const serverUrl = `${window.location.origin}/api/hikvision/anpr-event`;

    try {
      const res = await api.post('/hikvision/test-anpr', {
        plateNumber: p,
        branchId: selectedBranch,
        direction,
      });
      addLog({
        plate: res.plateNumber || p,
        direction: res.direction || direction,
        status: 'success',
        message: res.direction === 'in'
          ? 'Giriş kaydı oluşturuldu'
          : `Çıkış — ${res.duration || 0}dk, ₺${res.amount || 0}`,
        sockets: res.socketsInRoom,
        vehicleLogId: res.vehicleLogId,
        httpRequest: {
          method: 'POST',
          url: serverUrl,
          headers: { 'Content-Type': 'application/xml', 'Connection': 'close' },
          body: xmlPayload,
        },
      });
      setPlate('');
    } catch (err) {
      addLog({
        plate: p,
        direction,
        status: 'error',
        message: err.message,
        httpRequest: {
          method: 'POST',
          url: serverUrl,
          headers: { 'Content-Type': 'application/xml', 'Connection': 'close' },
          body: xmlPayload,
        },
      });
    } finally {
      setSending(false);
    }
  }, [plate, selectedBranch, addLog]);

  // Hızlı seri test: N adet rastgele plaka gönder
  const burstSend = useCallback(async (count) => {
    if (!selectedBranch) return;
    for (let i = 0; i < count; i++) {
      const p = rastgelePlaka();
      try {
        const res = await api.post('/hikvision/test-anpr', {
          plateNumber: p,
          branchId: selectedBranch,
          direction: 'in',
        });
        addLog({
          plate: res.plateNumber || p,
          direction: 'in',
          status: 'success',
          message: `Giriş #${i + 1}/${count}`,
          sockets: res.socketsInRoom,
        });
      } catch (err) {
        addLog({ plate: p, direction: 'in', status: 'error', message: err.message });
      }
    }
  }, [selectedBranch, addLog]);

  const [lastHttpRequest, setLastHttpRequest] = useState(null);
  const [lastResponse, setLastResponse] = useState(null);
  const branchName = branches.find((b) => b.id === selectedBranch)?.name || '';

  // sendEvent'i güncelle — son isteği ayrıca kaydet
  const wrappedSendEvent = useCallback(async (direction) => {
    const p = plate.replace(/\s+/g, '').toUpperCase() || rastgelePlaka();
    if (!selectedBranch) return;
    setSending(true);

    const xmlPayload = buildHikvisionXml(p);
    const serverUrl = `${window.location.origin}/api/hikvision/anpr-event`;
    const httpReq = {
      method: 'POST',
      url: serverUrl,
      headers: { 'Content-Type': 'application/xml', 'Connection': 'close' },
      body: xmlPayload,
    };
    setLastHttpRequest(httpReq);
    setLastResponse(null);

    try {
      const res = await api.post('/hikvision/test-anpr', {
        plateNumber: p,
        branchId: selectedBranch,
        direction,
      });
      const logEntry = {
        plate: res.plateNumber || p,
        direction: res.direction || direction,
        status: 'success',
        message: res.direction === 'in'
          ? 'Giriş kaydı oluşturuldu'
          : `Çıkış — ${res.duration || 0}dk, ₺${res.amount || 0}`,
        sockets: res.socketsInRoom,
        vehicleLogId: res.vehicleLogId,
      };
      addLog(logEntry);
      setLastResponse({ status: 200, body: res });
      setPlate('');
    } catch (err) {
      addLog({ plate: p, direction, status: 'error', message: err.message });
      setLastResponse({ status: 'ERROR', body: { error: err.message } });
    } finally {
      setSending(false);
    }
  }, [plate, selectedBranch, addLog]);

  return (
    <div className="fade-in">
      {/* Header */}
      <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Zap size={20} style={{ color: 'var(--accent-yellow)' }} />
        <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>ANPR Test Simülasyonu</h2>
        <span style={{ fontSize: 11, color: 'var(--text-muted)', background: 'rgba(234,179,8,0.15)', padding: '2px 8px', borderRadius: 4 }}>
          Kamera olmadan test
        </span>
      </div>

      <div className="alert" style={{ background: 'rgba(96,165,250,0.1)', border: '1px solid rgba(96,165,250,0.2)', color: 'var(--accent-cyan)', marginBottom: 16, fontSize: 12 }}>
        Bu sayfa kamera yerine manuel plaka göndererek ANPR akışını test eder.
        Plaka Tanıma sayfasını ayrı sekmede açın — gönderilen plakalar orada görünecektir.
      </div>

      {/* Üst: Kontrol + İstek Logu */}
      <div className="grid-2" style={{ marginBottom: 18 }}>
        {/* Sol: Kontrol Paneli */}
        <div className="card">
          <div className="card-header">
            <h3 style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>Plaka Gönder</h3>
          </div>
          <div className="card-body">
            {/* Şube */}
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4, display: 'block' }}>Şube</label>
            <select
              className="form-select"
              style={{ width: '100%', marginBottom: 14 }}
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              disabled={isOperator}
            >
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>

            {/* Plaka */}
            <label style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4, display: 'block' }}>Plaka</label>
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              <input
                className="form-input"
                placeholder="Boş bırakılırsa rastgele"
                value={plate}
                onChange={(e) => setPlate(formatPlate(e.target.value))}
                maxLength={11}
                style={{ flex: 1, textAlign: 'center', fontFamily: "'JetBrains Mono',monospace", fontSize: 16, fontWeight: 700, letterSpacing: 1 }}
              />
              <button className="btn btn-outline" onClick={generatePlate} title="Rastgele plaka" style={{ padding: '0 12px' }}>
                <Shuffle size={16} />
              </button>
            </div>

            {/* Giriş / Çıkış butonları */}
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              <button
                className="btn btn-primary"
                style={{ flex: 1, background: 'var(--accent-green)', borderColor: 'var(--accent-green)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                onClick={() => wrappedSendEvent('in')}
                disabled={sending || !selectedBranch}
              >
                <LogIn size={16} /> Giriş
              </button>
              <button
                className="btn btn-primary"
                style={{ flex: 1, background: 'var(--accent-red)', borderColor: 'var(--accent-red)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                onClick={() => wrappedSendEvent('out')}
                disabled={sending || !selectedBranch}
              >
                <LogOut size={16} /> Çıkış
              </button>
            </div>

            {/* Otomatik yön */}
            <button
              className="btn btn-outline"
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 14 }}
              onClick={() => wrappedSendEvent(undefined)}
              disabled={sending || !selectedBranch}
            >
              <Send size={14} /> Otomatik Yön (BOTH kamera gibi)
            </button>

            {/* Seri gönderim */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 8, display: 'block' }}>Seri Giriş (rastgele plakalar)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                {[3, 5, 10].map((n) => (
                  <button
                    key={n}
                    className="btn btn-outline btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => burstSend(n)}
                    disabled={sending || !selectedBranch}
                  >
                    {n} Araç
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Sağ: İstek Logu */}
        <div className="card">
          <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>İstek Logu</h3>
            {logs.length > 0 && (
              <button className="btn btn-sm btn-outline" onClick={() => setLogs([])} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <Trash2 size={12} /> Temizle
              </button>
            )}
          </div>
          <div className="card-body" style={{ maxHeight: 340, overflowY: 'auto', padding: 0 }}>
            {logs.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-muted)' }}>
                <Send size={28} style={{ opacity: 0.3, marginBottom: 8 }} />
                <p style={{ fontSize: 13 }}>Henüz istek gönderilmedi</p>
              </div>
            ) : (
              <div style={{ fontSize: 12 }}>
                {logs.map((log) => (
                  <div
                    key={log.id}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px',
                      borderBottom: '1px solid var(--border)',
                      background: log.status === 'error' ? 'rgba(248,113,113,0.05)' : 'transparent',
                    }}
                  >
                    {log.status === 'success' ? (
                      <CheckCircle size={14} style={{ color: 'var(--accent-green)', flexShrink: 0 }} />
                    ) : (
                      <XCircle size={14} style={{ color: 'var(--accent-red)', flexShrink: 0 }} />
                    )}
                    <span style={{
                      fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 3, flexShrink: 0,
                      background: log.direction === 'in' ? 'rgba(74,222,128,0.15)' : 'rgba(248,113,113,0.15)',
                      color: log.direction === 'in' ? 'var(--accent-green)' : 'var(--accent-red)',
                    }}>
                      {log.direction === 'in' ? 'GİRİŞ' : 'ÇIKIŞ'}
                    </span>
                    <span className="plate-badge" style={{ fontSize: 11, padding: '1px 6px', flexShrink: 0 }}>{log.plate}</span>
                    <span style={{ flex: 1, color: log.status === 'error' ? 'var(--accent-red)' : 'var(--text-secondary)', fontSize: 11 }}>{log.message}</span>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono',monospace", flexShrink: 0 }}>
                      {log.time.toLocaleTimeString('tr-TR')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Alt: Sekmeli HTTP Detay Paneli */}
      <div className="card">
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
            <button
              onClick={() => setActiveTab('simulated')}
              style={{
                padding: '6px 16px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                border: '1px solid var(--border)', borderRadius: '6px 0 0 6px',
                background: activeTab === 'simulated' ? 'var(--accent-cyan)' : 'transparent',
                color: activeTab === 'simulated' ? '#fff' : 'var(--text-secondary)',
              }}
            >
              <Code size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
              Simülasyon HTTP
            </button>
            <button
              onClick={() => setActiveTab('camera')}
              style={{
                padding: '6px 16px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                border: '1px solid var(--border)', borderLeft: 'none', borderRadius: '0 6px 6px 0',
                background: activeTab === 'camera' ? 'var(--accent-yellow)' : 'transparent',
                color: activeTab === 'camera' ? '#000' : 'var(--text-secondary)',
                position: 'relative',
              }}
            >
              <Radio size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
              Gerçek Kamera Trafiği
              {cameraLogs.length > 0 && (
                <span style={{
                  position: 'absolute', top: -6, right: -6,
                  background: 'var(--accent-red)', color: '#fff', fontSize: 9, fontWeight: 700,
                  borderRadius: '50%', width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  {cameraLogs.length}
                </span>
              )}
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {activeTab === 'camera' && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                  {connected ? <Wifi size={14} style={{ color: 'var(--accent-green)' }} /> : <WifiOff size={14} style={{ color: 'var(--accent-red)' }} />}
                  <span style={{ color: connected ? 'var(--accent-green)' : 'var(--accent-red)' }}>
                    {connected ? 'Socket Bağlı' : 'Socket Bağlantısız'}
                  </span>
                </div>
                {cameraLogs.length > 0 && (
                  <button className="btn btn-sm btn-outline" onClick={() => { setCameraLogs([]); setSelectedCameraLog(null); }} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <Trash2 size={12} /> Temizle
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="card-body" style={{ padding: 0 }}>
          {/* === Simülasyon HTTP Sekmesi === */}
          {activeTab === 'simulated' && (
            <>
              {!lastHttpRequest ? (
                <div style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-muted)' }}>
                  <Code size={32} style={{ opacity: 0.3, marginBottom: 8 }} />
                  <p style={{ fontSize: 13 }}>Bir plaka gönderin — HTTP istek detayı burada görünecek</p>
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0 }}>
                  <div style={{ borderRight: '1px solid var(--border)', padding: 16 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                      <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 3, background: 'rgba(96,165,250,0.15)', color: 'var(--accent-cyan)' }}>REQUEST</span>
                    </div>
                    <pre style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 11, lineHeight: 1.6, background: 'rgba(0,0,0,0.25)', borderRadius: 6, padding: 12, overflowX: 'auto', whiteSpace: 'pre', margin: 0, color: 'var(--text-primary)', maxHeight: 400, overflowY: 'auto' }}>
{`POST /api/hikvision/anpr-event HTTP/1.1
Host: ${window.location.host}
Content-Type: ${lastHttpRequest.headers['Content-Type']}
Connection: ${lastHttpRequest.headers['Connection']}

${lastHttpRequest.body}`}
                    </pre>
                  </div>
                  <div style={{ padding: 16 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10 }}>
                      <span style={{
                        fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 3,
                        background: lastResponse?.status === 200 ? 'rgba(74,222,128,0.15)' : 'rgba(248,113,113,0.15)',
                        color: lastResponse?.status === 200 ? 'var(--accent-green)' : 'var(--accent-red)',
                      }}>
                        RESPONSE {lastResponse?.status || '...'}
                      </span>
                      {sending && <span style={{ fontSize: 11, color: 'var(--accent-yellow)' }}>Gönderiliyor...</span>}
                    </div>
                    {lastResponse ? (
                      <pre style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 11, lineHeight: 1.6, background: 'rgba(0,0,0,0.25)', borderRadius: 6, padding: 12, overflowX: 'auto', whiteSpace: 'pre', margin: 0, color: 'var(--text-primary)', maxHeight: 400, overflowY: 'auto' }}>
{`HTTP/1.1 ${lastResponse.status === 200 ? '200 OK' : lastResponse.status}
Content-Type: application/xml

── Sunucu İşlem Sonucu ──
${JSON.stringify(lastResponse.body, null, 2)}`}
                      </pre>
                    ) : (
                      <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)', fontSize: 13 }}>Yanıt bekleniyor...</div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {/* === Gerçek Kamera Trafiği Sekmesi === */}
          {activeTab === 'camera' && (
            <div style={{ display: 'grid', gridTemplateColumns: '360px 1fr', minHeight: 350 }}>
              {/* Sol: Kamera istek listesi */}
              <div style={{ borderRight: '1px solid var(--border)', overflowY: 'auto', maxHeight: 500 }}>
                {cameraLogs.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '40px 16px', color: 'var(--text-muted)' }}>
                    <Radio size={28} style={{ opacity: 0.3, marginBottom: 8 }} />
                    <p style={{ fontSize: 13, margin: 0 }}>Kameradan henüz istek gelmedi</p>
                    <p style={{ fontSize: 11, margin: '6px 0 0', color: 'var(--text-muted)' }}>
                      Kamera HTTP Listening ile bu sunucuya POST yaptığında burada görünecek
                    </p>
                  </div>
                ) : (
                  cameraLogs.map((log) => {
                    const isSelected = selectedCameraLog?.id === log.id;
                    const lastEvt = log.events?.[log.events.length - 1];
                    const statusColor = lastEvt?.type === 'response' ? 'var(--accent-green)'
                      : lastEvt?.type === 'skipped' ? 'var(--accent-yellow)'
                      : lastEvt?.type === 'error' ? 'var(--accent-red)'
                      : 'var(--accent-cyan)';
                    const statusLabel = lastEvt?.type === 'response' ? 'İŞLENDİ'
                      : lastEvt?.type === 'skipped' ? 'ATILDI'
                      : lastEvt?.type === 'error' ? 'HATA'
                      : 'ALINDI';

                    return (
                      <div
                        key={log.id}
                        onClick={() => setSelectedCameraLog(log)}
                        style={{
                          padding: '10px 12px', cursor: 'pointer',
                          borderBottom: '1px solid var(--border)',
                          background: isSelected ? 'rgba(96,165,250,0.1)' : 'transparent',
                          borderLeft: isSelected ? '3px solid var(--accent-cyan)' : '3px solid transparent',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                          <span style={{
                            fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 3,
                            background: `${statusColor}22`, color: statusColor,
                          }}>
                            {statusLabel}
                          </span>
                          <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono',monospace" }}>
                            #{log.requestNumber || '?'}
                          </span>
                          <span style={{ flex: 1 }} />
                          <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: "'JetBrains Mono',monospace" }}>
                            {log._time ? new Date(log._time).toLocaleTimeString('tr-TR') : ''}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                            {log.sourceIp || 'IP?'}
                          </span>
                          {log.plateNumber && (
                            <span className="plate-badge" style={{ fontSize: 11, padding: '1px 6px' }}>
                              {log.plateNumber}
                            </span>
                          )}
                          {lastEvt?.reason && (
                            <span style={{ fontSize: 10, color: 'var(--accent-yellow)' }} title={lastEvt.reason}>
                              <AlertTriangle size={12} />
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Sağ: Seçili isteğin detayı */}
              <div style={{ overflowY: 'auto', maxHeight: 500 }}>
                {!selectedCameraLog ? (
                  <div style={{ textAlign: 'center', padding: '60px 16px', color: 'var(--text-muted)' }}>
                    <Eye size={28} style={{ opacity: 0.3, marginBottom: 8 }} />
                    <p style={{ fontSize: 13 }}>Soldaki listeden bir istek seçin</p>
                  </div>
                ) : (
                  <div style={{ padding: 16 }}>
                    {/* İstek özeti */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 3, background: 'rgba(96,165,250,0.15)', color: 'var(--accent-cyan)' }}>
                        İSTEK #{selectedCameraLog.requestNumber}
                      </span>
                      <span style={{ fontSize: 11, fontFamily: "'JetBrains Mono',monospace", color: 'var(--text-secondary)' }}>
                        {selectedCameraLog.sourceIp} → {selectedCameraLog.method} {selectedCameraLog.url}
                      </span>
                      <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {selectedCameraLog.timestamp}
                      </span>
                    </div>

                    {/* Ham istek headers */}
                    {selectedCameraLog.headers && (
                      <div style={{ marginBottom: 12 }}>
                        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>Request Headers</div>
                        <pre style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 10, lineHeight: 1.5, background: 'rgba(0,0,0,0.25)', borderRadius: 6, padding: 10, margin: 0, color: 'var(--text-primary)', overflowX: 'auto', whiteSpace: 'pre' }}>
{Object.entries(selectedCameraLog.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}
                        </pre>
                      </div>
                    )}

                    {/* Ham XML body */}
                    {selectedCameraLog.rawBody && (
                      <div style={{ marginBottom: 12 }}>
                        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>Request Body (XML)</div>
                        <pre style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 10, lineHeight: 1.5, background: 'rgba(0,0,0,0.25)', borderRadius: 6, padding: 10, margin: 0, color: 'var(--text-primary)', overflowX: 'auto', whiteSpace: 'pre', maxHeight: 250, overflowY: 'auto' }}>
{selectedCameraLog.rawBody}
                        </pre>
                      </div>
                    )}

                    {/* İşlem aşamaları timeline */}
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>İşlem Aşamaları</div>
                      {selectedCameraLog.events?.map((evt, i) => {
                        const evtColor = evt.type === 'request' ? 'var(--accent-cyan)'
                          : evt.type === 'response' ? 'var(--accent-green)'
                          : evt.type === 'skipped' ? 'var(--accent-yellow)'
                          : 'var(--accent-red)';
                        return (
                          <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, alignItems: 'flex-start' }}>
                            <div style={{ width: 8, height: 8, borderRadius: '50%', background: evtColor, marginTop: 4, flexShrink: 0 }} />
                            <div style={{ flex: 1 }}>
                              <span style={{ fontSize: 10, fontWeight: 700, color: evtColor, textTransform: 'uppercase' }}>{evt.type}</span>
                              <span style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 8 }}>{evt.timestamp}</span>
                              {evt.reason && <div style={{ fontSize: 11, color: 'var(--accent-yellow)', marginTop: 2 }}>Sebep: {evt.reason}</div>}
                              {evt.plateNumber && <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>Plaka: <strong>{evt.plateNumber}</strong> | Yön: {evt.direction} | Kamera: {evt.cameraName}</div>}
                              {evt.result && (
                                <pre style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: 10, lineHeight: 1.4, background: 'rgba(0,0,0,0.2)', borderRadius: 4, padding: 8, margin: '4px 0 0', color: 'var(--text-primary)', overflowX: 'auto', whiteSpace: 'pre' }}>
{JSON.stringify(evt.result, null, 2)}
                                </pre>
                              )}
                              {evt.error && <div style={{ fontSize: 11, color: 'var(--accent-red)', marginTop: 2 }}>Hata: {evt.error}</div>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
