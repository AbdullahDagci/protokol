import { useState, useEffect } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { TrendingUp } from 'lucide-react';
import api from '../utils/api';
import { useAuth } from '../hooks/useAuth';

export default function DashboardPage() {
  const [stats, setStats] = useState(null);
  const [hourly, setHourly] = useState([]);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const { user } = useAuth();

  const isOperator = user?.role === 'OPERATOR';

  useEffect(() => {
    Promise.all([api.getStats(), api.getHourly(), api.getBranches()])
      .then(([s, h, b]) => { setStats(s); setHourly(h); setBranches(b); })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div style={{ color: 'var(--text-muted)', padding: 40 }}>Yükleniyor...</div>;

  return (
    <div className="fade-in">
      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">Toplam Kapasite</div>
          <div className="stat-value">{stats?.totalCapacity || 0}</div>
          {!isOperator && <div className="stat-change up"><TrendingUp size={14} /> {stats?.totalBranches} şube aktif</div>}
        </div>
        <div className="stat-card">
          <div className="stat-label">Anlık Doluluk</div>
          <div className="stat-value">{stats?.totalParked || 0}</div>
          <div className="stat-change up"><TrendingUp size={14} /> %{stats?.occupancyRate} dolu</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Aktif Aboneler</div>
          <div className="stat-value">{stats?.activeSubscribers || 0}</div>
        </div>
        {!isOperator && (
          <div className="stat-card">
            <div className="stat-label">Bugünkü Gelir</div>
            <div className="stat-value">₺{(stats?.todayRevenue || 0).toLocaleString('tr-TR')}</div>
            <div className="stat-change up"><TrendingUp size={14} /> {stats?.todayEntries} giriş</div>
          </div>
        )}
        {isOperator && (
          <div className="stat-card">
            <div className="stat-label">Bugünkü Giriş</div>
            <div className="stat-value">{stats?.todayEntries || 0}</div>
          </div>
        )}
      </div>

      <div className="grid-2" style={{ marginBottom: 24 }}>
        <div className="card">
          <div className="card-header">
            <h3><BarChartIcon size={18} /> Saatlik Araç Yoğunluğu</h3>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Bugün</span>
          </div>
          <div className="card-body">
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={hourly.filter(h => h.hour >= 6 && h.hour <= 22)}>
                <XAxis dataKey="hour" tick={{ fill: '#5c6a85', fontSize: 11 }} tickFormatter={(h) => `${h}:00`} />
                <YAxis tick={{ fill: '#5c6a85', fontSize: 11 }} />
                <Tooltip
                  contentStyle={{ background: '#1a2236', border: '1px solid #2a3550', borderRadius: 8, fontSize: 12 }}
                  labelFormatter={(h) => `${h}:00`}
                />
                <Bar dataKey="count" fill="#22d3ee" radius={[4, 4, 0, 0]} name="Araç" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3><Building2 size={18} /> {isOperator ? 'Şube Doluluk Oranı' : 'Şube Doluluk Oranları'}</h3>
          </div>
          <div className="card-body">
            {(isOperator ? branches.filter((b) => b.id === user?.branchId) : branches).map((b) => {
              const pct = b.occupancyRate || 0;
              const color = pct > 85 ? 'var(--accent-red)' : pct > 60 ? 'var(--accent-yellow)' : 'var(--accent-green)';
              return (
                <div key={b.id} style={{ marginBottom: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{b.name}</span>
                    <span style={{ fontSize: 12, fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, color }}>
                      {b.occupied}/{b.capacity} (%{pct})
                    </span>
                  </div>
                  <div className="occ-bar">
                    <div className="occ-fill" style={{ width: `${pct}%`, background: color }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function BarChartIcon(props) {
  return <svg width={props.size||18} height={props.size||18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="12" width="4" height="9"/><rect x="10" y="7" width="4" height="14"/><rect x="17" y="3" width="4" height="18"/></svg>;
}

function Building2(props) {
  return <svg width={props.size||18} height={props.size||18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 21V5a2 2 0 012-2h8a2 2 0 012 2v16M15 21V10l6-3v14"/><path d="M7 8h2M7 12h2M7 16h2"/></svg>;
}
